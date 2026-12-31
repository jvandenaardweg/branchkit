/**
 * Provenance stored as a JSON `COMMENT ON DATABASE` — there is no external state
 * store. The single source of truth for the shape: {@link setDbComment} writes it
 * and the app's topology + the CLI read it back via shobj_description(), so every
 * reader interprets provenance identically instead of drifting.
 */
import type { PgConnector } from "./pg-ports";
import { assertSafeIdentifier, CHECKPOINT_DB_PREFIX } from "./worktree-naming";

/** What a comment can say, of any kind of database: {@link FIELDS} has which kind has what. */
export interface DbMeta {
  /** Not in a comment from before it was written: ask {@link kindOf}. */
  kind?: DbKind;
  /** On a worktree DB: what it is for, in the user's or an agent's words. */
  about?: string;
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
  /** On a worktree DB: how many of its rows the last merge into base left behind, which are nowhere else. Not there without any. */
  leftBehind?: string;
  /** On a worktree DB: when `branchkit new` first saw that its worktree or branch is gone. It drops such a one after a while, where that is turned on. */
  leftOverSince?: string;
  /** When the last merge into this database was. */
  mergedAt?: string;
  /** The database whose changes that merge brought. */
  mergedFrom?: string;
  /** When the merges into this database were that nobody undid, the last one at the end. Also one that found nothing to write. */
  merges?: string;
  /** On base: the backup that is what was here before the last promote or restore. */
  oldBase?: string;
  promotedAt?: string;
  promotedFrom?: string;
  /** Set when the user pins the database; destructive ops refuse while present. */
  protectedAt?: string;
  restoredAt?: string;
  restoredFrom?: string;
  /** On a shadow database: the worktree DB it belongs to. */
  shadowOf?: string;
  snapshotAt?: string;
  /**
   * On a worktree or checkpoint database: the {@link startId} of the data it began with. On base: what the last promoted database
   * had here until then, for when that promote is undone, as are the `startPoint` and `leftBehind` there.
   */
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
  /** On a worktree DB whose `worktreeRepo` is `SEVERAL_REPOS`: which clones have used it, each with the token of its last worktree there, as JSON. Not there when a version before it wrote that. */
  worktreeClones?: string;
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

/**
 * What a database is, and which {@link DbMeta} fields one of that kind has. A snapshot that is kept because a branch began
 * with it (see listStartCopies in ./db-catalog) is still a `snapshot`.
 */
const FIELDS = {
  backup: ["protectedAt"],
  base: [
    "leftBehind",
    "mergedAt",
    "mergedFrom",
    "merges",
    "oldBase",
    "promotedAt",
    "promotedFrom",
    "restoredAt",
    "restoredFrom",
    "start",
    "startPoint",
  ],
  branch: [
    "about",
    "clonedAt",
    "clonedFrom",
    "lastPromotedAt",
    "leftBehind",
    "leftOverSince",
    "mergedAt",
    "mergedFrom",
    "merges",
    "protectedAt",
    "restoredAt",
    "restoredFrom",
    "start",
    "startPoint",
    "worktreeBranch",
    "worktreeBranchId",
    "worktreeClones",
    "worktreePath",
    "worktreeRemovedAt",
    "worktreeRepo",
    "worktreeToken",
  ],
  checkpoint: ["checkpointName", "checkpointOf", "clonedAt", "mergedAt", "mergedFrom", "merges", "start", "startPoint"],
  shadow: ["clonedAt", "protectedAt", "shadowOf"],
  snapshot: ["baseWrites", "clonedFrom", "snapshotAt", "startId", "syncPoint"],
} as const satisfies Record<string, ReadonlyArray<keyof DbMeta>>;

export type DbKind = keyof typeof FIELDS;

/** The provenance of a database of kind `K`. */
export type MetaOf<K extends DbKind> = Pick<DbMeta, (typeof FIELDS)[K][number]>;

/** Written with every comment, so that a later Branchkit that keeps something else can tell. Comments from before it have none. */
const VERSION = 1;

const isKind = (value: unknown): value is DbKind => typeof value === "string" && Object.hasOwn(FIELDS, value);

/**
 * What the database with this provenance is. A comment from before kinds were written tells it by what it has; undefined
 * when that says nothing, as for a database that Branchkit did not make.
 */
export function kindOf(meta: DbMeta): DbKind | undefined {
  if (meta.kind !== undefined) {
    return meta.kind;
  }

  if (meta.checkpointOf !== undefined) {
    return "checkpoint";
  }

  if (meta.shadowOf !== undefined) {
    return "shadow";
  }

  if (meta.snapshotAt !== undefined) {
    return "snapshot";
  }

  // Of the two that can be restored, only a branch goes back to a checkpoint. That can be all a comment from then says: when
  // its database was dropped before the restore.
  const isRolledBack = meta.restoredFrom?.startsWith(CHECKPOINT_DB_PREFIX) ?? false;

  if (meta.clonedFrom !== undefined || meta.worktreeToken !== undefined || meta.start !== undefined || isRolledBack) {
    return "branch";
  }

  return meta.promotedFrom === undefined && meta.restoredFrom === undefined && meta.mergedFrom === undefined ? undefined : "base";
}

/**
 * Whether Branchkit recorded where the database comes from. A pin or a description says nothing of that, nor does the kind
 * beside it: Branchkit up to 0.3.0 wrote that on a database that it did not make, when that was pinned.
 */
export const hasRecord = (meta: DbMeta): boolean => Object.keys(meta).some((key) => !["about", "kind", "protectedAt"].includes(key));

/** What a branch's database has when Branchkit made it: every version wrote one of these with the copy itself. */
const ORIGIN = ["clonedAt", "clonedFrom", "restoredFrom", "start"] as const;

/**
 * `meta` without the link to a worktree when it has no origin. Branchkit up to 0.3.0 pinned a database that it did not make,
 * and linked one to the worktree whose branch had its name: the database stays the user's.
 */
function withoutForeignLink(meta: DbMeta): DbMeta {
  const kind = kindOf(meta);

  if ((kind !== undefined && kind !== "branch") || ORIGIN.some((key) => meta[key] !== undefined)) {
    return meta;
  }

  const isLink = (key: string): boolean => key === "kind" || key === "lastPromotedAt" || key.startsWith("worktree");

  return Object.fromEntries(Object.entries(meta).filter(([key]) => !isLink(key)));
}

/** Copy only the fields a database of this kind has, and those only when they are strings. Provenance is read back as
 * authoritative, so a hand-edited or foreign comment must not slip non-string fields
 * (e.g. an object where a name is expected) past the type into the readers. */
function sanitizeDbMeta(parsed: Record<string, unknown>): DbMeta {
  const kind = isKind(parsed.kind) ? parsed.kind : undefined;
  const meta: DbMeta = kind === undefined ? {} : { kind };

  for (const key of kind === undefined ? Object.values(FIELDS).flat() : FIELDS[kind]) {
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

    return typeof parsed === "object" && parsed !== null ? withoutForeignLink(sanitizeDbMeta(parsed as Record<string, unknown>)) : {};
  } catch {
    return {};
  }
}

/**
 * Store self-describing provenance as a JSON comment on the database, read back
 * by the topology via shobj_description(). Exported for worktree-ops only — not
 * part of the package's re-exported surface.
 */
export async function setDbComment<K extends DbKind>(
  connector: PgConnector,
  dbName: string,
  kind: K | undefined,
  meta: MetaOf<K>
): Promise<void> {
  await connector.withClient("postgres", (client) => client.query(dbCommentSql(dbName, kind, meta)));
}

/** The statement behind {@link setDbComment}, for worktree-ops to run together with others. Without a `kind`, it says none. */
export function dbCommentSql<K extends DbKind>(dbName: string, kind: K | undefined, meta: MetaOf<K>): string {
  assertSafeIdentifier("database name", dbName);

  return `COMMENT ON DATABASE "${dbName}" IS ${quoteLiteral(JSON.stringify({ version: VERSION, ...sanitizeDbMeta({ ...meta, kind }) }))};`;
}

/** `text` as a string in SQL. An E'' literal escapes backslashes itself, so it round-trips whatever the server's standard_conforming_strings is. */
export function quoteLiteral(text: string): string {
  return `E'${text.replace(/\\/g, "\\\\").replace(/'/g, "''")}'`;
}

/** Read a database's provenance comment back into {@link DbMeta} ({} when absent). */
export async function readDbMeta(connector: PgConnector, dbName: string): Promise<DbMeta> {
  return connector.withClient("postgres", async (client) => {
    const { rows } = await client.query<{ comment: string | null }>(
      "SELECT pg_catalog.shobj_description(d.oid, 'pg_database') AS comment FROM pg_database d WHERE d.datname = $1",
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
      "SELECT d.datname AS name, pg_catalog.shobj_description(d.oid, 'pg_database') AS comment FROM pg_database d WHERE d.datname = ANY($1)",
      [dbNames]
    );

    return new Map(rows.map((row) => [row.name, parseDbMeta(row.comment)]));
  });
}
