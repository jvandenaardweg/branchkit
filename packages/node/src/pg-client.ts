// CONSTRAINT: electron-free — bundled into the standalone CLI (src/cli). Importing
// "electron" here would break the shipped branchkit command (build-cli.mjs smoke-checks this).
import { detectDrizzleMigrations } from "@branchkit/core/adapters/drizzle";
import { detectPrismaMigrations } from "@branchkit/core/adapters/prisma";
import { escapeLikePrefix } from "@branchkit/core/db-catalog";
import { CodedError, messageOf } from "@branchkit/core/errors";
import type { DbLock, DbLockHeld, PgConnector, SqlClient } from "@branchkit/core/pg-ports";
import { PLAIN_SESSION_SQL } from "@branchkit/core/plain-session";
import type { MigrationType } from "@branchkit/core/project-schema";
import { backupDbPrefix, dbNameFromConnectionString, type NamingConfig } from "@branchkit/core/worktree-naming";
import { Client, type ClientBase, type ClientConfig, Pool } from "pg";

import { pgConnectionParams, serverAddressOf } from "./pg-connection-url";
import { majorFromVersionNum, toolsCompatibilityWarning } from "./pg-major";
import { tlsOptions } from "./pg-tls";

/** A connection that is lost says so in an event too. The query that runs into it fails, and without a listener the event would end the process. */
export function newClient(config: ClientConfig): Client {
  const client = new Client(config);
  const connect = client.connect.bind(client);

  client.on("error", () => {});

  client.connect = (async () => {
    await connect();
    await client.query(PLAIN_SESSION_SQL);

    return client;
  }) as Client["connect"];

  return client;
}

export interface TestConnectionResult {
  /** Whether the role can CREATE DATABASE. */
  canCreateDatabase?: boolean;
  /** Migration tool detected in the base DB; absent when the probe couldn't run. */
  detectedMigration?: MigrationType;
  /** Present when ok=false. */
  error?: string;
  /** Whether the role is superuser (implies terminate + create privileges). */
  isSuperuser?: boolean;
  ok: boolean;
  /** Server version string when reachable. */
  serverVersion?: string;
  /** Non-blocking compatibility warning (e.g. server newer than the bundled pg tools). */
  warning?: string;
}

/** A raw row from the Postgres catalog query. */
export interface CatalogDb {
  /** What the server's collation library actually provides; null on PG < 15. */
  actualCollversion: string | null;
  comment: string | null;
  connections: number;
  name: string;
  /** Collation version stamped at CREATE DATABASE time (datcollversion); null on PG < 15. */
  recordedCollversion: string | null;
  sizeBytes: number;
  /**
   * Cumulative rows written (pg_stat_database inserted + updated + deleted) as a
   * decimal string; null when the database has no statistics row. Feeds
   * snapshotDataFreshness (@branchkit/core/snapshot-freshness).
   */
  writes?: string | null;
}

/** Connection-level error codes meaning "Postgres isn't reachable" (vs a query problem). */
const UNREACHABLE_CODES = new Set(["ECONNREFUSED", "ENOTFOUND", "ETIMEDOUT", "EHOSTUNREACH", "EAI_AGAIN"]);

/**
 * What connecting ends with when a server stays silent, or hangs up before Postgres speaks: a container's port does that while the
 * Postgres in it is not up. Not "timeout exceeded when trying to connect", which waited for our own pool and not for a server.
 */
const NO_ANSWER =
  /^(?:timeout expired|Connection terminated (?:unexpectedly|due to connection timeout)|(?:read|write) (?:ECONNRESET|EPIPE))$/;

/** And those meaning that this computer does not let us try: AI agents run commands in a sandbox without network access. */
const BLOCKED_CODES = new Set(["EPERM", "EACCES"]);

function isUnreachableError(error: unknown): boolean {
  const { code, syscall } = { ...(error as { code?: unknown; syscall?: unknown } | null) };

  // Without a server there is no file for its socket. A file that is missing elsewhere says nothing about the server.
  return UNREACHABLE_CODES.has(String(code)) || (code === "ENOENT" && syscall === "connect");
}

function isBlockedError(error: unknown): boolean {
  // Node tries every address of a host, and then has an error for each. Only from connecting: a file can be off limits too.
  const { code, syscall } = ((error instanceof AggregateError ? error.errors[0] : error) ?? {}) as { code?: unknown; syscall?: unknown };

  return syscall === "connect" && BLOCKED_CODES.has(String(code));
}

function blockedMessage(address: string, inCodex: boolean): string {
  const fix = inCodex
    ? "Run this command outside Codex's sandbox, or give the sandbox network access: `network_access = true` under `[sandbox_workspace_write]` in ~/.codex/config.toml"
    : "Run this command outside the sandbox, or let the sandbox connect to that address";

  return `Not allowed to connect to Postgres at ${address}: a sandbox or a firewall blocks it. ${fix}`;
}

/** What the server calls every connection of ours, so that nobody takes one for an app's. `PGAPPNAME` is for the apps that `run` starts. */
export const APPLICATION_NAME = "branchkit";

export function clientConfigFor(connectionString: string, database: string, queryTimeoutMs?: number): ClientConfig {
  const { host, password, port, user } = pgConnectionParams(connectionString);

  return {
    host,
    port,
    user,
    password,
    database,
    application_name: APPLICATION_NAME,
    ssl: tlsOptions(connectionString),
    connectionTimeoutMillis: 4000,
    // Long-running clones (CREATE DATABASE ... TEMPLATE) must not be cut off, so
    // ops connectors pass no query timeout; the topology (read) connector passes one.
    query_timeout: queryTimeoutMs,
  };
}

/** Full postgres URL for a given database, derived from the base connection string. */
export function connectionStringForDb(connectionString: string, database: string): string {
  const url = new URL(connectionString);

  url.pathname = `/${database}`;

  return url.toString();
}

interface ConnectorOptions {
  /** Per-query timeout in ms; omit for unbounded (clone/restore SQL). */
  queryTimeoutMs?: number;
}

/** {@link createPooledConnector}'s options: the per-call ones plus the maintenance-pool tuning. */
interface PooledConnectorOptions extends ConnectorOptions {
  /**
   * Let the process exit while the maintenance connection idles — for the CLI,
   * whose invocation must not be held open by a parked connection.
   */
  allowExitOnIdle?: boolean;
  /** Idle teardown; default 30s. */
  idleTimeoutMillis?: number;
}

/** Waits for `connecting`, and says so when nothing answered. Only here: later, the same errors mean that a query lost its connection. */
async function connected<T>(connecting: Promise<T>, connectionString: string): Promise<T> {
  try {
    return await connecting;
  } catch (error) {
    if (NO_ANSWER.test(messageOf(error))) {
      throw unreachable(connectionString);
    }

    throw error;
  }
}

const unreachable = (connectionString: string): CodedError =>
  new CodedError(`Could not connect to Postgres at ${serverAddressOf(pgConnectionParams(connectionString))} — is the database running?`, {
    code: "UNREACHABLE_SERVER",
  });

/** Rewrite unreachable-server errors to one friendly message shared by both connectors. */
function rethrowFriendlyUnreachable(error: unknown, connectionString: string): never {
  const address = serverAddressOf(pgConnectionParams(connectionString));
  // Codex says when it does not allow connections. A host name can't be looked up then either, which looks like a wrong one.
  const inCodex = process.env.CODEX_SANDBOX_NETWORK_DISABLED !== undefined;

  if (isBlockedError(error) || (inCodex && isUnreachableError(error))) {
    throw new CodedError(blockedMessage(address, inCodex), { code: "UNREACHABLE_SERVER" });
  }

  if (isUnreachableError(error)) {
    throw unreachable(connectionString);
  }

  throw error;
}

/**
 * Readies a connection to the maintenance database, once it is there: not every server takes settings while connecting.
 * The timeouts of the role or the server are meant for an app. Here they would cut off a copy or the wait for a lock, or
 * end the idle connection that holds one. Older versions of Postgres don't have all of these.
 *
 * `ownFunctions`: only what is Postgres' own is found without its schema, as others can have put a function of theirs
 * there under the same name.
 */
async function prepareMaintenance(client: ClientBase, ownFunctions: boolean): Promise<void> {
  if (ownFunctions) {
    await client.query("SET search_path = pg_catalog");
  }

  await client.query(`SELECT pg_catalog.set_config(name, '0', false) FROM pg_settings
    WHERE name IN ('statement_timeout', 'lock_timeout', 'idle_session_timeout', 'transaction_timeout')`);
}

/** False when an app keeps its tables in the maintenance database: they are read over the same connection, and found by name. */
const isOnlyMaintenance = (connectionString: string): boolean => dbNameFromConnectionString(connectionString) !== "postgres";

/**
 * A {@link PgConnector} over the `pg` client. Each call opens a fresh connection to
 * the requested database, runs `fn`, and always closes it. Unreachable-server
 * errors are rewritten to a friendly message.
 */
export function createConnector(connectionString: string, options: ConnectorOptions = {}): PgConnector {
  return {
    async withClient<T>(database: string, fn: (client: SqlClient) => Promise<T>): Promise<T> {
      const client = newClient(clientConfigFor(connectionString, database, options.queryTimeoutMs));

      try {
        await connected(client.connect(), connectionString);

        if (database === "postgres") {
          await prepareMaintenance(client, isOnlyMaintenance(connectionString));
        }

        return await fn(client as unknown as SqlClient);
      } catch (error) {
        rethrowFriendlyUnreachable(error, connectionString);
      } finally {
        await client.end();
      }
    },
  };
}

/**
 * A {@link DbLock} over a Postgres advisory lock. It lives on a connection of its own,
 * opened per lock: the maintenance pool has one connection, which `fn` needs. Ending the
 * connection releases the lock, so a killed process never leaves it behind.
 */
export function createDbLock(connectionString: string): DbLock {
  return async (key, fn, onWait) => {
    // When this one is lost, `fn` finishes unlocked.
    const client = newClient({ ...clientConfigFor(connectionString, "postgres"), keepAlive: true });

    try {
      try {
        await connected(client.connect(), connectionString);
        await prepareMaintenance(client, true);
        const { rows } = await client.query<{ locked: boolean }>("SELECT pg_try_advisory_lock(hashtextextended($1, 0)) AS locked", [key]);

        if (!rows[0].locked) {
          onWait();
          await client.query("SELECT pg_advisory_lock(hashtextextended($1, 0))", [key]);
        }
      } catch (error) {
        rethrowFriendlyUnreachable(error, connectionString);
      }

      return await fn();
    } finally {
      await client.end();
    }
  };
}

/** The {@link DbLockHeld} for the locks of {@link createDbLock}: one of those is in `pg_locks` with its key in two halves. */
export function createDbLockHeld(connector: PgConnector): DbLockHeld {
  return (key) =>
    connector.withClient("postgres", async (client) => {
      const { rows } = await client.query<{ held: boolean }>(
        `SELECT EXISTS (
           SELECT 1 FROM pg_locks l JOIN pg_database d ON d.oid = l.database
           WHERE l.locktype = 'advisory' AND l.objsubid = 1 AND l.granted AND d.datname = current_database()
             AND ((l.classid::bigint << 32) | l.objid::bigint) = hashtextextended($1, 0)
         ) AS held`,
        [key]
      );

      return rows[0].held;
    });
}

/** A {@link PgConnector} that also owns disposable resources (an idle pooled connection). */
export interface DisposableConnector extends PgConnector {
  end(): Promise<void>;
}

/**
 * The pooled maintenance connection died underneath us — a server restart,
 * pg_terminate_backend, or a WITH (FORCE) drop elsewhere. Exported for tests.
 */
export function isConnectionDropped(error: unknown): boolean {
  if (!error || typeof error !== "object") {
    return false;
  }

  const code = "code" in error ? String((error as { code?: unknown }).code) : "";

  if (code === "57P01" || code === "ECONNRESET" || code === "EPIPE") {
    return true;
  }

  return error instanceof Error && error.message.includes("Connection terminated unexpectedly");
}

/**
 * A {@link PgConnector} that pools ONLY the `postgres` maintenance connection —
 * the one database ops never terminate or FORCE-drop. Other databases delegate
 * to the per-call connector: a pooled connection parked on a worktree/base DB
 * would take 57P01 kills from every op and inflate the user-visible
 * `connections` count. A query that fails because the parked connection died is
 * retried once on a fresh connection. Serves both the topology poll (a
 * maintenance query every tick) and ops flows (CLI invocations, app action
 * runs), whose maintenance-DB micro-steps would otherwise each pay a fresh
 * connect/auth cycle.
 */
export function createPooledConnector(connectionString: string, options: PooledConnectorOptions = {}): DisposableConnector {
  const pool = new Pool({
    ...clientConfigFor(connectionString, "postgres", options.queryTimeoutMs),
    max: 1,
    idleTimeoutMillis: options.idleTimeoutMillis ?? 30_000,
    allowExitOnIdle: options.allowExitOnIdle ?? false,
    // The pool waits for it, but its types say that it returns nothing.
    // oxlint-disable-next-line typescript/no-misused-promises
    onConnect: async (client) => {
      await client.query(PLAIN_SESSION_SQL);
      await prepareMaintenance(client, isOnlyMaintenance(connectionString));
    },
  });

  // Idle-time errors (e.g. the server restarting while the connection is parked) must
  // not crash the process; the next withClient just opens a fresh connection.
  pool.on("error", () => {});
  // The same while a query runs: that query rejects, but the pool itself doesn't listen to a client it has handed out.
  pool.on("connect", (client) => client.on("error", () => {}));
  const fallback = createConnector(connectionString, options);

  async function runOnPool<T>(fn: (client: SqlClient) => Promise<T>): Promise<T> {
    const client = await connected(pool.connect(), connectionString);
    let destroy = false;

    try {
      return await fn(client as unknown as SqlClient);
    } catch (error) {
      destroy = true; // the connection's state is unknown — don't park it again

      throw error;
    } finally {
      client.release(destroy);
    }
  }

  return {
    async withClient<T>(database: string, fn: (client: SqlClient) => Promise<T>): Promise<T> {
      if (database !== "postgres") {
        return fallback.withClient(database, fn);
      }

      try {
        return await runOnPool(fn);
      } catch (error) {
        if (isConnectionDropped(error)) {
          return await runOnPool(fn).catch((retryError) => rethrowFriendlyUnreachable(retryError, connectionString));
        }

        rethrowFriendlyUnreachable(error, connectionString);
      }
    },
    end: () => pool.end(),
  };
}

/** The server's `server_version_num` (e.g. 160002). */
async function queryServerVersionNum(client: SqlClient): Promise<number> {
  const { rows } = await client.query<{ server_version_num: string }>("SHOW server_version_num;");

  return Number(rows[0].server_version_num);
}

/**
 * The server's Postgres major version, used to pick the matching bundled pg tools.
 * Null when the probe fails (unreachable server) — the action itself will then
 * surface the real connection error.
 */
export async function serverMajorVersion(connector: PgConnector): Promise<number | null> {
  try {
    return await connector.withClient("postgres", async (client) => majorFromVersionNum(await queryServerVersionNum(client)));
  } catch {
    return null;
  }
}

/**
 * Size of a database in bytes (pg_database_size), or null when it cannot be
 * determined — this feeds progress estimates only, so it must never throw.
 */
export async function databaseSizeBytes(connector: PgConnector, dbName: string): Promise<number | null> {
  try {
    return await connector.withClient("postgres", async (client) => {
      const { rows } = await client.query<{ size: string }>("SELECT pg_catalog.pg_database_size($1) AS size;", [dbName]);

      return rows[0] ? Number(rows[0].size) : null;
    });
  } catch {
    return null;
  }
}

/**
 * The PG-15 collation-column probe, cached per connector: the server version
 * can't change without a restart, which drops the pooled connection and swaps
 * nothing here — worst case a just-upgraded server serves one stale tick and
 * the poll self-heals. Keyed weakly so a swapped connection string (new
 * connector) never reads another server's version.
 */
const serverVersionNumCache = new WeakMap<PgConnector, { at: number; value: number }>();
const SERVER_VERSION_TTL_MS = 5 * 60_000;

/**
 * All non-template databases with size, JSON comment, and active connection count.
 * With `naming`, the query is restricted to the project's namespace so
 * pg_database_size() + the pg_stat_activity subquery don't run for every unrelated
 * database on the server — the biggest per-tick DB cost of the topology poll. The
 * LIKE prefixes are a superset (isBackupDbName in buildTopology stays the authority
 * for what counts as a backup). Without `sizes` it takes a moment, however large the databases are.
 */
export async function listDatabases(connector: PgConnector, naming?: NamingConfig): Promise<CatalogDb[]>;
export async function listDatabases(
  connector: PgConnector,
  naming: NamingConfig,
  opts: { sizes: false }
): Promise<Array<Omit<CatalogDb, "sizeBytes">>>;

export async function listDatabases(
  connector: PgConnector,
  naming?: NamingConfig,
  { sizes = true } = {}
): Promise<Array<Omit<CatalogDb, "sizeBytes"> & { sizeBytes?: number }>> {
  const filter = naming ? `AND (d.datname = $1 OR d.datname = $2 OR d.datname LIKE $3 ESCAPE '\\' OR d.datname LIKE $4 ESCAPE '\\')` : "";

  const values = naming
    ? [naming.baseDbName, naming.snapshotDbName, `${escapeLikePrefix(naming.devDbPrefix)}%`, `${escapeLikePrefix(backupDbPrefix(naming))}%`]
    : undefined;

  return connector.withClient("postgres", async (client) => {
    // datcollversion / pg_database_collation_actual_version() exist only on PG 15+.
    // The parser rejects an unknown column/function outright (a CASE can't hide it),
    // so the SQL is built conditionally — an unguarded reference would fail the whole
    // poll on PG 13/14 and read as "unreachable".
    const cached = serverVersionNumCache.get(connector);
    let versionNum = cached && Date.now() - cached.at < SERVER_VERSION_TTL_MS ? cached.value : null;

    if (versionNum === null) {
      versionNum = await queryServerVersionNum(client);
      serverVersionNumCache.set(connector, { at: Date.now(), value: versionNum });
    }

    const collationColumns =
      versionNum >= 150_000
        ? "d.datcollversion AS recorded_collversion,\n         pg_catalog.pg_database_collation_actual_version(d.oid) AS actual_collversion,"
        : "NULL AS recorded_collversion,\n         NULL AS actual_collversion,";

    const { rows } = await client.query<{
      actual_collversion: string | null;
      comment: string | null;
      connections: string;
      name: string;
      recorded_collversion: string | null;
      size_bytes?: string;
      writes: string | null;
    }>(
      `SELECT
         d.datname AS name,
         ${sizes ? "pg_catalog.pg_database_size(d.datname) AS size_bytes," : ""}
         pg_catalog.shobj_description(d.oid, 'pg_database') AS comment,
         ${collationColumns}
         (SELECT count(*) FROM pg_stat_activity a WHERE a.datname = d.datname) AS connections,
         (SELECT (s.tup_inserted + s.tup_updated + s.tup_deleted)::text FROM pg_stat_database s WHERE s.datid = d.oid) AS writes
       FROM pg_database d
       WHERE d.datistemplate = false AND d.datallowconn = true ${filter}
       ORDER BY d.datname;`,
      values
    );

    return rows.map((row) => ({
      actualCollversion: row.actual_collversion ?? null,
      comment: row.comment,
      connections: Number(row.connections),
      name: row.name,
      recordedCollversion: row.recorded_collversion ?? null,
      ...(sizes && { sizeBytes: Number(row.size_bytes) }),
      writes: row.writes ?? null,
    }));
  });
}

/**
 * Verify the connection is usable for this tool: reachable, the URL's database
 * (the base DB — the refresh/backup source) exists, the role can CREATE DATABASE
 * (essential) and ideally terminate connections (superuser), and the server is
 * not newer than the bundled pg tools (`availableToolMajors` — injected by the
 * IPC layer; a version mismatch is a warning, not a failure). The probe itself
 * connects to the `postgres` maintenance DB so it works regardless of the target.
 */
export async function testConnection(connectionString: string, availableToolMajors: number[] = []): Promise<TestConnectionResult> {
  const connector = createConnector(connectionString, { queryTimeoutMs: 6000 });
  const dbName = dbNameFromConnectionString(connectionString);

  try {
    return await connector.withClient("postgres", async (client) => {
      const version = await client.query<{ server_version: string }>("SHOW server_version;");
      const versionNum = await queryServerVersionNum(client);

      const role = await client.query<{ rolcreatedb: boolean; rolsuper: boolean }>(
        "SELECT rolcreatedb, rolsuper FROM pg_roles WHERE rolname = current_user;"
      );

      const dbExists = dbName ? (await client.query("SELECT 1 FROM pg_database WHERE datname = $1", [dbName])).rows.length > 0 : false;
      const canCreateDatabase = Boolean(role.rows[0]?.rolcreatedb || role.rows[0]?.rolsuper);
      const isSuperuser = Boolean(role.rows[0]?.rolsuper);
      const serverVersion = version.rows[0]?.server_version;
      const serverMajor = majorFromVersionNum(versionNum);
      let error: string | undefined;

      if (!dbName) {
        error = "the connection string has no database name — it becomes the base database";
      } else if (!dbExists) {
        error = `database "${dbName}" does not exist on this server`;
      } else if (!canCreateDatabase) {
        error = "role cannot CREATE DATABASE — grant it or use a superuser role";
      }

      // Best-effort migration-tool detection in the base DB; must never turn a
      // good connection test into a failure, so any probe error leaves it absent.
      let detectedMigration: MigrationType | undefined;

      if (!error && dbName) {
        try {
          if (await detectPrismaMigrations(connector, dbName)) {
            detectedMigration = "prisma";
          } else if (await detectDrizzleMigrations(connector, dbName)) {
            detectedMigration = "drizzle";
          } else {
            detectedMigration = "none";
          }
        } catch {
          // leave undefined — the UI shows "—" and falls back to the repo-side signal
        }
      }

      return {
        ok: !error,
        serverVersion,
        canCreateDatabase,
        isSuperuser,
        detectedMigration,
        warning: toolsCompatibilityWarning(serverVersion ?? "", serverMajor, availableToolMajors),
        error,
      };
    });
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : "connection failed" };
  }
}
