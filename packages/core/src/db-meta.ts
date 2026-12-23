/**
 * Provenance stored as a JSON `COMMENT ON DATABASE` — there is no external state
 * store. The single source of truth for the shape: {@link setDbComment} writes it
 * and the app's topology + the CLI read it back via shobj_description(), so every
 * reader interprets provenance identically instead of drifting.
 */
import type { PgConnector } from "./pg-ports";
import { assertSafeIdentifier } from "./worktree-naming";

export interface DbMeta {
  /**
   * On the snapshot: base's cumulative row-write counter (pg_stat_database
   * inserted + updated + deleted) read just before the snapshot was copied, so
   * later writes to base can be detected without reading base itself.
   */
  baseWrites?: string;
  /** On a checkpoint database: its label (the slug the user saved it under). */
  checkpointName?: string;
  /** On a checkpoint database: the worktree DB it is a save point of. */
  checkpointOf?: string;
  clonedAt?: string;
  /** The database this one was copied from; on the snapshot, the base it was taken of. */
  clonedFrom?: string;
  /**
   * On a worktree DB: when it was last promoted into base. Unlike base's
   * promotedFrom (which only names the most recent promote), this survives later
   * promotes by other branches — the durable "already promoted" mark.
   */
  lastPromotedAt?: string;
  /** When the last merge into this database was. */
  mergedAt?: string;
  /** The database whose changes that merge brought. */
  mergedFrom?: string;
  promotedAt?: string;
  promotedFrom?: string;
  /** Set when the user pins the database; destructive ops refuse while present. */
  protectedAt?: string;
  restoredAt?: string;
  restoredFrom?: string;
  /** On a shadow database: the worktree DB it belongs to. */
  shadowOf?: string;
  snapshotAt?: string;
  /** On a worktree or checkpoint database: the {@link startId} of the data it began with. */
  start?: string;
  /**
   * On the snapshot and on a starting copy (see listStartCopies in ./db-catalog): a random id
   * for its data. The snapshot gets another one whenever its data changes.
   */
  startId?: string;
  /** On a worktree or checkpoint database: where the server stood before it was cloned (see SnapshotSync in ./pg-ports). */
  startPoint?: string;
  /** On the snapshot: where base stood when it was copied (see SnapshotSync in ./pg-ports). */
  syncPoint?: string;
  /** On a worktree DB: the branch its worktree had when the link was last written. */
  worktreeBranch?: string;
  /** On a worktree DB: the id that branch carries, by which it is found after a rename (see branch-id.ts). */
  worktreeBranchId?: string;
  /** On a worktree DB: its worktree's root directory when the link was last written. */
  worktreePath?: string;
  /**
   * On a worktree DB: the clone its worktree belongs to (its id and git directory), or `SEVERAL_REPOS`. Two clones of
   * a repo can share a base.
   */
  worktreeRepo?: string;
  /** Set when the worktree was removed (hook/CLI) but the DB was kept for sweeping. */
  worktreeRemovedAt?: string;
  /**
   * On a worktree DB: the token of the worktree it belongs to — the link that survives
   * branch renames and worktree moves (see worktree-link.ts).
   */
  worktreeToken?: string;
}

/** The known {@link DbMeta} fields — all optional strings; {@link sanitizeDbMeta} drops
 * anything else so a foreign comment can't inject unexpected types readers trust. */
const DB_META_KEYS = [
  "baseWrites",
  "checkpointName",
  "checkpointOf",
  "clonedAt",
  "clonedFrom",
  "lastPromotedAt",
  "mergedAt",
  "mergedFrom",
  "promotedAt",
  "promotedFrom",
  "protectedAt",
  "restoredAt",
  "restoredFrom",
  "shadowOf",
  "snapshotAt",
  "start",
  "startId",
  "startPoint",
  "syncPoint",
  "worktreeBranch",
  "worktreeBranchId",
  "worktreePath",
  "worktreeRemovedAt",
  "worktreeRepo",
  "worktreeToken",
] as const satisfies readonly (keyof DbMeta)[];

/** Copy only the known DbMeta keys whose value is a string. Provenance is read back as
 * authoritative, so a hand-edited or foreign comment must not slip non-string fields
 * (e.g. an object where a name is expected) past the type into the readers. */
function sanitizeDbMeta(parsed: Record<string, unknown>): DbMeta {
  const meta: DbMeta = {};
  for (const key of DB_META_KEYS) {
    const value = parsed[key];
    if (typeof value === "string") {
      meta[key] = value;
    }
  }
  return meta;
}

/**
 * Parse a database's JSON comment back into {@link DbMeta}. Tolerant of absent,
 * non-JSON, or non-object comments (all yield {}) so a hand-edited or foreign
 * comment can never break a reader. Shared by the app's topology and the CLI so
 * every reader interprets provenance identically.
 */
export function parseDbMeta(comment: string | null): DbMeta {
  if (!comment) {
    return {};
  }
  try {
    const parsed = JSON.parse(comment);
    return typeof parsed === "object" && parsed !== null ? sanitizeDbMeta(parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

/**
 * Store self-describing provenance as a JSON comment on the database, read back
 * by the topology via shobj_description(). Exported for worktree-ops only — not
 * part of the package's re-exported surface.
 */
export async function setDbComment(connector: PgConnector, dbName: string, meta: DbMeta): Promise<void> {
  await connector.withClient("postgres", (client) => client.query(dbCommentSql(dbName, meta)));
}

/** The statement behind {@link setDbComment}, for worktree-ops to run together with others. */
export function dbCommentSql(dbName: string, meta: DbMeta): string {
  assertSafeIdentifier("database name", dbName);
  // An E'' literal escapes backslashes itself, so the JSON (whose escapes are
  // backslashes) round-trips whatever the server's standard_conforming_strings is.
  const literal = JSON.stringify(meta).replace(/\\/g, "\\\\").replace(/'/g, "''");
  return `COMMENT ON DATABASE "${dbName}" IS E'${literal}';`;
}

/** Read a database's provenance comment back into {@link DbMeta} ({} when absent). */
export async function readDbMeta(connector: PgConnector, dbName: string): Promise<DbMeta> {
  return connector.withClient("postgres", async (client) => {
    const { rows } = await client.query<{ comment: string | null }>(
      "SELECT shobj_description(d.oid, 'pg_database') AS comment FROM pg_database d WHERE d.datname = $1",
      [dbName]
    );
    return parseDbMeta(rows[0]?.comment ?? null);
  });
}

/** Provenance for a batch of databases in one catalog query; absent DBs are omitted. */
export async function readDbMetas(connector: PgConnector, dbNames: string[]): Promise<Map<string, DbMeta>> {
  if (dbNames.length === 0) {
    return new Map();
  }
  return connector.withClient("postgres", async (client) => {
    const { rows } = await client.query<{ comment: string | null; name: string }>(
      "SELECT d.datname AS name, shobj_description(d.oid, 'pg_database') AS comment FROM pg_database d WHERE d.datname = ANY($1)",
      [dbNames]
    );
    return new Map(rows.map((row) => [row.name, parseDbMeta(row.comment)]));
  });
}
