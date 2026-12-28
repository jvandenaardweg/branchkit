/**
 * Catalog enumeration of the databases this tool manages — worktree clones and
 * the full managed set behind purge/delete-project. Read-only queries shared by
 * the app's topology poll and the CLI list/orphan commands.
 */
import { type DbMeta, parseDbMeta } from "./db-meta";
import { otherProjectOf } from "./orphans";
import type { PgConnector } from "./pg-ports";
import { isMadeForBranch } from "./worktree-link";
import {
  backupDbPrefix,
  CHECKPOINT_DB_PREFIX,
  isWorktreeCloneDbName,
  type NamingConfig,
  stagingDbNames,
  startDbName,
} from "./worktree-naming";

/**
 * Escape a literal prefix for use in a LIKE pattern: backslashes first (the LIKE
 * escape char), then the wildcards, so the prefix matches literally.
 */
export function escapeLikePrefix(prefix: string): string {
  return prefix.replace(/\\/g, "\\\\").replace(/_/g, "\\_").replace(/%/g, "\\%");
}

/** All per-worktree clone databases (names matching the dev prefix). */
export async function listWorktreeDbs(connector: PgConnector, naming: NamingConfig): Promise<string[]> {
  const escapedPrefix = escapeLikePrefix(naming.devDbPrefix);

  return connector.withClient("postgres", async (client) => {
    const { rows } = await client.query<{ datname: string }>(
      `SELECT datname FROM pg_database WHERE datname LIKE $1 ESCAPE '\\' ORDER BY datname;`,
      [`${escapedPrefix}%`]
    );

    return rows.map((row) => row.datname);
  });
}

/** Databases whose name starts with `prefix`, WITH parsed provenance — one catalog query. */
function listDbsWithMetaByPrefix(connector: PgConnector, prefix: string): Promise<Array<{ meta: DbMeta; name: string }>> {
  return connector.withClient("postgres", async (client) => {
    const { rows } = await client.query<{ comment: string | null; name: string }>(
      `SELECT d.datname AS name, pg_catalog.shobj_description(d.oid, 'pg_database') AS comment FROM pg_database d
       WHERE d.datname LIKE $1 ESCAPE '\\' ORDER BY d.datname;`,
      [`${escapeLikePrefix(prefix)}%`]
    );

    return rows.map((row) => ({ meta: parseDbMeta(row.comment), name: row.name }));
  });
}

/**
 * All per-worktree clone databases WITH parsed provenance — one catalog query,
 * where {@link listWorktreeDbs} + a per-name readDbMeta would open one
 * connection per database.
 */
export function listWorktreeDbsWithMeta(connector: PgConnector, naming: NamingConfig): Promise<Array<{ meta: DbMeta; name: string }>> {
  return listDbsWithMetaByPrefix(connector, naming.devDbPrefix);
}

/** A checkpoint (save point) of a worktree database. */
export interface CheckpointInfo {
  /** The checkpoint's own database. */
  dbName: string;
  /** The label it was saved under. */
  name: string;
  /** The worktree database it is a save point of. */
  of: string;
  savedAt: string | null;
}

/**
 * Checkpoints of this project's worktree databases — of `dbName` only when given.
 * Ownership comes from provenance (`checkpointOf`), never from the name: the
 * checkpoint prefix is shared by every project on the server.
 */
export async function listCheckpoints(connector: PgConnector, naming: NamingConfig, dbName?: string): Promise<CheckpointInfo[]> {
  const rows = await listDbsWithMetaByPrefix(connector, CHECKPOINT_DB_PREFIX);
  const checkpoints: CheckpointInfo[] = [];

  for (const { meta, name } of rows) {
    const { checkpointName, checkpointOf } = meta;

    if (checkpointName === undefined || checkpointOf === undefined) {
      continue;
    }

    const mine = dbName === undefined ? isWorktreeCloneDbName(checkpointOf, naming) : checkpointOf === dbName;

    if (mine) {
      checkpoints.push({ dbName: name, name: checkpointName, of: checkpointOf, savedAt: meta.clonedAt ?? null });
    }
  }

  return checkpoints;
}

/** What refers to the data that a snapshot or a copy of it has. */
interface StartUse {
  /** The base does, for as long as its last promote can be undone: the promoted branch then gets this start back. */
  isForUndo: boolean;
  /** The databases that began with it. */
  usedBy: string[];
}

/** What of `rows`, every database on the server, refers to the data `startId`. */
function startUseIn(startId: string, rows: { meta: DbMeta; name: string }[]): StartUse {
  const isThere = (name: string | undefined): boolean => rows.some((row) => row.name === name);
  const users = rows.filter(({ meta }) => meta.start === startId);

  return {
    isForUndo: users.some(({ meta }) => meta.kind === "base" && isThere(meta.oldBase) && isThere(meta.promotedFrom)),
    usedBy: users.filter(({ meta }) => meta.kind !== "base").map(({ name }) => name),
  };
}

export const isStartInUse = ({ isForUndo, usedBy }: StartUse): boolean => isForUndo || usedBy.length > 0;

/** {@link StartUse} of the data `startId`, by the databases of any project on the server. */
export async function startUse(connector: PgConnector, startId: string): Promise<StartUse> {
  return startUseIn(startId, await listDbsWithMetaByPrefix(connector, ""));
}

/** A snapshot kept under a name of its own when its data was about to change, because it is in use. Otherwise it can go. */
export interface StartCopy extends StartUse {
  dbName: string;
  startId: string;
}

/** The starting copies of this project's base. The snapshot itself, which newer branches began with, is not among them. */
export async function listStartCopies(connector: PgConnector, { baseDbName }: NamingConfig): Promise<StartCopy[]> {
  const rows = await listDbsWithMetaByPrefix(connector, "");

  return rows.flatMap(({ meta: { clonedFrom, startId }, name }) =>
    clonedFrom === baseDbName && startId !== undefined && name === startDbName(baseDbName, startId)
      ? [{ dbName: name, startId, ...startUseIn(startId, rows) }]
      : []
  );
}

/** A database this tool manages for a project. */
export interface ManagedDb {
  name: string;
  /**
   * The user pinned it (`protectedAt` set) — the same predicate the destructive ops
   * enforce. Purge overrides pins, so callers must surface this before confirming.
   */
  pinned: boolean;
}

/**
 * Every database this tool manages for a project EXCEPT base: the snapshot (and the
 * staging copies an interrupted refresh, promote or backup left behind), the
 * branch databases with their shadows, promote backups, ordered by name, then the
 * starting copies — the enumeration behind purgeProjectDbs and the delete-project
 * preview. A name with the dev prefix is not enough: `shop_dev_tools` can be the
 * base of another project than `shop`, and `shop_dev_test` one that the user made.
 */
export async function listManagedDbs(connector: PgConnector, naming: NamingConfig): Promise<ManagedDb[]> {
  const devPattern = `${escapeLikePrefix(naming.devDbPrefix)}%`;
  const backupPattern = `${escapeLikePrefix(backupDbPrefix(naming))}%`;
  const startCopies = await listStartCopies(connector, naming);

  const managed = await connector.withClient("postgres", async (client) => {
    const { rows } = await client.query<{ comment: string | null; datname: string }>(
      `SELECT datname, pg_catalog.shobj_description(d.oid, 'pg_database') AS comment FROM pg_database d
       WHERE datname <> $1 AND (datname = ANY($2) OR datname LIKE $3 ESCAPE '\\' OR datname LIKE $4 ESCAPE '\\') ORDER BY datname;`,
      [naming.baseDbName, [naming.snapshotDbName, ...Object.values(stagingDbNames(naming))], devPattern, backupPattern]
    );

    const dbs = rows.map((row) => ({ meta: parseDbMeta(row.comment), name: row.datname }));

    return dbs
      .filter(
        (db) =>
          !isWorktreeCloneDbName(db.name, naming) ||
          ((isMadeForBranch(db) || db.meta.shadowOf !== undefined) && otherProjectOf(db, dbs, naming) === null)
      )
      .map(({ meta, name }) => ({ name, pinned: Boolean(meta.protectedAt) }));
  });

  return [...managed, ...startCopies.map(({ dbName }) => ({ name: dbName, pinned: false }))];
}
