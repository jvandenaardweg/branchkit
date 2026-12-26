/**
 * What `init` finds on the Postgres server: the databases that can be the base, and whether the one that is chosen can be.
 */
import { userInfo } from "node:os";

import { codeOf, type ErrorCode, messageOf } from "@branchkit/core/errors";
import { dbNameFromConnectionString, isBackupDbName } from "@branchkit/core/worktree-naming";
import { type DbMeta, kindOf, parseDbMeta } from "@branchkit/core/worktree-ops";
import { connectionStringForDb, createConnector, serverMajorVersion } from "@branchkit/node/pg-client";
import { pgConnectionParams } from "@branchkit/node/pg-connection-url";

import { assertBaseUrl, type ConnectionCandidate, isBranchNameOf, isDerivedDb, namingFor, serverAddress } from "../../context";
import { normalHost } from "../../env-refs";

interface ServerDb {
  meta: DbMeta;
  name: string;
  sizeBytes: number | null;
}

/** A server that was reached, and what is on it. */
export interface Server {
  databases: ServerDb[];
  major: number | null;
}

export async function readServer(url: string): Promise<Server> {
  const connector = createConnector(url, { queryTimeoutMs: 10_000 });
  const databases = await connector.withClient("postgres", async (client) => {
    const { rows } = await client.query<{ comment: string | null; name: string; size: string | null }>(
      `SELECT datname AS name, pg_catalog.shobj_description(oid, 'pg_database') AS comment,
              CASE WHEN has_database_privilege(oid, 'CONNECT') THEN pg_database_size(oid) END AS size
         FROM pg_database WHERE NOT datistemplate AND datallowconn ORDER BY datname`
    );
    return rows.map((row) => ({ meta: parseDbMeta(row.comment), name: row.name, sizeBytes: row.size === null ? null : Number(row.size) }));
  });
  return { databases, major: await serverMajorVersion(connector) };
}

/** Whether `name` is a backup by Branchkit up to 0.6.0 of one of `databases`: it cut a long name without the hash that tells whose it is. */
function isOldBackup(name: string, databases: ServerDb[]): boolean {
  const cut = /^(.{44})_bak_\d{14}$/.exec(name)?.[1];
  return cut !== undefined && databases.some((db) => db.name !== name && db.name.startsWith(cut));
}

/** The databases to choose a base from: not Postgres' own, nor any copy Branchkit made. */
export function baseChoices(databases: ServerDb[]): ServerDb[] {
  const namings = databases.flatMap((db) => namingFor(db.name) ?? []);
  return databases.filter(
    (db) =>
      db.name !== "postgres" &&
      !isDerivedDb(db.meta) &&
      !namings.some((naming) => isBackupDbName(db.name, naming)) &&
      !isOldBackup(db.name, databases)
  );
}

async function countTables(url: string, dbName: string): Promise<number | null> {
  try {
    return await createConnector(url, { queryTimeoutMs: 5000 }).withClient(dbName, async (client) => {
      const { rows } = await client.query<{ count: number }>(
        `SELECT count(*)::int AS count FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
          WHERE c.relkind IN ('r', 'p') AND n.nspname <> 'information_schema' AND n.nspname NOT LIKE 'pg\\_%'`
      );
      return rows[0].count;
    });
  } catch {
    return null;
  }
}

type CountedDb = ServerDb & { tables: number | null };

/** What the picker lists, with table counts: the base choices, and `postgres` when an app keeps its tables there. */
export async function listBases({ server, url }: FoundServer): Promise<CountedDb[]> {
  const choices = baseChoices(server.databases);
  const candidates = server.databases.filter((db) => db.name === "postgres" || choices.includes(db));
  const counted = await Promise.all(candidates.map(async (db) => ({ ...db, tables: await countTables(url, db.name) })));
  return counted.filter((db) => db.name !== "postgres" || Boolean(db.tables));
}

/** A postgres:// URL that names no database, pointed at the server's own so its databases can be listed; null for any other string. */
export function serverOnlyUrl(url: string): string | null {
  try {
    const probe = connectionStringForDb(url, "postgres");
    return dbNameFromConnectionString(url) === null && dbNameFromConnectionString(probe) !== null ? probe : null;
  } catch {
    return null;
  }
}

export interface Base {
  /** True when the string points at one of Branchkit's own copies: another source may still have the real base. */
  /** What a refusal over `problem` is called. */
  code: ErrorCode;
  derived: boolean;
  name: string;
  problem: string | null;
  server: Server | null;
  source: ConnectionCandidate["source"] | "picked";
  url: string;
}

/** Connect to a candidate and judge it by the rules every command applies. Never throws: what is wrong is `problem`. */
export async function checkBase(url: string, source: Base["source"], allowRemote: boolean): Promise<Base> {
  const base: Base = {
    code: "BAD_BASE",
    derived: false,
    name: dbNameFromConnectionString(url) ?? "(no database)",
    problem: null,
    server: null,
    source,
    url,
  };
  try {
    base.name = assertBaseUrl(url, allowRemote);
    base.server = await readServer(url);
    const db = base.server.databases.find((candidate) => candidate.name === base.name);
    if (!db) {
      base.code = "NO_BASE";
      base.problem = `There is no database "${base.name}" on this server.`;
    } else if (isDerivedDb(db.meta) && kindOf(db.meta) !== "snapshot") {
      base.derived = true;
      base.problem = `"${base.name}" is a Branchkit branch database, not your base.`;
    } else if (base.name === "postgres") {
      // The server's own database, unless an app keeps its tables there (Supabase's local setup does).
      if ((await countTables(url, base.name)) === 0) {
        base.problem = "\"postgres\" has no tables: it is the server's own database, not your app's.";
      }
    } else if (!baseChoices(base.server.databases).includes(db)) {
      base.problem = `"${base.name}" is a snapshot or backup that Branchkit made, not your base.`;
    }
  } catch (error) {
    base.code = codeOf(error);
    base.problem = messageOf(error);
  }
  return base;
}

/**
 * The first candidate, in precedence order. Only a branch database, dropped or not, is passed over: that
 * is what a shell that loaded a worktree's env file leaves in $DATABASE_URL. Any other
 * problem is shown, because silently using the next source would hide it.
 */
export async function findBase(candidates: ConnectionCandidate[], allowRemote: (source: Base["source"]) => boolean): Promise<Base | null> {
  let first: Base | null = null;
  for (const [index, { source, url }] of candidates.entries()) {
    const base = await checkBase(url, source, allowRemote(source));
    const next = candidates.at(index + 1);
    const dropped =
      source === "env" &&
      next !== undefined &&
      base.server?.databases.some((db) => db.name === base.name) === false &&
      isBranchNameOf(base.name, next.url);
    if (!(base.derived || dropped) || source === "flag") {
      return base;
    }
    first ??= base;
  }
  return first;
}

/** With no connection string anywhere: the usual local servers, as a place to pick a database from. */
export async function findLocalServer(): Promise<{ server: Server; url: string } | null> {
  for (const user of [userInfo().username, "postgres"]) {
    const url = `postgres://${encodeURIComponent(user)}@localhost:5432/postgres`;
    try {
      return { server: await readServer(url), url };
    } catch {
      // Not running, or it wants a password: try the next, then ask for a URL.
    }
  }
  return null;
}

/** The server of a usable connection string, however this machine is called in it. */
export function serverKey(url: string): string {
  const { host, port } = pgConnectionParams(url);
  return `${normalHost(host)}:${port}`;
}

/** Server and database of a connection string: two that share it name the same family of databases. */
export const familyKey = (url: string): string => `${serverKey(url)}/${dbNameFromConnectionString(url)}`;

export const serverLabel = (url: string): string => serverAddress(url) ?? "not a postgres:// URL";

export interface FoundServer {
  server: Server;
  url: string;
}
