/**
 * In-process, event-emitting per-worktree database operations.
 *
 * This is the source of truth for DB mutations, shared by the desktop app and
 * the standalone CLI. Everything runs in-process (no Docker, no host psql):
 * all SQL goes through an injected {@link PgConnector} (backed by the
 * `pg` client) and dump/restore goes through an injected {@link PgToolRunner}
 * (backed by bundled `pg_dump`/`pg_restore`). Progress is streamed via `onEvent`
 * instead of `console.log`, so the UI can show it live.
 *
 * The invariant naming + migration-assessment logic is imported from the shared
 * modules — this module only owns orchestration.
 */
import { randomBytes } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";

import type { MigrationAdapter } from "./adapters/adapter";
import { compareDrizzleLogs } from "./adapters/drizzle";
import {
  isStartInUse,
  listCheckpoints,
  listManagedDbs,
  listProjectDbs,
  listStartCopies,
  type ProjectDbKind,
  type StartCopy,
  startUse,
} from "./db-catalog";
import { keepDatabaseGrants, keepGrants } from "./db-grants";
import {
  type DbKind,
  type DbMeta,
  dbCommentSql,
  hasRecord,
  kindOf,
  type MetaOf,
  quoteLiteral,
  readDbMeta,
  readDbMetas,
  setDbComment,
} from "./db-meta";
import { copyDbSettings } from "./db-settings";
import { CodedError, messageOf, RefusalError } from "./errors";
import type { DbLock, DbLockHeld, OnEvent, PgConnector, PgToolRunner, SnapshotSync, SqlClient } from "./pg-ports";
import { detectCollationMismatch } from "./promote-presentation";
import { readDbWriteCount } from "./snapshot-freshness";
import { assertNotTaken, type DbWithMeta, hasWorktreeLink, recordedLink, type WorktreeLink } from "./worktree-link";
import { firstPromoteBlocker, type MigrationReference, missingFrom, readMigrationStatus } from "./worktree-migrations";
import {
  assertNamingSafe,
  assertSafeIdentifier,
  backupDbName,
  backupDbPrefix,
  CHECKPOINT_DB_PREFIX,
  checkpointDbName,
  cutCheckpointDbName,
  isBackupDbName,
  isWorktreeCloneDbName,
  MAX_CHECKPOINT_NAME_LENGTH,
  type NamingConfig,
  shadowDbNameFor,
  shadowDbNamesOf,
  slugifyCheckpointName,
  stagingDbNames,
  startDbName,
} from "./worktree-naming";

// assertNamingSafe now lives in the dependency-free worktree-naming module (so the
// sandboxed renderer and the shared project schema can import it without pulling in
// this module's node-only dependencies). Re-exported here for its existing callers,
// like the provenance model (./db-meta) and catalog enumeration (./db-catalog) split
// out of this file — setDbComment stays private to the ops (not re-exported).
export { assertNamingSafe };
export {
  type CheckpointInfo,
  listCheckpoints,
  listManagedDbs,
  listProjectDbs,
  listStartCopies,
  listWorktreeDbs,
  listWorktreeDbsWithMeta,
  type ManagedDb,
  type ProjectDb,
  type ProjectDbKind,
} from "./db-catalog";
export { type DbMeta, hasRecord, kindOf, parseDbMeta, readDbMeta, readDbMetas } from "./db-meta";

export interface WorktreeOpsContext {
  connector: PgConnector;
  migrations: MigrationAdapter;
  naming: NamingConfig;
  onEvent: OnEvent;
  /** Whether a process works under {@link withLock} right now; without it nothing counts as locked. */
  isLocked?: DbLockHeld;
  /** Moves the counters of `to`, a new base, on to where those of `from` are: branches have ids that one gave out. */
  keepCounters?: (from: string, to: string) => Promise<void>;
  /** Has a new branch take its ids from the counters of base. Without it every database counts for itself. */
  shareCounters?: (dbName: string) => Promise<void>;
  /**
   * Fired the moment an operation is about to replace the snapshot DB (the new copy
   * is complete in a staging database and is swapped in next). Failures before this
   * point leave the snapshot intact, so callers tracking snapshot health must not
   * attribute them to the snapshot.
   */
  onSnapshotRebuildStart?: () => void;
  /**
   * Brings the snapshot up to date with base before every clone (the standalone CLI).
   * Without it a clone gets the data of the last refresh (the desktop app).
   */
  snapshotSync?: SnapshotSync;
  tools: PgToolRunner;
  /** Serializes work on the snapshot across processes; without it (tests) nothing is locked. */
  withLock?: DbLock;
}

/**
 * Refuse a destructive worktree operation targeting the base or snapshot DB.
 * Worktree names come from devDbNameForBranch, but a misconfigured prefix (or a
 * name passed directly) could resolve to base/snapshot; dropping or re-cloning
 * either would destroy the source of truth this tool exists to protect.
 */
function assertNotReservedDb(naming: NamingConfig, dbName: string): void {
  if (dbName !== naming.baseDbName && dbName !== naming.snapshotDbName) {
    return;
  }

  const role = dbName === naming.baseDbName ? "base" : "snapshot";

  throw new RefusalError(`refusing to operate on "${dbName}": it is the ${role} database, not a worktree clone`, {
    code: "NOT_A_BRANCH_DATABASE",
  });
}

function log(ctx: WorktreeOpsContext, message: string): void {
  ctx.onEvent({ type: "log", data: message });
}

function warn(ctx: WorktreeOpsContext, message: string): void {
  ctx.onEvent({ type: "log", data: `warning: ${message}` });
}

const copySettings = (ctx: WorktreeOpsContext, fromDb: string, toDb: string): Promise<void> =>
  copyDbSettings(ctx.connector, fromDb, toDb, (message) => warn(ctx, message));

/**
 * Bracket a phase of a multi-step operation with step:start/step:done events so
 * renderers can show a live checklist. A failing phase emits no step:done — the
 * thrown error carries the failure story.
 */
export async function step<T>(ctx: Pick<WorktreeOpsContext, "onEvent">, id: string, label: string, fn: () => Promise<T>): Promise<T> {
  ctx.onEvent({ type: "step:start", step: id, data: label });
  const result = await fn();

  ctx.onEvent({ type: "step:done", step: id, data: label });

  return result;
}

/**
 * Everything that builds, replaces or clones the snapshot runs in here, one process at a
 * time: parallel agents each run `new`, and without this they all rebuild a missing
 * snapshot in the same staging database. Keyed by the snapshot, which two bases can
 * share. Not reentrant, so the functions called inside must be the unlocked ones.
 */
function withSnapshotLock<T>(ctx: WorktreeOpsContext, fn: () => Promise<T>): Promise<T> {
  const { lockOf, waitStep } = snapshotLock(ctx.naming);

  return withDbLock(ctx, lockOf, waitStep, fn);
}

/** The database whose lock something is made under, and the step that waits for that lock. */
interface MadeUnder {
  lockOf: string;
  waitStep: string;
}

/** What {@link withSnapshotLock} takes. */
const snapshotLock = (naming: NamingConfig): MadeUnder => ({ lockOf: naming.snapshotDbName, waitStep: "wait-snapshot" });

/** What a backup is made under, by its staging name `staging`. A lock of its own: new branches don't have to wait for a backup. */
const backupLock = (staging: string): MadeUnder => ({ lockOf: staging, waitStep: "wait-backup" });

/**
 * Everything that copies or replaces the worktree DB `dbName`, or changes what it began with,
 * runs in here. When it needs the snapshot too, take this lock first and that one inside it,
 * never the other way around. Not reentrant either.
 */
export async function withBranchLock<T>(ctx: WorktreeOpsContext, dbName: string, fn: () => Promise<T>): Promise<T> {
  // The snapshot's name would take the lock that is about to be taken inside this one, and wait for itself.
  assertNotReservedDb(ctx.naming, dbName);

  return withDbLock(ctx, dbName, "wait-branch", fn);
}

/** The key of the lock on `dbName`, for every process on this server. */
const lockKeyOf = (dbName: string): string => `branchkit:${dbName}`;

async function withDbLock<T>(ctx: WorktreeOpsContext, dbName: string, waitStep: string, fn: () => Promise<T>): Promise<T> {
  if (!ctx.withLock) {
    return fn();
  }

  const waiting = { data: `wait for another branchkit to finish with ${dbName}`, step: waitStep };
  let waited = false;

  return ctx.withLock(
    lockKeyOf(dbName),
    () => {
      if (waited) {
        ctx.onEvent({ type: "step:done", ...waiting });
      }

      return fn();
    },
    () => {
      waited = true;
      ctx.onEvent({ type: "step:start", ...waiting });
    }
  );
}

function nowIso(): string {
  return new Date().toISOString();
}

function timestamp(): string {
  return new Date()
    .toISOString()
    .replace(/[^0-9]/g, "")
    .slice(0, 14);
}

async function databaseExists(connector: PgConnector, dbName: string): Promise<boolean> {
  return connector.withClient("postgres", async (client) => {
    const { rows } = await client.query("SELECT 1 FROM pg_database WHERE datname = $1", [dbName]);

    return rows.length > 0;
  });
}

/** Which of `dbNames` exist — one catalog round trip instead of one per name. */
async function databasesExist(connector: PgConnector, dbNames: string[]): Promise<Set<string>> {
  return connector.withClient("postgres", async (client) => {
    const { rows } = await client.query<{ datname: string }>("SELECT datname FROM pg_database WHERE datname = ANY($1)", [dbNames]);

    return new Set(rows.map((row) => row.datname));
  });
}

/**
 * The one DROP statement every drop site runs. No existence pre-check: IF EXISTS
 * already handles absence (a NOTICE, not an error), and the check cost a full
 * connect/disconnect per drop site. WITH (FORCE) (Postgres 13+) terminates remaining
 * connections atomically, avoiding a terminate -> drop race if a client reconnects
 * in between. Callers must have passed `dbName` through `assertSafeIdentifier`.
 */
function dropDatabaseSql(dbName: string, force = true): string {
  return `DROP DATABASE IF EXISTS "${dbName}"${force ? " WITH (FORCE)" : ""};`;
}

function renameDatabaseSql(from: string, to: string): string {
  return `ALTER DATABASE "${from}" RENAME TO "${to}";`;
}

function disconnectClientsSql(dbName: string): string {
  return `SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = ${quoteLiteral(dbName)} AND pid <> pg_backend_pid();`;
}

async function dropDatabase(connector: PgConnector, dbName: string, force = true): Promise<void> {
  assertSafeIdentifier("database name", dbName);
  await connector.withClient("postgres", (client) => client.query(dropDatabaseSql(dbName, force)));
}

/**
 * Pin (or unpin) a worktree database. While pinned, drop/re-clone/sweep refuse it.
 * Base/snapshot are refused — they are already implicitly protected. Merges into
 * the existing comment so provenance (clonedFrom/clonedAt) survives the toggle.
 */
export async function setWorktreeDbProtected(connector: PgConnector, naming: NamingConfig, dbName: string, value: boolean): Promise<void> {
  assertSafeIdentifier("database name", dbName);
  assertNotReservedDb(naming, dbName);
  const meta = await readDbMeta(connector, dbName);
  // What is recorded goes before the name. A backup from before kinds were written has nothing, or what base had.
  const kind = meta.kind ?? (isBackupDbName(dbName, naming) ? "backup" : (kindOf(meta) ?? "branch"));

  assertKind(dbName, { kind }, ["backup", ...BRANCH_KINDS]);
  // One that nothing says Branchkit made stays that: with a kind it would be taken for a branch's.
  const known = kind === "backup" || hasRecord(meta) ? kind : undefined;

  await setDbComment(connector, dbName, known, { ...meta, protectedAt: value ? nowIso() : undefined });
}

/** The longest description: it has to fit on a line of a list. */
const MAX_ABOUT = 200;

/** `text` as a description is kept: on one line. Undefined when nothing is left of it. */
export function cleanDescription(text: string): string | undefined {
  const line = text.replaceAll(/[\s\p{Cc}]+/gu, " ").trim();

  if (line.length > MAX_ABOUT) {
    throw new RefusalError(`a description can have ${MAX_ABOUT} characters, and this one has ${line.length}`, { code: "USAGE" });
  }

  return line === "" ? undefined : line;
}

/** Record what a worktree database is for, in place of what was there. An empty `text` takes that away. Returns what is recorded now. */
export async function setWorktreeDbAbout(
  connector: PgConnector,
  naming: NamingConfig,
  dbName: string,
  text: string
): Promise<string | null> {
  const about = cleanDescription(text);

  assertSafeIdentifier("database name", dbName);
  assertNotReservedDb(naming, dbName);
  const meta = await readDbMeta(connector, dbName);

  // As for a pin: what is recorded goes before the name.
  assertKind(dbName, { kind: kindOf(meta) ?? (isBackupDbName(dbName, naming) ? "backup" : undefined) }, ["branch"]);
  // And a database that nothing says Branchkit made stays that.
  await setDbComment(connector, dbName, hasRecord(meta) ? "branch" : undefined, { ...meta, about });

  return about ?? null;
}

/** What a database can be that has the name of a branch's: a shadow is dropped and replaced like one. */
const BRANCH_KINDS: readonly DbKind[] = ["branch", "shadow"];

/**
 * Refuse a database that is recorded as something else than its name says. The names of two projects on one server can
 * overlap: the snapshot of `shop_dev_tools` looks like a branch of `shop`. One without a record passes.
 */
function assertKind(dbName: string, { kind }: DbMeta, expected: readonly DbKind[]): void {
  if (kind !== undefined && !expected.includes(kind)) {
    throw new RefusalError(`refusing to operate on "${dbName}": it is recorded as a ${kind}, of another project on this server`, {
      code: "NOT_A_BRANCH_DATABASE",
    });
  }
}

/**
 * Refuse to replace or clone a database that has the snapshot's name and is something else: `blog_snapshot` can be the user's
 * own. Every version of Branchkit recorded what its snapshot is, so one without a record is not taken for one either.
 */
function assertOwnSnapshot({ baseDbName, snapshotDbName }: NamingConfig, meta: DbMeta): void {
  if (kindOf(meta) !== "snapshot") {
    throw new RefusalError(
      `refusing to use "${snapshotDbName}": Branchkit did not make it, and needs that name for its own copy of ${baseDbName}. Rename that database, or drop it if nothing needs it, and try again`,
      { code: "NAME_TAKEN" }
    );
  }
}

/** Refuse to drop or replace a database that is pinned, or that is not one of the `expected` kinds. Returns what is recorded on it. */
async function assertExpendable(connector: PgConnector, dbName: string, expected: readonly DbKind[]): Promise<DbMeta> {
  const meta = await readDbMeta(connector, dbName);

  assertKind(dbName, meta, expected);
  assertNotPinned(dbName, meta);

  return meta;
}

function assertNotPinned(dbName: string, { protectedAt }: DbMeta): void {
  if (protectedAt) {
    throw new RefusalError(`refusing to operate on "${dbName}": it is protected — unprotect it first`, { code: "PROTECTED" });
  }
}

/** Refuse a destructive operation while the database is pinned. */
export async function assertNotProtectedDb(connector: PgConnector, dbName: string): Promise<void> {
  assertNotPinned(dbName, await readDbMeta(connector, dbName));
}

async function createEmptyDatabase(connector: PgConnector, dbName: string): Promise<void> {
  assertSafeIdentifier("database name", dbName);
  await connector.withClient("postgres", (client) => client.query(`CREATE DATABASE "${dbName}";`));
}

/**
 * Create `dbName` empty, for a dump of `sourceDb`: with its encoding and locale, by which text sorts and compares, and from
 * template0, since the dump already has what people put in template1.
 */
async function createDatabaseLike(connector: PgConnector, sourceDb: string, dbName: string): Promise<void> {
  await connector.withClient("postgres", async (client) => {
    // The whole row: which columns there are for the locale differs between Postgres 14, 15, 16 and 17.
    const { rows } = await client.query<{ db: Partial<Record<string, string | null>>; encoding: string }>(
      "SELECT pg_encoding_to_char(d.encoding) AS encoding, to_jsonb(d) AS db FROM pg_database d WHERE d.datname = $1",
      [sourceDb]
    );

    const [{ db, encoding }] = rows;
    const provider = { b: "builtin", c: "libc", i: "icu" }[db.datlocprovider ?? ""];

    const options = {
      ENCODING: encoding,
      LC_COLLATE: db.datcollate,
      LC_CTYPE: db.datctype,
      LOCALE_PROVIDER: provider,
      [`${provider}_LOCALE`]: db.datlocale ?? db.daticulocale,
      ICU_RULES: db.daticurules,
    };

    const given = Object.entries(options).flatMap(([name, value]) => (value ? [` ${name} ${quoteLiteral(value)}`] : []));

    await client.query(`CREATE DATABASE "${dbName}" TEMPLATE template0${given.join("")} ALLOW_CONNECTIONS false;`);
    // Until cloneViaDump is done: its functions belong to the role that restores them, and run with the rights of that one.
    await client.query(`REVOKE CONNECT, TEMPORARY ON DATABASE "${dbName}" FROM PUBLIC;`);
    await client.query(`ALTER DATABASE "${dbName}" ALLOW_CONNECTIONS true;`);
  });
}

/**
 * Replace `toDb` with a full (schema + data + migration history) copy of `fromDb` via dump/restore, with the owners and
 * privileges that a TEMPLATE copy has: `tools` leaves them out, as a restore would set them before all that needs them is there.
 */
async function cloneViaDump(ctx: WorktreeOpsContext, fromDb: string, toDb: string): Promise<void> {
  assertSafeIdentifier("source database", fromDb);
  assertSafeIdentifier("target database", toDb);
  await dropDatabase(ctx.connector, toDb);
  await createDatabaseLike(ctx.connector, fromDb, toDb);
  await ctx.tools.dumpRestore(fromDb, toDb, ctx.onEvent);
  await keepGrants(ctx.connector, { fromDb, startDb: null, toDb }, (message) => warn(ctx, message));
  await ctx.connector.withClient("postgres", (client) => client.query(`GRANT CONNECT, TEMPORARY ON DATABASE "${toDb}" TO PUBLIC;`));
}

/**
 * Replace `toDb` with an instant filesystem-level copy of `fromDb` via
 * `CREATE DATABASE … TEMPLATE`. Kicking the source's connections is acceptable only
 * where the source is idle (the snapshot, a backup, a finished copy) or the user
 * explicitly asked to copy a live WORKTREE database (checkpoint save, fork): it also
 * keeps new connections out for as long as the copy takes. That is why nothing copies
 * the live base this way: refreshSnapshot/backupBase stay dump/restore, and a promote
 * renames it.
 *
 * The terminate + CREATE run on ONE connection but as two SEPARATE statements: a
 * combined multi-statement string runs inside an implicit transaction block, and
 * Postgres refuses CREATE DATABASE there ("cannot run inside a transaction block")
 * regardless of statement position — verified on both v16 and v18. Sharing the
 * session keeps the window in which a client could reconnect to `fromDb` between
 * the two statements to microseconds.
 *
 * Reserved-name protection stays at the worktree-facing call sites (cloneFromSnapshot /
 * ensureWorktreeDb / dropWorktreeDb).
 */
async function cloneViaTemplate(ctx: WorktreeOpsContext, fromDb: string, toDb: string): Promise<void> {
  assertSafeIdentifier("source database", fromDb);
  assertSafeIdentifier("target database", toDb);
  await dropDatabase(ctx.connector, toDb);

  await ctx.connector.withClient("postgres", async (client) => {
    // A client that was just connecting escapes the disconnect. Postgres lets nobody else in and waits 5 seconds for that one to
    // leave before it refuses, so it is disconnected in the meantime. From base, as a connector can have one connection to
    // `postgres`, which the copy uses.
    let running: Promise<unknown> | null = null;

    const late = setInterval(() => {
      running ??= ctx.connector
        .withClient(ctx.naming.baseDbName, (other) => other.query(disconnectClientsSql(fromDb)))
        .catch(() => {})
        .finally(() => {
          running = null;
        });
    }, LATE_CLIENTS_MS);

    try {
      await createFromTemplate(client, fromDb, toDb, disconnectClientsSql(fromDb));
    } finally {
      clearInterval(late);
      // What comes next can need base without clients.
      await running;
    }
  });
}

/** How often {@link cloneViaTemplate} looks for a client that came in late. */
const LATE_CLIENTS_MS = 500;

/**
 * `CREATE DATABASE … TEMPLATE` that copies files instead of pages through the WAL, the default
 * since Postgres 15: seconds instead of up to a minute at 5 GB, and no slower for a small
 * database. Older versions always copy files and don't know the option.
 *
 * Postgres 18 and later can also let the copy share the files until either side changes them, on
 * a file system that can (APFS, XFS, Btrfs): that takes no time and no space. Where it can't,
 * Postgres refuses, and the files are copied after all. `first` runs right before each attempt.
 */
async function createFromTemplate(client: SqlClient, fromDb: string, toDb: string, first?: string): Promise<void> {
  const { rows } = await client.query<{ server_version_num: string }>("SHOW server_version_num");
  const version = Number(rows[0]?.server_version_num);

  const create = async (): Promise<void> => {
    if (first !== undefined) {
      await client.query(first);
    }

    await client.query(`CREATE DATABASE "${toDb}" TEMPLATE "${fromDb}"${version >= 150_000 ? " STRATEGY FILE_COPY" : ""};`);
  };

  if (version < 180_000) {
    return create();
  }

  try {
    await client.query("SET file_copy_method = 'clone';");
    await create();
  } catch (error) {
    await client.query("SET file_copy_method = 'copy';");

    // A client in the way (55006) has nothing to do with how the files are copied.
    if ((error as { code?: unknown } | null)?.code === "55006") {
      throw error;
    }

    await create();
  }
}

/** Whether anyone is connected to `dbName`. Half a second's patience: our own last connection may still be closing. */
async function hasClients(client: SqlClient, dbName: string): Promise<boolean> {
  for (let attempt = 0; attempt < 5; attempt++) {
    const { rows } = await client.query("SELECT 1 FROM pg_stat_activity WHERE datname = $1 AND backend_type = 'client backend' LIMIT 1", [
      dbName,
    ]);

    if (rows.length === 0) {
      return false;
    }

    await sleep(100);
  }

  return true;
}

/**
 * Replace `toDb` with a file copy of the live `fromDb` while nobody uses it, disconnecting no
 * one: false when a client is connected, since Postgres then refuses. A client that connects
 * during the copy waits for it to finish.
 */
async function cloneViaTemplateIfIdle(ctx: WorktreeOpsContext, fromDb: string, toDb: string): Promise<boolean> {
  assertSafeIdentifier("source database", fromDb);
  assertSafeIdentifier("target database", toDb);
  await dropDatabase(ctx.connector, toDb);

  return ctx.connector.withClient("postgres", async (client) => {
    // Asked first: CREATE DATABASE waits 5 seconds for clients to leave before it refuses.
    if (await hasClients(client, fromDb)) {
      return false;
    }

    try {
      await createFromTemplate(client, fromDb, toDb);

      return true;
    } catch (error) {
      // A client connected just now, the role does not own `fromDb`, its collation version changed, …
      log(ctx, `could not copy the files of ${fromDb}: ${messageOf(error)}`);

      return false;
    }
  });
}

export async function refreshSnapshot(ctx: WorktreeOpsContext): Promise<void> {
  assertNamingSafe(ctx.naming);
  await withSnapshotLock(ctx, () => refreshSnapshotLocked(ctx));
}

/** Refuses when the base is not on the server. */
export async function assertBaseExists({ connector, naming }: Pick<WorktreeOpsContext, "connector" | "naming">): Promise<void> {
  if (!(await databaseExists(connector, naming.baseDbName))) {
    throw new CodedError(`base database "${naming.baseDbName}" does not exist — start your stack and migrate it first`, {
      code: "NO_BASE",
    });
  }
}

/** {@link refreshSnapshot} for callers that hold the snapshot lock. `why` a full copy is needed, for its label. */
async function refreshSnapshotLocked(ctx: WorktreeOpsContext, why?: string): Promise<void> {
  const { baseDbName, snapshotDbName } = ctx.naming;

  await assertBaseExists(ctx);
  await assertSnapshotReplaceable(ctx);
  const staging = stagingTargets(ctx.naming);

  // As large as base, and listed nowhere: left behind by a promote or a reset that was cut short.
  await dropDatabase(ctx.connector, staging.base);
  // With a snapshotSync it can be a file copy too, which is only known halfway.
  const method = ctx.snapshotSync ? `full copy${why ? `: ${why}` : ""}` : "pg_dump | pg_restore";

  await step(ctx, "refresh-snapshot", `refresh ${snapshotDbName} from ${baseDbName} (${method})`, async () => {
    // Read before the copy: a write landing during it then reads as "base changed",
    // never as a snapshot that silently lacks it.
    const baseWrites = await readDbWriteCount(ctx.connector, baseDbName);
    // Without a point (no pg_dump, say) the next clone makes a full copy again.
    const syncPoint = await readSyncPoint(ctx, baseDbName);

    // Build beside the snapshot, then swap: a failed or interrupted copy leaves the
    // current snapshot in place (a leftover staging DB is dropped by the next copy).
    if (!(ctx.snapshotSync && (await cloneViaTemplateIfIdle(ctx, baseDbName, staging.snapshot)))) {
      await cloneViaDump(ctx, baseDbName, staging.snapshot);
    }

    await stampSnapshot(ctx, staging.snapshot, { baseWrites, syncPoint });
    await installSnapshot(ctx, staging.snapshot);
  });

  log(ctx, `snapshot ready: ${snapshotDbName}`);
}

/** {@link assertOwnSnapshot}, when there is a database of that name. */
async function assertSnapshotReplaceable({ connector, naming }: WorktreeOpsContext): Promise<void> {
  const meta = (await readDbMetas(connector, [naming.snapshotDbName])).get(naming.snapshotDbName);

  if (meta !== undefined) {
    assertOwnSnapshot(naming, meta);
  }
}

/** Where `dbName` stands now, for a later {@link updateSnapshot}. Undefined without a snapshotSync, or when it can't be read. */
async function readSyncPoint(ctx: WorktreeOpsContext, dbName: string): Promise<string | undefined> {
  return ctx.snapshotSync?.readPoint(dbName).catch(() => undefined);
}

/** Record on the finished copy in `staging` what it is a snapshot of. `at` is where base stood as of that copy. */
async function stampSnapshot(
  ctx: WorktreeOpsContext,
  staging: string,
  at: { baseWrites: string | null; syncPoint: string | undefined }
): Promise<void> {
  await setDbComment(ctx.connector, staging, "snapshot", {
    baseWrites: at.baseWrites ?? undefined,
    clonedFrom: ctx.naming.baseDbName,
    snapshotAt: nowIso(),
    // Only a context that also records a branch's start can say what it began with.
    startId: ctx.snapshotSync && newStartId(),
    syncPoint: at.syncPoint,
  });
}

/** Make the finished, stamped copy in `staging` the snapshot. The comment lives on the database's oid, so it survives the rename. */
async function installSnapshot(ctx: WorktreeOpsContext, staging: string): Promise<void> {
  const { snapshotDbName } = ctx.naming;
  const replaced = await readDbMeta(ctx.connector, snapshotDbName);
  const kept = await startNameInUse(ctx, replaced);

  ctx.onSnapshotRebuildStart?.();

  if (kept !== null) {
    // At most the unfinished copy of a keepStart that was cut short: the snapshot still has this id.
    await dropDatabase(ctx.connector, kept);

    // One string, so one transaction, for the reasons in swapInBase.
    const statements = [
      disconnectClientsSql(snapshotDbName),
      renameDatabaseSql(snapshotDbName, kept),
      renameDatabaseSql(staging, snapshotDbName),
    ];

    const swap = () => swapIn(ctx, staging, snapshotDbName, [statements.join("\n")]);

    await swap().catch(retryWhenInUse(swap)).catch(retryWhenInUse(swap));
    log(ctx, `kept the old snapshot as ${kept}: a branch began with it`);

    return;
  }

  // Two queries: DROP DATABASE cannot run in a transaction block, which one string of statements is.
  await swapIn(ctx, staging, snapshotDbName, [dropDatabaseSql(snapshotDbName), renameDatabaseSql(staging, snapshotDbName)]);
}

// ---------------------------------------------------------------------------
// Starting copies: the data a branch began with, which a merge compares it with
// ---------------------------------------------------------------------------
//
// The snapshot is the start of every branch cloned from it, for as long as its data stays the
// same. Before that changes, and only while a branch or checkpoint refers to it (`start` is its
// `startId`), it is kept under a name of its own: renamed when it is replaced, copied when it is
// updated in place. All of this happens under the snapshot lock.

function newStartId(): string {
  return randomBytes(6).toString("hex");
}

/** The name to keep the snapshot described by `meta` under, or null when nothing refers to its data. */
async function startNameInUse(ctx: WorktreeOpsContext, { clonedFrom, startId }: DbMeta): Promise<string | null> {
  if (startId === undefined || !isStartInUse(await startUse(ctx.connector, startId))) {
    return null;
  }

  return startTarget(ctx.naming, clonedFrom ?? ctx.naming.baseDbName, startId);
}

/** Whether `name` is the base's or the snapshot's, or in the catalog pattern of the clones or the backups. */
const collidesWithProject = (naming: NamingConfig, name: string): boolean =>
  name === naming.baseDbName ||
  name === naming.snapshotDbName ||
  name.startsWith(naming.devDbPrefix) ||
  name.startsWith(backupDbPrefix(naming));

/** The name of the starting copy `startId` of `base`, refused when it collides with the project's other names. */
function startTarget(naming: NamingConfig, base: string, startId: string): string {
  const name = startDbName(base, startId);

  assertSafeIdentifier("starting copy", name);

  // As with a checkpoint: a name in a catalog pattern would be swept as a clone, or restored as a backup.
  if (collidesWithProject(naming, name)) {
    throw new RefusalError(`refusing to go on: the name "${name}" for a starting copy collides with this project's database naming`, {
      code: "NAME_TAKEN",
    });
  }

  return name;
}

/** Copy the snapshot, described by `meta`, to `kept` because its data is about to change, and give the snapshot the id `nextId`. */
async function keepStart(ctx: WorktreeOpsContext, meta: DbMeta, kept: string, nextId: string): Promise<void> {
  const { snapshotDbName } = ctx.naming;

  await cloneViaTemplate(ctx, snapshotDbName, kept);
  // One string, so one transaction: from here on the old id names the copy only.
  const comments = [dbCommentSql(kept, "snapshot", meta), dbCommentSql(snapshotDbName, "snapshot", { ...meta, startId: nextId })];

  await ctx.connector.withClient("postgres", (client) => client.query(comments.join("\n")));
  log(ctx, `kept the old snapshot as ${kept}: a branch began with it`);
}

/** What the worktree DB of a merge began with. */
export interface MergeStart {
  /** Where base stood when this data was copied from it (see SnapshotSync.readPoint in ./pg-ports), if known. */
  basePoint?: string;
  /** Where the server stood before the worktree DB was cloned (see SnapshotSync.readStartPoint), if known. */
  branchPoint?: string;
  dbName: string;
}

/** The start of the worktree DB `dbName`, described by `meta`; `shared` when anything else uses it too. Refuses when there is none. */
export async function findStart(
  ctx: WorktreeOpsContext,
  dbName: string,
  meta: DbMeta
): Promise<{ dbName: string; meta: DbMeta; shared: boolean }> {
  const { baseDbName, snapshotDbName } = ctx.naming;

  if (meta.start === undefined) {
    throw new RefusalError(
      `there is no record of the data ${dbName} began with: a version of branchkit that keeps none made it. A merge needs it. A reset gives it one, and drops its changes; a promote works without`,
      { code: "NO_MERGE_START" }
    );
  }

  const snapshot = await readDbMeta(ctx.connector, snapshotDbName);

  if (snapshot.startId === meta.start) {
    return { dbName: snapshotDbName, meta: snapshot, shared: true };
  }

  const copy = (await listStartCopies(ctx.connector, ctx.naming)).find(({ startId }) => startId === meta.start);

  if (copy === undefined) {
    throw new RefusalError(
      `the copy of the data ${dbName} began with is gone, and a merge needs it. A reset gives ${dbName} a new one, and drops its changes; a promote of it into ${baseDbName} works without`,
      { code: "NO_MERGE_START" }
    );
  }

  const shared = copy.isForUndo || copy.usedBy.some((user) => user !== dbName);

  return { dbName: copy.dbName, meta: await readDbMeta(ctx.connector, copy.dbName), shared };
}

/**
 * The data the worktree DB `dbName` began with, in a database that a merge may write to: when
 * anything else began with it too, `dbName` gets a copy of its own first. Runs inside {@link withBranchLock}.
 */
export async function privateStart(ctx: WorktreeOpsContext, dbName: string): Promise<MergeStart> {
  assertNotReservedDb(ctx.naming, dbName);
  const meta = await readDbMeta(ctx.connector, dbName);

  const result = (start: { dbName: string; meta: DbMeta }): MergeStart => ({
    basePoint: start.meta.syncPoint,
    branchPoint: meta.startPoint,
    dbName: start.dbName,
  });

  const found = await findStart(ctx, dbName, meta);

  if (!found.shared) {
    return result(found); // Nothing else can begin with it while the lock on `dbName` is held.
  }

  return withSnapshotLock(ctx, async () => {
    // Asked again: before this lock, another process could update the snapshot, or rename it.
    const start = await findStart(ctx, dbName, meta);
    const startId = newStartId();
    const name = startTarget(ctx.naming, ctx.naming.baseDbName, startId);
    // Copied under the staging name, so a copy that is cut short is dropped by the next one.
    const staging = stagingTargets(ctx.naming).snapshot;

    await step(ctx, "copy-start", `copy the data ${dbName} began with to ${name}`, async () => {
      await cloneViaTemplate(ctx, start.dbName, staging);
      // Read again: a pin or a link can have been written while this one waited, and copied.
      const now = await readDbMeta(ctx.connector, dbName);

      // One string, so one transaction: the copy is never without the database it is for.
      const statements = [
        renameDatabaseSql(staging, name),
        dbCommentSql(name, "snapshot", { ...start.meta, startId }),
        dbCommentSql(dbName, "branch", { ...now, start: startId }),
      ];

      const swap = () => swapIn(ctx, staging, name, [statements.join("\n")]);

      await swap().catch(retryWhenInUse(swap));
    });

    return result({ dbName: name, meta: start.meta });
  });
}

/**
 * Runs `fn` with the starting copies that `isWanted`: what it writes to one has to hold for all that began with it. None of
 * those can be merged or copied meanwhile. Runs inside {@link withBranchLock} for `dbName`, one of them.
 */
export async function withStartCopies<T>(
  ctx: WorktreeOpsContext,
  dbName: string,
  isWanted: (copy: string) => Promise<boolean>,
  fn: (copies: StartCopy[]) => Promise<T>
): Promise<T> {
  assertNotReservedDb(ctx.naming, dbName);

  const find = async (): Promise<StartCopy[]> => {
    const wanted: StartCopy[] = [];

    for (const copy of await listStartCopies(ctx.connector, ctx.naming)) {
      if (await isWanted(copy.dbName)) {
        wanted.push(copy);
      }
    }

    return wanted;
  };

  const users = new Set((await find()).flatMap(({ usedBy }) => usedBy));
  const branches = [...users].filter((name) => name !== dbName && isWorktreeCloneDbName(name, ctx.naming)).sort();

  // Asked again once they are all locked.
  const run = branches.reduce(
    (next, name) => () => withBranchLock(ctx, name, next),
    () => withSnapshotLock(ctx, async () => fn(await find()))
  );

  return run();
}

/**
 * Drop the starting copies that nothing refers to any more. Runs after whatever removes or moves
 * a reference, without the snapshot lock held. Best-effort: the next one drops them too.
 */
async function dropUnusedStarts(ctx: WorktreeOpsContext): Promise<void> {
  const unused = async () => (await listStartCopies(ctx.connector, ctx.naming)).filter((copy) => !isStartInUse(copy));

  try {
    // Asked first without the lock, which another process can hold for minutes.
    if ((await unused()).length === 0) {
      return;
    }

    await withSnapshotLock(ctx, async () => {
      for (const { dbName } of await unused()) {
        await dropDatabase(ctx.connector, dbName);
        log(ctx, `dropped ${dbName}: no branch began with it any more`);
      }
    });
  } catch (error) {
    warn(ctx, `could not drop the starting copies that are no longer used: ${messageOf(error)}`);
  }
}

/** Run `queries`, the last of which gives `dbName`'s name to the finished copy in `staging`. The caller vouches for both names. */
async function swapIn(ctx: WorktreeOpsContext, staging: string, dbName: string, queries: string[]): Promise<void> {
  let started = false;

  await ctx.connector.withClient("postgres", async (client) => {
    // A connector may run this again when it lost the connection. If the rename had landed by then,
    // `dbName` is the finished copy: moving it out of the way again would leave none.
    const { rows } = await client.query("SELECT 1 FROM pg_database WHERE datname = $1", [staging]);

    if (rows.length === 0) {
      if (started) {
        return;
      }

      throw new CodedError(`the finished copy "${staging}" is gone — "${dbName}" was left as it was`, { code: "CHANGED_MEANWHILE" });
    }

    started = true;

    for (const query of queries) {
      await client.query(query);
    }
  });
}

/**
 * Make `toDb`, a branch or a checkpoint, a copy of `fromDb` with the record `meta` and the settings of `settingsOf`. The copy is
 * finished under a staging name first, and then takes the place of the `toDb` there is, in one transaction for the reasons in
 * {@link swapInBase}. So when it can't be made, or this process is killed, `toDb` is as it was, and it never is without its record.
 * Callers hold the snapshot lock, which the staging names go with: what a killed one left is dropped by the next.
 * `finish` does what is left to do in the copy, and returns what to record about that.
 */
async function installCopy<K extends "branch" | "checkpoint">(
  ctx: WorktreeOpsContext,
  fromDb: string,
  toDb: string,
  {
    finish,
    kind,
    meta,
    settingsOf = fromDb,
  }: { finish?: (staging: string) => Promise<Partial<MetaOf<K>>>; kind: K; meta: MetaOf<K>; settingsOf?: string }
): Promise<void> {
  assertSafeIdentifier("target database", toDb);
  const { base: replaced, snapshot: staging } = stagingTargets(ctx.naming);
  const isReplaced = await databaseExists(ctx.connector, toDb);

  if (isReplaced) {
    await assertNoSubscription(ctx, toDb);
  }

  await dropDatabase(ctx.connector, replaced);

  try {
    await cloneViaTemplate(ctx, fromDb, staging);
    await copyDbSettings(ctx.connector, settingsOf, staging, (message) => warn(ctx, message.replace(staging, toDb)));
    const statements = [renameDatabaseSql(staging, toDb), dbCommentSql(toDb, kind, { ...meta, ...(await finish?.(staging)) })];

    if (isReplaced) {
      statements.unshift(disconnectClientsSql(toDb), renameDatabaseSql(toDb, replaced));
    }

    const swap = async () => {
      // Asked again: it can have been pinned while the copy was made.
      await assertNotProtectedDb(ctx.connector, toDb);
      await swapIn(ctx, staging, toDb, [statements.join("\n")]);
    };

    await swap().catch(retryWhenInUse(swap)).catch(retryWhenInUse(swap));
  } catch (error) {
    // Best-effort: the next copy drops it too.
    await dropDatabase(ctx.connector, staging).catch(() => {});

    throw error;
  }

  if (isReplaced) {
    // What was asked for is done. The next copy drops it as well.
    await dropDatabase(ctx.connector, replaced).catch((error: unknown) =>
      warn(ctx, `could not drop the old ${toDb}, which is called ${replaced} now: ${messageOf(error)}`)
    );
  }
}

/** Refuse to replace a database with a subscription, which Postgres does not drop: it would stay, under the staging name. */
async function assertNoSubscription(ctx: WorktreeOpsContext, dbName: string): Promise<void> {
  const names = await ctx.connector.withClient("postgres", (client) => subscriptionsOf(client, dbName));

  if (names !== "") {
    throw new RefusalError(`refusing to replace "${dbName}": it has the logical replication subscription ${names}. Drop it first`, {
      code: "HAS_SUBSCRIPTION",
    });
  }
}

/** The logical replication subscriptions of `dbName`, quoted, as a list; "" when it has none. */
async function subscriptionsOf(client: SqlClient, dbName: string): Promise<string> {
  const { rows } = await client.query<{ subname: string }>(
    "SELECT subname FROM pg_subscription JOIN pg_database d ON d.oid = subdbid WHERE d.datname = $1",
    [dbName]
  );

  return rows.map((row) => `"${row.subname}"`).join(", ");
}

/** Whether Postgres refused because a client was connected (55006, object_in_use). */
export const isObjectInUse = (error: unknown): boolean => (error as { code?: unknown } | null)?.code === "55006";

/** Runs `fn` again when Postgres refused because a client was connected; rethrows anything else. */
function retryWhenInUse<T>(fn: () => Promise<T>): (error: unknown) => Promise<T> {
  return (error) => {
    if (isObjectInUse(error)) {
      return fn();
    }

    throw error;
  };
}

/**
 * Give base's name to the finished copy in `staging`, and base itself the name `backup` (null when
 * there is no base). It goes to the server as ONE string, which Postgres runs as one transaction:
 * whether a rename fails, the connection drops or this process is killed, either all of it happened
 * or none, so there is always a base. It also keeps the moment in which a client can reconnect
 * between the disconnect and the rename as short as it gets.
 */
async function swapInBase(
  ctx: WorktreeOpsContext,
  staging: string,
  backup: string | null,
  opts: { baseMeta: MetaOf<"base">; opLabel: string }
): Promise<void> {
  const { baseDbName, snapshotDbName } = ctx.naming;
  const baseMeta = { ...opts.baseMeta, oldBase: backup ?? undefined };
  const statements = [renameDatabaseSql(staging, baseDbName), dbCommentSql(baseDbName, "base", baseMeta)];

  if (backup !== null) {
    assertSafeIdentifier("backup database", backup);

    statements.unshift(
      disconnectClientsSql(baseDbName),
      renameDatabaseSql(baseDbName, backup),
      // Where base came from (promotedFrom, …) says nothing about a backup.
      `COMMENT ON DATABASE "${backup}" IS NULL;`
    );
  }

  const swap = () => swapIn(ctx, staging, baseDbName, [statements.join("\n")]);

  try {
    // A client that was just connecting escapes the disconnect. Postgres then refuses the rename, after 5 seconds,
    // and undoes the rest: worth another try, now that the copies are there.
    await swap().catch(retryWhenInUse(swap)).catch(retryWhenInUse(swap));
  } catch (error) {
    // A connection lost at the end says nothing about the outcome, so ask the server.
    const existing = await databasesExist(ctx.connector, [staging, backup ?? baseDbName]).catch(() => null);

    if (existing !== null && !existing.has(staging) && existing.has(backup ?? baseDbName)) {
      return; // All of it happened; only the answer got lost.
    }

    if (backup !== null) {
      ctx.onEvent({
        type: "error",
        data:
          existing === null
            ? `${opts.opLabel} was interrupted. If there is a database "${backup}", that is the old ${baseDbName}: it was replaced, and ${snapshotDbName} still needs a refresh. If not, ${baseDbName} is as it was.`
            : `${opts.opLabel} failed: ${baseDbName} was not replaced and is as it was.`,
      });
    }

    throw error;
  }
}

/**
 * Refuse a base that would make a bad backup once renamed. After the server's collation library
 * changed, Postgres refuses to copy it, so the backup could not be restored (see
 * {@link repairCollation}). And a subscription would move along, and go on filling the backup.
 * Exported for callers that want the refusal before they ask for a confirmation.
 */
export async function assertBaseCanBeBackup(ctx: WorktreeOpsContext, opLabel: "promote" | "restore"): Promise<void> {
  const { baseDbName } = ctx.naming;

  await ctx.connector.withClient("postgres", async (client) => {
    const names = await subscriptionsOf(client, baseDbName);

    if (names !== "") {
      throw new RefusalError(
        `refusing to ${opLabel}: ${baseDbName} has the logical replication subscription ${names}, which would go on in its backup. Drop it first, and create it again afterwards`,
        { code: "HAS_SUBSCRIPTION" }
      );
    }

    const version = await client.query<{ server_version_num: string }>("SHOW server_version_num");

    if (Number(version.rows[0]?.server_version_num) < 150_000) {
      return; // Records no collation version, and copies regardless.
    }

    const { rows } = await client.query<{ actual: string | null; recorded: string | null }>(
      "SELECT datcollversion AS recorded, pg_database_collation_actual_version(oid) AS actual FROM pg_database WHERE datname = $1",
      [baseDbName]
    );

    const mismatch = detectCollationMismatch(rows[0]?.recorded ?? null, rows[0]?.actual ?? null);

    if (mismatch !== null) {
      throw new RefusalError(
        `refusing to ${opLabel}: the server's collation library changed since ${baseDbName} was made, so its backup could not be restored. Connect to ${baseDbName} and run these first:\nREINDEX DATABASE "${baseDbName}";\nALTER DATABASE "${baseDbName}" REFRESH COLLATION VERSION;`,
        { code: "OLD_COLLATION" }
      );
    }
  });
}

/**
 * Drop the logical replication slots that a renamed base took along: its consumers follow the name
 * and find a slot of another database, while the slot makes the server keep its WAL forever.
 */
async function dropReplicationSlots(ctx: WorktreeOpsContext, dbName: string): Promise<void> {
  try {
    await ctx.connector.withClient("postgres", (client) =>
      client.query("SELECT pg_drop_replication_slot(slot_name) FROM pg_replication_slots WHERE database = $1", [dbName])
    );
  } catch (error) {
    warn(ctx, `could not drop the replication slots of "${dbName}": ${messageOf(error)}`);
  }
}

/**
 * The staging databases' names, refused when one would collide with the project's other
 * names (base, a worktree clone, a backup, a checkpoint) — a copy drops any existing
 * database of that name first.
 */
function stagingTargets(naming: NamingConfig): ReturnType<typeof stagingDbNames> {
  const staging = stagingDbNames(naming);

  for (const name of Object.values(staging)) {
    assertSafeIdentifier("staging database", name);

    if (isProjectName(naming, name)) {
      throw new RefusalError(`refusing to go on: the staging name "${name}" collides with this project's database naming`, {
        code: "NAME_TAKEN",
      });
    }
  }

  return staging;
}

/** Whether the staging name `name` is one of the project's other names too. */
const isProjectName = (naming: NamingConfig, name: string): boolean =>
  collidesWithProject(naming, name) || name.startsWith(CHECKPOINT_DB_PREFIX);

/** Each name of `staging` with the lock that it is made under. */
function stagingLocks(
  naming: NamingConfig,
  { backup, base, snapshot }: ReturnType<typeof stagingDbNames>
): Array<MadeUnder & { name: string }> {
  return [
    { ...snapshotLock(naming), name: snapshot },
    { ...snapshotLock(naming), name: base },
    { ...backupLock(backup), name: backup },
  ];
}

/**
 * The copies that were never finished, because what made them was stopped: every database with a staging name while nothing
 * works under its lock. Nothing of the user's is in one, and the next copy drops it. None where one of those names is the
 * project's own: nothing is copied there.
 */
export async function listUnfinishedCopies({
  connector,
  isLocked,
  naming,
}: Pick<WorktreeOpsContext, "connector" | "isLocked" | "naming">): Promise<string[]> {
  const staging = stagingLocks(naming, stagingDbNames(naming));

  if (staging.some(({ name }) => isProjectName(naming, name))) {
    return [];
  }

  const existing = await databasesExist(
    connector,
    staging.map(({ name }) => name)
  );

  const left = staging.filter(({ name }) => existing.has(name));
  const inUse = await Promise.all(left.map(({ lockOf }) => isLocked?.(lockKeyOf(lockOf))));
  const free = left.filter((_, index) => !inUse[index]).map(({ name }) => name);

  if (free.length === 0) {
    return [];
  }

  // A copy that was finished between the two looks gave up its lock, and has its own name by now.
  const still = await databasesExist(connector, free);

  return free.filter((name) => still.has(name));
}

/**
 * Drop the unfinished copy called `name`, under the lock that its name goes with: a copy that is being made right now is waited
 * for, and is no unfinished one after that. Resolves to whether it dropped one, which is never what has no staging name.
 * Not forced: while something is connected to it, Postgres refuses ({@link isObjectInUse}).
 */
export async function dropUnfinishedCopy(ctx: WorktreeOpsContext, name: string): Promise<boolean> {
  const staging = stagingLocks(ctx.naming, stagingTargets(ctx.naming)).find((candidate) => candidate.name === name);

  if (staging === undefined) {
    return false;
  }

  return withDbLock(ctx, staging.lockOf, staging.waitStep, async () => {
    if (!(await databaseExists(ctx.connector, name))) {
      return false;
    }

    await dropDatabase(ctx.connector, name, false);

    return true;
  });
}

/**
 * The name for a backup taken now. Names count in seconds and a copy drops what has its
 * target's name (a rename fails on it), so while an earlier backup has this one, wait for the next second.
 */
async function freeBackupDbName(ctx: WorktreeOpsContext): Promise<string> {
  const name = backupDbName(timestamp(), ctx.naming);

  if (!(await databaseExists(ctx.connector, name))) {
    return name;
  }

  await new Promise((resolve) => {
    setTimeout(resolve, 1000 - (Date.now() % 1000));
  });

  return freeBackupDbName(ctx);
}

/**
 * Full pg_dump | pg_restore copy of the base DB to a timestamped backup database. It gets that
 * name once it is complete: a copy that failed or was cut short must not be there to restore.
 */
export async function backupBase(ctx: WorktreeOpsContext): Promise<string> {
  assertNamingSafe(ctx.naming);
  const { baseDbName } = ctx.naming;

  if (!(await databaseExists(ctx.connector, baseDbName))) {
    throw new CodedError(`base database "${baseDbName}" does not exist — nothing to back up`, { code: "NO_BASE" });
  }

  const staging = stagingTargets(ctx.naming).backup;
  const { lockOf, waitStep } = backupLock(staging);

  return withDbLock(ctx, lockOf, waitStep, async () => {
    const name = await freeBackupDbName(ctx);

    await step(ctx, "backup-base", `back up ${baseDbName} -> ${name}`, async () => {
      try {
        await cloneViaDump(ctx, baseDbName, staging);
        await copySettings(ctx, baseDbName, staging);
        await swapIn(ctx, staging, name, [renameDatabaseSql(staging, name)]);
      } catch (error) {
        // Best-effort: the next backup drops it too.
        await dropDatabase(ctx.connector, staging).catch(() => {});

        throw error;
      }
    });

    log(ctx, `backup ready: ${name}`);

    return name;
  });
}

/**
 * Repair the base DB after the server's collation library changed underneath it
 * (e.g. a glibc upgrade in the Postgres Docker image): Postgres then refuses
 * `CREATE DATABASE … TEMPLATE base` with a "collation version mismatch" error. REINDEX rebuilds every
 * index that could be affected, then REFRESH COLLATION VERSION updates the
 * recorded stamp. Base only: snapshot and worktree DBs self-heal by being
 * recreated. REINDEX must run connected to the target database and outside a
 * transaction (each withClient statement is autocommit).
 */
export async function repairCollation(ctx: WorktreeOpsContext): Promise<void> {
  assertNamingSafe(ctx.naming);
  const { baseDbName } = ctx.naming;

  if (!(await databaseExists(ctx.connector, baseDbName))) {
    throw new CodedError(`base database "${baseDbName}" does not exist — nothing to repair`, { code: "NO_BASE" });
  }

  log(ctx, `reindexing ${baseDbName} (may take a while on large databases)...`);
  await ctx.connector.withClient(baseDbName, (client) => client.query(`REINDEX DATABASE "${baseDbName}";`));
  log(ctx, "refreshing collation version...");
  await ctx.connector.withClient("postgres", (client) => client.query(`ALTER DATABASE "${baseDbName}" REFRESH COLLATION VERSION;`));
  log(ctx, `collation repaired: ${baseDbName}`);
}

/** Refuse `verb`-ing `name` unless it is a backup database (never base or the snapshot). */
function assertBackupDb(naming: NamingConfig, name: string, verb: "drop" | "restore"): void {
  assertNamingSafe(naming);
  assertSafeIdentifier("database name", name);
  const { baseDbName, snapshotDbName } = naming;

  if (!isBackupDbName(name, naming)) {
    throw new RefusalError(`refusing to ${verb} "${name}" — not a backup database (expected ${backupDbPrefix(naming)}<timestamp>)`, {
      code: "NOT_A_BRANCH_DATABASE",
    });
  }

  if (name === baseDbName || name === snapshotDbName) {
    throw new RefusalError(`refusing to ${verb} protected database "${name}"${verb === "restore" ? " onto itself" : ""}`, {
      code: "NOT_A_BRANCH_DATABASE",
    });
  }
}

export async function dropBackupDb(ctx: WorktreeOpsContext, name: string): Promise<void> {
  assertBackupDb(ctx.naming, name, "drop");
  await assertExpendable(ctx.connector, name, ["backup"]);
  await dropDatabase(ctx.connector, name);
  log(ctx, `dropped backup ${name}`);
  await dropUnusedStarts(ctx);
}

/**
 * Migrations on the main checkout missing from a backup's applied history — the
 * advisory "run your migrations after restoring" list. `null` = unknown (no
 * guarding adapter, or the history/disk state is unreadable), never a blocker.
 * Shared by {@link restoreBackupDb}'s warning and the app's restore dialog so
 * both surfaces assess a backup identically.
 */
export async function backupBehindMain(
  migrations: MigrationAdapter,
  connector: PgConnector,
  backupName: string,
  mainWorktreePath: string
): Promise<string[] | null> {
  if (!migrations.guardsPromote) {
    return null;
  }

  try {
    const applied = await migrations.listAppliedMigrations(connector, backupName, [mainWorktreePath]);

    if (applied === null) {
      return null;
    }

    return missingFrom(applied, await migrations.listOnDiskMigrations(mainWorktreePath));
  } catch {
    return null;
  }
}

/**
 * Restore a backup over base (and then the snapshot), so the whole graph reflects
 * the restored state. The current base is kept as a NEW timestamped backup, so a
 * restore is always reversible (undo = restore that backup). Base is replaced by a
 * copy, so the backup being restored survives. Returns the name of the new backup; null
 * when there was no base to keep.
 */
export async function restoreBackupDb(ctx: WorktreeOpsContext, name: string, mainWorktreePath: string): Promise<string | null> {
  assertBackupDb(ctx.naming, name, "restore");

  if (!(await databaseExists(ctx.connector, name))) {
    throw new CodedError(`backup database "${name}" does not exist — nothing to restore`, { code: "NO_DATABASE" });
  }

  assertKind(name, await readDbMeta(ctx.connector, name), ["backup"]);

  // Warn — never block — when the backup's applied migrations are behind the main
  // checkout: the restored base will need migrations run. Silent when unknown.
  // Mirrors the CLI's restoreBackup, so every restore surface warns identically.
  const behind = await backupBehindMain(ctx.migrations, ctx.connector, name, mainWorktreePath);

  if (behind && behind.length > 0) {
    warn(
      ctx,
      `"${name}" is ${behind.length} migration(s) behind the main checkout — run your migrations after restoring:\n${behind.join("\n")}`
    );
  }

  const replaced = await readDbMeta(ctx.connector, ctx.naming.baseDbName);
  /** The database whose promote this takes back. */
  const undone = replaced.oldBase === name ? replaced.promotedFrom : undefined;

  const restore = (): Promise<string | null> =>
    withSnapshotLock(ctx, async () => {
      const backup = await replaceBaseAndSnapshot(ctx, name, {
        baseMeta: { restoredFrom: name, restoredAt: nowIso() },
        // TEMPLATE, not dump: a backup is idle, and TEMPLATE never destroys its source.
        copy: "template",
        opLabel: "restore",
      });

      if (undone !== undefined) {
        await takeBackStart(ctx, undone, replaced);
      }

      return backup;
    });

  const kept = await (undone === undefined ? restore() : withBranchLock(ctx, undone, restore));

  await dropUnusedStarts(ctx);

  return kept;
}

/**
 * A promote makes the new base the start of the database it was of. Once base is back as it was, a merge would go by that start
 * and take what the branch has for something that base deleted. So that database gets the start back that it had, and so do its
 * checkpoints from after the promote. One that was made again since did begin with what was promoted, and so did its
 * checkpoints from after that.
 */
async function takeBackStart(
  ctx: WorktreeOpsContext,
  promoted: string,
  { leftBehind, promotedAt = "", start, startPoint }: MetaOf<"base">
): Promise<void> {
  try {
    const checkpoints = await listCheckpoints(ctx.connector, ctx.naming, promoted);
    const metas = await readDbMetas(ctx.connector, [promoted, ...checkpoints.map(({ dbName }) => dbName)]);
    const madeAt = metas.get(promoted)?.clonedAt ?? "";

    const isMadeAgain = (name: string, { clonedAt = "" }: DbMeta): boolean =>
      madeAt > promotedAt && (name === promoted || clonedAt > madeAt);

    for (const [name, meta] of metas) {
      if (
        !isMadeAgain(name, meta) &&
        meta.start !== undefined &&
        ((await findStart(ctx, name, meta)).meta.snapshotAt ?? "") >= promotedAt
      ) {
        const kind = name === promoted ? "branch" : "checkpoint";

        await setDbComment(ctx.connector, name, kind, { ...meta, lastPromotedAt: undefined, leftBehind, start, startPoint });
      }
    }
  } catch (error) {
    warn(ctx, `${promoted} still goes by the promote, so a merge of it can miss rows: ${messageOf(error)}`);
  }
}

/**
 * Shared tail of {@link promoteWorktreeDb} and {@link restoreBackupDb}: replace base and the
 * snapshot with copies of `source`, keeping the current base as a NEW timestamped backup — so
 * either op is reversible (undo = restore that backup, whose name it returns; null when there was
 * no base). Everything slow is done beside them first, while base stays in use: one that fails or
 * is cut short there has touched nothing.
 */
async function replaceBaseAndSnapshot(
  ctx: WorktreeOpsContext,
  source: string,
  opts: {
    baseMeta: MetaOf<"base">;
    /** How `source` is copied; the caller documents why at the call site. */
    copy: "dump" | "template";
    /** Names the operation in the failure message. */
    opLabel: "promote" | "restore";
    /** Re-validates what is about to replace base, in its finished copy `copy`. */
    recheck?: (copy: string) => Promise<void>;
  }
): Promise<string | null> {
  const { baseDbName, snapshotDbName } = ctx.naming;
  const next = stagingTargets(ctx.naming);

  await assertSnapshotReplaceable(ctx);
  await assertBaseCanBeBackup(ctx, opts.opLabel);

  const onLost = (message: string): void => warn(ctx, `${message}, and the backup still has them`);
  let backup: string | null = null;

  try {
    await step(ctx, "copy-source", `copy ${source} (${opts.copy === "dump" ? "pg_dump | pg_restore" : "TEMPLATE"})`, () =>
      opts.copy === "dump" ? cloneViaDump(ctx, source, next.snapshot) : cloneViaTemplate(ctx, source, next.snapshot)
    );

    const hasBase = await databaseExists(ctx.connector, baseDbName);

    if (opts.opLabel === "promote" && hasBase) {
      const startDb = await findStart(ctx, source, await readDbMeta(ctx.connector, source)).then(
        (start) => start.dbName,
        () => null // Not on record: made by the app, or by an earlier version.
      );

      await keepGrants(ctx.connector, { fromDb: baseDbName, startDb, toDb: next.snapshot }, onLost);
    }

    // Copying base itself, once it is replaced, would keep its clients out all that time.
    await step(ctx, "copy-base", `copy it once more for ${snapshotDbName} (TEMPLATE)`, () =>
      cloneViaTemplate(ctx, next.snapshot, next.base)
    );

    // The snapshot's copy, not base's: the swap would wait for the connection this opens to be gone.
    await opts.recheck?.(next.snapshot);

    if (hasBase) {
      await ctx.keepCounters?.(baseDbName, next.base);
    }

    // Both move along with the database, and nothing writes to it before it is base.
    const syncPoint = await readSyncPoint(ctx, next.base);

    await stampSnapshot(ctx, next.snapshot, { baseWrites: await readDbWriteCount(ctx.connector, next.base), syncPoint });

    if (syncPoint !== undefined) {
      // Reading it connected to the copy: wait until that is gone here, not in the swap.
      await ctx.connector.withClient("postgres", (client) => hasClients(client, next.base));
    }

    // Base keeps the settings it has, also when `source` is from before branches had them, and gets those of `source`.
    await copySettings(ctx, baseDbName, next.base);
    await copySettings(ctx, source, next.base);
    await keepDatabaseGrants(ctx.connector, baseDbName, next.base, onLost);

    if (hasBase) {
      backup = await freeBackupDbName(ctx);
    } else {
      log(ctx, `${baseDbName} does not exist — creating it from ${source} (no preservation backup needed).`);
    }

    const keep = backup === null ? "" : `, keep the old one as ${backup}`;

    await step(ctx, "replace-base", `replace ${baseDbName} with ${source}${keep} (rename)`, async () => {
      await swapInBase(ctx, next.base, backup, opts);

      if (backup === null) {
        return;
      }

      // Once more: until the swap, a branch could ask the old base for a number.
      await ctx.keepCounters?.(backup, baseDbName).catch((error) => {
        warn(ctx, `${baseDbName} can give out ids again that a branch took in the last moment: ${messageOf(error)}`);
      });

      await dropReplicationSlots(ctx, backup);
    });
  } catch (error) {
    // Best-effort: the next refresh or promote drops them too.
    for (const name of [next.snapshot, next.base]) {
      await dropDatabase(ctx.connector, name).catch(() => {});
    }

    throw error;
  }

  try {
    await step(ctx, "refresh-snapshot", `refresh ${snapshotDbName} (rename)`, () => installSnapshot(ctx, next.snapshot));
  } catch (error) {
    const kept = backup === null ? "" : ` The old ${baseDbName} is kept as "${backup}".`;

    ctx.onEvent({
      type: "error",
      data: `${baseDbName} was replaced, but ${snapshotDbName} was not: refresh it before you make new branches.${kept}`,
    });

    throw error;
  }

  log(ctx, `done. ${baseDbName} and ${snapshotDbName} now reflect ${source}.`);

  if (backup) {
    log(ctx, `previous base preserved as "${backup}" — drop it once you're happy.`);
  }

  return backup;
}

/** What to promote, and what its migrations are judged against. Origin state is resolved by callers (core has no git access). */
export interface PromoteRequest extends Omit<MigrationReference, "mainOnDisk"> {
  /** Origin's default branch (e.g. "origin/main"), for refusal copy. */
  defaultBranch?: string | null;
  mainWorktreePath: string;
  /** The worktree database to promote. */
  source: string;
  /** The worktree it belongs to. */
  worktreePath: string;
}

/**
 * Refuse when Drizzle ran something on only one of the base and `database`, in a project where no migrations were found. Nothing else
 * notices then, and a migration that was run on one of the two gets lost or runs twice. `dirs`: the checkouts of both.
 */
export async function assertSameDrizzleLog(
  { connector, migrations, naming: { baseDbName } }: WorktreeOpsContext,
  database: string,
  dirs: string[]
): Promise<void> {
  if (migrations.guardsPromote || !(await databaseExists(connector, baseDbName))) {
    return;
  }

  const lines = await compareDrizzleLogs(connector, baseDbName, database, dirs);

  if (lines.length > 0) {
    throw new RefusalError(
      [
        "Drizzle ran migrations on only one of the two databases, and Branchkit can't check them, as it doesn't know their folder",
        ...lines,
        "If that folder is not on the main branch yet, merge the code first. If it is, set it as the project's migrations path, or run them on the other database too",
      ].join("\n"),
      { code: "MIGRATIONS_DIFFER" }
    );
  }
}

/**
 * Refuse promote unless the source DB's applied migrations are consistent with the
 * main checkout, or with `mainBranch` in its place (no ahead/behind/pending) and, when origin state is known, with
 * origin's default branch (no behind-origin). For adapters that do not guard promote
 * (the "none" adapter) only {@link assertSameDrizzleLog} holds: {@link promoteWorktreeDb} warns about those.
 * Exported for callers that want the refusal before they ask for a confirmation.
 * `copy` is the copy of the source to judge in its place, once there is one.
 */
export async function assertPromoteSafe(ctx: WorktreeOpsContext, request: PromoteRequest, copy: string = request.source): Promise<void> {
  const { defaultBranch, mainBranch, mainWorktreePath, source, worktreePath } = request;

  if (!ctx.migrations.guardsPromote) {
    return assertSameDrizzleLog(ctx, copy, [worktreePath, mainWorktreePath]);
  }

  // An unreadable migrations source lists as [] — indistinguishable from "no
  // migrations" — so without this check a misconfigured path would assess in_sync.
  if (!(await ctx.migrations.hasMigrationsSource(mainWorktreePath))) {
    throw new RefusalError(
      `refusing to promote: no readable migrations at "${ctx.migrations.migrationsRelativePath ?? "?"}" in the main checkout (${mainWorktreePath}) — check the project's migrations path`,
      { code: "MIGRATIONS_UNREADABLE" }
    );
  }

  const assessment = await readMigrationStatus(ctx, copy, worktreePath, request);

  if (assessment.state === "unknown") {
    throw new RefusalError(
      `refusing to promote: could not read applied migrations from "${source}" — apply migrations in this worktree first`,
      { code: "MIGRATIONS_UNREADABLE" }
    );
  }

  const originName = defaultBranch ?? "origin";
  const main = mainBranch ? `the branch ${mainBranch.name}` : `main checkout (${mainWorktreePath})`;

  const blocker = firstPromoteBlocker(assessment);

  if (blocker === null) {
    return;
  }

  const count = blocker.migrations.length;
  const list = blocker.migrations.join("\n");

  if (blocker.reason === "pending" || blocker.reason === "behind") {
    const ran = await ctx.migrations.listAppliedMigrations(ctx.connector, copy, [mainWorktreePath, worktreePath]);
    const again = blocker.migrations.filter((name) => ran?.includes(name));

    if (again.length > 0) {
      throw new RefusalError(
        `refusing to promote: an older version of the migration tool ran ${again.length} migration(s) in "${source}" after a newer one was used there, which would run them again. Run them on "${ctx.naming.baseDbName}" with the newer version and merge the rows instead:\n${again.join("\n")}`,
        { code: "MIGRATIONS_PENDING" }
      );
    }
  }

  switch (blocker.reason) {
    case "ahead":
      if (assessment.aheadMergedUpstream.length === count) {
        throw new RefusalError(
          `refusing to promote: ${count} migration(s) applied in "${source}" are already on ${originName} but missing from ${mainBranch ? main : `the ${main}`}. Pull main first:\n${list}`,
          { code: "MAIN_BEHIND_ORIGIN" }
        );
      }

      throw new RefusalError(
        `refusing to promote: ${count} migration(s) applied in "${source}" but not on ${main}. Merge first:\n${list}`,
        { code: "MIGRATIONS_AHEAD" }
      );
    case "behind":
      throw new RefusalError(
        `refusing to promote: ${count} migration(s) on ${main} but missing from "${source}" — promoting would regress the schema. Merge/rebase from main first:\n${list}`,
        { code: "MIGRATIONS_BEHIND" }
      );
    case "behind_origin":
      throw new RefusalError(
        `refusing to promote: ${main} is behind ${originName} — ${count} migration(s) committed on origin but missing locally. Pull main first:\n${list}`,
        { code: "MAIN_BEHIND_ORIGIN" }
      );
    default: // "pending"
      throw new RefusalError(
        `refusing to promote: ${count} pending migration(s) on disk but not applied in "${source}". Apply migrations first:\n${list}`,
        { code: "MIGRATIONS_PENDING" }
      );
  }
}

/**
 * Bring the snapshot up to date with base: only the changed rows when that is possible, else a
 * full copy, saying why. The old data is kept for the branches that began with it. When all of
 * that fails the clone gets the snapshot as it is, with a warning: it is as complete as it was,
 * only older.
 */
async function updateSnapshot(ctx: WorktreeOpsContext, sync: SnapshotSync, meta: DbMeta): Promise<void> {
  const { baseDbName, snapshotDbName } = ctx.naming;
  const { syncPoint } = meta;

  const why =
    syncPoint === undefined
      ? "the snapshot has no record of where base stood"
      : await step(ctx, "sync-snapshot", `update ${snapshotDbName} from ${baseDbName} (changed rows)`, async () => {
          try {
            // Before the sync, for the reason in refreshSnapshotLocked.
            const baseWrites = await readDbWriteCount(ctx.connector, baseDbName);
            const kept = await startNameInUse(ctx, meta);
            // With branches that began with it, base having changed at all is worth finding out first.
            let next = kept === null ? null : await sync.check(baseDbName, snapshotDbName, syncPoint);
            let startId: DbMeta["startId"] = newStartId();

            if (next === null) {
              if (kept !== null) {
                await keepStart(ctx, meta, kept, startId);
              }

              next = await sync.update(baseDbName, snapshotDbName, syncPoint);
            } else {
              ({ startId } = meta);
            }

            // Only now: until this is written the older point stands, which only means more rows to compare.
            await setDbComment(ctx.connector, snapshotDbName, "snapshot", {
              ...meta,
              baseWrites: baseWrites ?? undefined,
              snapshotAt: nowIso(),
              startId,
              syncPoint: next,
            });

            return null;
          } catch (error) {
            return messageOf(error).split("\n")[0];
          }
        });

  if (why === null) {
    return;
  }

  try {
    await refreshSnapshotLocked(ctx, why);
  } catch (error) {
    warn(
      ctx,
      `could not update ${snapshotDbName}, so it is used as it is, with ${baseDbName}'s data from ${meta.snapshotAt ?? "an unknown time"}: ${messageOf(error)}`
    );
  }
}

/**
 * Ensure the snapshot DB matches base before cloning from it. With a
 * {@link WorktreeOpsContext.snapshotSync} that means base's schema and data as they are now;
 * without one only the migrations are compared, as follows. Snapshot must match
 * base in BOTH directions: `behind` (base has migrations snapshot lacks) and
 * `ahead` (snapshot carries migrations base no longer has). Either way the fix is
 * a fresh refresh. A snapshot recorded as a copy of another base is rebuilt too; for
 * adapters that don't track migrations that is the only check.
 */
async function syncSnapshotBeforeClone(ctx: WorktreeOpsContext): Promise<void> {
  const { baseDbName, snapshotDbName } = ctx.naming;
  const existing = await databasesExist(ctx.connector, [snapshotDbName, baseDbName]);

  if (!existing.has(snapshotDbName)) {
    log(ctx, `snapshot "${snapshotDbName}" missing — building it first`);
    await refreshSnapshotLocked(ctx);

    return;
  }

  const meta = await readDbMeta(ctx.connector, snapshotDbName);

  assertOwnSnapshot(ctx.naming, meta);

  if (!existing.has(baseDbName)) {
    return;
  }

  // `shop` and `shop_development` derive the same snapshot name: one taken of the other holds the wrong data.
  const { clonedFrom } = meta;

  if (clonedFrom !== undefined && clonedFrom !== baseDbName) {
    log(ctx, `snapshot "${snapshotDbName}" is a copy of ${clonedFrom}, not ${baseDbName} — rebuilding it first`);
    await refreshSnapshotLocked(ctx);

    return;
  }

  if (ctx.snapshotSync) {
    await updateSnapshot(ctx, ctx.snapshotSync, meta);

    return;
  }

  if (!ctx.migrations.guardsPromote) {
    return;
  }

  try {
    // No journalDirs: this is a hash-vs-hash comparison via missingFrom, which is
    // internally consistent regardless of namespace, and WorktreeOpsContext deliberately
    // carries no repo path to resolve a journal from. When a project gave Drizzle's table another
    // name, nothing is found in either, and this sees no difference.
    const [baseApplied, snapshotApplied] = await Promise.all([
      ctx.migrations.listAppliedMigrations(ctx.connector, baseDbName),
      ctx.migrations.listAppliedMigrations(ctx.connector, snapshotDbName),
    ]);

    if (baseApplied === null || snapshotApplied === null) {
      warn(ctx, "could not compare base/snapshot migrations — using snapshot as-is (refresh if needed)");

      return;
    }

    const behind = missingFrom(snapshotApplied, baseApplied);
    const ahead = missingFrom(baseApplied, snapshotApplied);

    if (behind.length > 0 || ahead.length > 0) {
      log(
        ctx,
        `snapshot drifted from base (${behind.length} behind, ${ahead.length} ahead) — refreshing before clone:\n${[...behind, ...ahead].join("\n")}`
      );

      await refreshSnapshotLocked(ctx);
    }
  } catch {
    warn(ctx, "could not compare base/snapshot migrations — using snapshot as-is (refresh if needed)");
  }
}

/**
 * Refuse to clone a worktree DB under a name no live branch can claim. A branch with
 * no `[a-z0-9]` characters slugifies to "", deriving the bare dev prefix — which
 * {@link findOrphanDbNames} never treats as claimed, so the fresh clone would be
 * swept as an orphan. Backup-shaped names are refused too (see below).
 */
function assertClaimableWorktreeName(naming: NamingConfig, dbName: string): void {
  if (dbName === naming.devDbPrefix) {
    throw new RefusalError(
      `refusing to create "${dbName}": the branch name has no letters or digits to derive a database name from — rename the branch`,
      { code: "BAD_NAME" }
    );
  }

  // When base ends in `_dev`, the backup prefix (`<base>_bak_`) lies inside the dev
  // prefix, so a branch like `bak/20260101000000` derives a backup-shaped name that
  // backup drop/restore would then accept as a real backup.
  if (isBackupDbName(dbName, naming)) {
    throw new RefusalError(`refusing to create "${dbName}": the name is reserved for promote backups — rename the branch`, {
      code: "BAD_NAME",
    });
  }
}

/** The worktree link fields of `meta`, or undefined when it carries none. */
function existingLink({ worktreePath, worktreeToken, ...meta }: DbMeta): WorktreeLink | undefined {
  if (worktreeToken === undefined || worktreePath === undefined) {
    return undefined;
  }

  const { worktreeBranch, worktreeBranchId, worktreeClones, worktreeRepo } = meta;

  return { worktreeBranch, worktreeBranchId, worktreeClones, worktreePath, worktreeRepo, worktreeToken };
}

/** Drop any existing DB of this name and re-create it from the snapshot (fast TEMPLATE copy). Callers hold the snapshot lock. */
async function cloneFromSnapshot(ctx: WorktreeOpsContext, dbName: string, link?: WorktreeLink): Promise<void> {
  assertNamingSafe(ctx.naming);
  assertSafeIdentifier("database name", dbName);
  assertNotReservedDb(ctx.naming, dbName);
  assertClaimableWorktreeName(ctx.naming, dbName);
  const meta = await assertExpendable(ctx.connector, dbName, BRANCH_KINDS);
  const { snapshotDbName } = ctx.naming;
  // A re-clone (reset) replaces the database and its comment: keep its worktree link
  // unless the caller supplies a fresh one, so the worktree still finds it by token.
  const newLink = link === undefined ? existingLink(meta) : recordedLink(meta, link);

  await syncSnapshotBeforeClone(ctx);

  const clone = () =>
    step(ctx, "clone-db", `create ${dbName} from ${snapshotDbName} (TEMPLATE)`, async () => {
      await installCopy(ctx, snapshotDbName, dbName, {
        kind: "branch",
        // What the branch is for stays the same.
        meta: { about: meta.about, clonedFrom: snapshotDbName, clonedAt: nowIso(), ...newLink },
        // Base's as they are now: the snapshot only follows its schema and rows.
        settingsOf: ctx.naming.baseDbName,
        finish: async (staging) => {
          await ctx.shareCounters?.(staging);

          // After it, as that writes to the copy. Nobody else knows the copy yet, so it still has the snapshot's rows.
          return startAtSnapshot(ctx, await readStartPoint(ctx));
        },
      });
    });

  await clone().catch(async (error: unknown) => {
    // The code Postgres gives when the server's collation library changed since the snapshot was made: it never copies that one again.
    if ((error as { code?: unknown } | null)?.code !== "XX000") {
      throw error;
    }

    await refreshSnapshotLocked(ctx, messageOf(error));
    await clone();
  });

  log(ctx, `${dbName} ready — point your tools at it via its connection string.`);
}

/** Where the server stands now, for the database that is cloned next. Undefined without a snapshotSync, or when it can't be read. */
async function readStartPoint(ctx: WorktreeOpsContext): Promise<string | undefined> {
  return ctx.snapshotSync?.readStartPoint().catch(() => undefined);
}

/** What to record on a database that began, at `startPoint`, with the data the snapshot has now. */
async function startAtSnapshot(ctx: WorktreeOpsContext, startPoint: string | undefined): Promise<Pick<DbMeta, "start" | "startPoint">> {
  return ctx.snapshotSync ? { start: (await readDbMeta(ctx.connector, ctx.naming.snapshotDbName)).startId, startPoint } : {};
}

/** Destructive: always drops and re-clones from snapshot. `link` ties the new database to its worktree. */
export async function createWorktreeDb(ctx: WorktreeOpsContext, dbName: string, link?: WorktreeLink): Promise<void> {
  await withBranchLock(ctx, dbName, () => withSnapshotLock(ctx, () => cloneFromSnapshot(ctx, dbName, link)));
  await dropUnusedStarts(ctx);
}

/**
 * Idempotent provisioning: clone from snapshot only when the DB does not already
 * exist. When it does, the branch's local data is preserved untouched.
 */
export async function ensureWorktreeDb(ctx: WorktreeOpsContext, dbName: string, link?: WorktreeLink): Promise<void> {
  assertSafeIdentifier("database name", dbName);
  assertNotReservedDb(ctx.naming, dbName);

  const keepExisting = async (): Promise<boolean> => {
    if (!(await databaseExists(ctx.connector, dbName))) {
      return false;
    }

    log(ctx, `${dbName} already exists — skipping clone to preserve branch-local data`);

    if (link) {
      await linkWorktreeDb(ctx, dbName, link);
    }

    return true;
  };

  if (await keepExisting()) {
    return;
  }

  await withSnapshotLock(ctx, async () => {
    // Asked again: another process may have created it while this one waited, and a clone would drop it.
    if (link) {
      assertNotTaken(dbName, await readDbMeta(ctx.connector, dbName), link);
    }

    if (!(await keepExisting())) {
      await cloneFromSnapshot(ctx, dbName, link);
    }
  });
}

/**
 * Write (or refresh) the link from an existing worktree database to its worktree,
 * keeping the rest of its provenance. Clears `worktreeRemovedAt` and `leftOverSince`: a live worktree holds
 * it again. No-op when the link is already current.
 */
export async function linkWorktreeDb(ctx: WorktreeOpsContext, dbName: string, link: WorktreeLink): Promise<void> {
  assertSafeIdentifier("database name", dbName);
  assertNotReservedDb(ctx.naming, dbName);
  const meta = await readDbMeta(ctx.connector, dbName);

  assertKind(dbName, meta, BRANCH_KINDS);

  if (hasWorktreeLink(meta, link) && meta.worktreeRemovedAt === undefined && meta.leftOverSince === undefined) {
    return;
  }

  const { leftOverSince: _since, worktreeBranch: _branch, worktreeRemovedAt: _removed, ...rest } = meta;

  await setDbComment(ctx.connector, dbName, "branch", { ...rest, ...recordedLink(meta, link) });
}

/** Record that a merge into base left `rows` rows of a worktree database behind, for whoever drops it. Runs inside the lock on the branch. */
export async function noteLeftBehind(ctx: WorktreeOpsContext, dbName: string, rows: number): Promise<void> {
  const meta = await readDbMeta(ctx.connector, dbName);
  const leftBehind = rows === 0 ? undefined : String(rows);

  if (meta.leftBehind !== leftBehind) {
    await setDbComment(ctx.connector, dbName, "branch", { ...meta, leftBehind });
  }
}

/**
 * Record since when a worktree database is left over, or with null that it is not. Only while it still says what it did when
 * that was judged, `meta`: a worktree that took it since then keeps its link. Resolves to whether it did.
 */
export async function noteLeftOver(ctx: WorktreeOpsContext, { meta, name }: DbWithMeta, since: string | null): Promise<boolean> {
  assertSafeIdentifier("database name", name);
  assertNotReservedDb(ctx.naming, name);

  if (JSON.stringify(await readDbMeta(ctx.connector, name)) !== JSON.stringify(meta)) {
    return false;
  }

  await setDbComment(ctx.connector, name, "branch", { ...meta, leftOverSince: since ?? undefined });

  return true;
}

/**
 * Drop a worktree database and its shadow, disconnecting their clients; with `force: false` Postgres refuses while there are any.
 * With `keepLeftBehind` it refuses one with rows that a merge left only there, for when nobody was asked about them.
 * Resolves to whether the database was still there: another Branchkit can have dropped it just now.
 */
export async function dropWorktreeDb(
  ctx: WorktreeOpsContext,
  dbName: string,
  opts: { force?: boolean; keepLeftBehind?: boolean } = {}
): Promise<boolean> {
  assertSafeIdentifier("database name", dbName);
  assertNotReservedDb(ctx.naming, dbName);
  await assertExpendable(ctx.connector, dbName, BRANCH_KINDS);

  const wasThere = await withBranchLock(ctx, dbName, async () => {
    // Asked again: it can have been pinned while this one waited.
    await assertNotProtectedDb(ctx.connector, dbName);

    // A merge holds this lock, and only notes at its end what it left behind.
    if (opts.keepLeftBehind && (await readDbMeta(ctx.connector, dbName)).leftBehind !== undefined) {
      throw new RefusalError(`keeping "${dbName}" — it has rows that its last merge left only there`, { code: "IN_USE" });
    }

    // The shadow (if the project ever opted in) is useless without its parent — drop
    // it too, but ONLY a database whose provenance says it is this parent's shadow:
    // a branch literally named "<x>_shadow" legitimately owns the same name, and a
    // pinned shadow must survive like any other pinned database.
    for (const [shadowName, shadowMeta] of await readDbMetas(ctx.connector, shadowDbNamesOf(dbName))) {
      if (shadowMeta.shadowOf !== dbName) {
        continue;
      }

      // First, so that a shadow somebody is connected to keeps its parent when the drop is not forced.
      if (shadowMeta.protectedAt) {
        log(ctx, `keeping ${shadowName} — protected`);
      } else {
        await dropDatabase(ctx.connector, shadowName, opts.force);
      }
    }

    const exists = await databaseExists(ctx.connector, dbName);

    await dropDatabase(ctx.connector, dbName, opts.force);

    return exists;
  });

  log(ctx, `dropped ${dbName} (if it existed)`);
  await dropUnusedStarts(ctx);

  return wasThere;
}

/**
 * The name of `dbName`'s shadow, and whether it is there. Refuses a database that is no shadow, such as that of a branch
 * `x-shadow`: Prisma would empty it. One that an older version made can have another name ({@link shadowDbNamesOf}).
 */
export async function findShadowDb(ctx: WorktreeOpsContext, dbName: string): Promise<{ exists: boolean; shadowName: string }> {
  assertSafeIdentifier("database name", dbName);
  const made = await readDbMetas(ctx.connector, shadowDbNamesOf(dbName));
  const shadowName = [...made].find(([, meta]) => meta.shadowOf === dbName)?.[0] ?? shadowDbNameFor(dbName);

  assertNotReservedDb(ctx.naming, shadowName);
  const meta = made.get(shadowName);

  if (meta !== undefined && meta.shadowOf === undefined) {
    throw new RefusalError(
      `refusing to use "${shadowName}" as the shadow database of "${dbName}": it is not one, and Prisma would empty it — rename this branch, or turn shadow databases off`,
      { code: "NAME_TAKEN" }
    );
  }

  return { exists: meta !== undefined, shadowName };
}

/**
 * Idempotent companion to ensureWorktreeDb for projects that opt into a per-branch
 * Prisma shadow database: create `<dbName>_shadow` EMPTY (Prisma resets it on every
 * `migrate dev`, so cloning data would be waste) with provenance pointing at its
 * parent. Returns the shadow's name.
 */
export async function ensureShadowDb(ctx: WorktreeOpsContext, dbName: string): Promise<string> {
  const { exists, shadowName } = await findShadowDb(ctx, dbName);

  if (exists) {
    return shadowName;
  }

  log(ctx, `creating shadow database ${shadowName} (empty)...`);
  await createEmptyDatabase(ctx.connector, shadowName);
  await setDbComment(ctx.connector, shadowName, "shadow", { shadowOf: dbName, clonedAt: nowIso() });

  return shadowName;
}

/**
 * Record that a worktree was removed while its database was kept (the default
 * removal policy): merge `worktreeRemovedAt` into the provenance comment so the
 * UI can offer a confident drop. No-op when the DB does not exist.
 */
export async function markWorktreeRemoved(ctx: WorktreeOpsContext, dbName: string): Promise<void> {
  assertSafeIdentifier("database name", dbName);
  assertNotReservedDb(ctx.naming, dbName);

  if (!(await databaseExists(ctx.connector, dbName))) {
    log(ctx, `${dbName} does not exist — nothing to mark`);

    return;
  }

  const meta = await readDbMeta(ctx.connector, dbName);

  await setDbComment(ctx.connector, dbName, "branch", { ...meta, worktreeRemovedAt: nowIso() });
  log(ctx, `marked ${dbName}: worktree removed, database kept for sweeping`);
}

/**
 * Drop a batch of orphaned worktree databases (names the caller got from
 * `leftOverDbs` in `packages/node`), skipping pinned ones, and another project's, instead of failing the whole sweep.
 * A non-dev-prefixed name is a caller bug and aborts.
 */
export async function sweepOrphanDbs(ctx: WorktreeOpsContext, dbNames: string[]): Promise<{ dropped: string[]; skipped: string[] }> {
  // All guards run before any drop, so a bad name aborts with nothing touched.
  for (const dbName of dbNames) {
    assertSafeIdentifier("database name", dbName);
    assertNotReservedDb(ctx.naming, dbName);

    if (!isWorktreeCloneDbName(dbName, ctx.naming)) {
      throw new RefusalError(`refusing to sweep "${dbName}": not a worktree clone (expected prefix "${ctx.naming.devDbPrefix}")`, {
        code: "NOT_A_BRANCH_DATABASE",
      });
    }
  }

  // One batched read of what is recorded + one session for all drops, instead of two fresh
  // connections per orphan. Each DROP still autocommits as its own statement.
  const metas = await readDbMetas(ctx.connector, dbNames);
  const dropped: string[] = [];
  const skipped: string[] = [];

  await ctx.connector.withClient("postgres", async (client) => {
    for (const dbName of dbNames) {
      const { kind = "branch", protectedAt } = metas.get(dbName) ?? {};

      if (protectedAt || !BRANCH_KINDS.includes(kind)) {
        log(ctx, `skipping ${dbName} — ${protectedAt ? "protected" : `recorded as a ${kind}, of another project`}`);
        skipped.push(dbName);
        continue;
      }

      await client.query(dropDatabaseSql(dbName));
      log(ctx, `dropped ${dbName}`);
      dropped.push(dbName);
    }
  });

  log(ctx, `swept ${dropped.length} orphaned database(s), skipped ${skipped.length}`);
  await dropUnusedStarts(ctx);

  return { dropped, skipped };
}

/**
 * Promote a worktree DB's contents into base (and then the snapshot), so future
 * worktrees and the main checkout start from this branch's data. The current base
 * is backed up first so the operation is reversible. Guarded by the migration
 * adapter — refuses when the source is ahead/behind/pending relative to main, or
 * (when the caller supplies origin state) when the main checkout is behind origin.
 * Returns the name of that backup; null when there was no base to back up.
 */
export async function promoteWorktreeDb(ctx: WorktreeOpsContext, request: PromoteRequest): Promise<string | null> {
  const { source } = request;

  assertNamingSafe(ctx.naming);
  assertSafeIdentifier("source database", source);
  const { baseDbName, snapshotDbName } = ctx.naming;

  if (!(await databaseExists(ctx.connector, source))) {
    throw new CodedError(`source database "${source}" does not exist — nothing to promote`, { code: "NO_DATABASE" });
  }

  if (source === baseDbName || source === snapshotDbName) {
    throw new RefusalError(`refusing to promote "${source}" onto itself`, { code: "NOT_A_BRANCH_DATABASE" });
  }

  if (!ctx.migrations.guardsPromote) {
    warn(ctx, "no migration adapter — cannot verify schema safety; promoting without a guard");
  }

  await assertPromoteSafe(ctx, request);

  // Dump/restore, NOT template: the source worktree's dev server may stay connected
  // (pg_dump needs no exclusivity), and the source must survive the promote.
  const promote = async (): Promise<string | null> => {
    // The new snapshot is the dump, so what the source writes from here on is what it has beyond it.
    const startPoint = await readStartPoint(ctx);
    const { leftBehind, start, startPoint: oldStartPoint } = await readDbMeta(ctx.connector, source);

    const backup = await replaceBaseAndSnapshot(ctx, source, {
      baseMeta: { leftBehind, promotedAt: nowIso(), promotedFrom: source, start, startPoint: oldStartPoint },
      copy: "dump",
      opLabel: "promote",
      // The copy can take minutes, in which the source and the main checkout can both get
      // migrations: the copy is what must match, not the source as it is by now.
      recheck: (copy) => assertPromoteSafe(ctx, request, copy),
    });

    // Durable "already promoted" mark on the SOURCE itself — merged so clonedFrom/
    // clonedAt/protectedAt survive. Base's promotedFrom is overwritten by the next
    // promote/restore; this stamp is what "was this branch ever promoted?" reads.
    // Best-effort: base + snapshot are already replaced by this point, so a failure
    // to write this advisory comment must NOT surface the promote as failed.
    try {
      const sourceMeta = await readDbMeta(ctx.connector, source);
      const promoted = await startAtSnapshot(ctx, startPoint);

      // Base has all of its rows now.
      await setDbComment(ctx.connector, source, "branch", {
        ...sourceMeta,
        lastPromotedAt: nowIso(),
        leftBehind: undefined,
        ...promoted,
      });
    } catch (error) {
      warn(ctx, `promote succeeded but could not stamp lastPromotedAt on "${source}": ${messageOf(error)}`);
    }

    return backup;
  };

  const backup = await withBranchLock(ctx, source, () => withSnapshotLock(ctx, promote));

  await dropUnusedStarts(ctx);

  return backup;
}

/**
 * Drop EVERY managed database for a project — clones, shadows, the snapshot, promote
 * backups, and starting copies — leaving only base behind. Runs when the user deletes a project
 * and opts into cleanup, so unlike every other destructive op it deliberately does
 * NOT call assertNotReservedDb (the snapshot is a target by design) and does NOT
 * call assertNotProtectedDb (pins are overridden; the caller's UI surfaced them
 * before confirming). Base can never be dropped: the catalog query excludes it and
 * an explicit per-name check refuses it structurally. Fail-fast — the first drop
 * error aborts, and the streamed logs show what was already dropped.
 */
export async function purgeProjectDbs(ctx: WorktreeOpsContext): Promise<string[]> {
  assertNamingSafe(ctx.naming);
  const managed = await listManagedDbs(ctx.connector, ctx.naming);

  // Every guard runs before any drop, so a bad catalog name aborts untouched.
  for (const { name } of managed) {
    if (name === ctx.naming.baseDbName) {
      throw new RefusalError(`refusing to drop "${name}": it is the base database`, { code: "NOT_A_BRANCH_DATABASE" });
    }

    assertSafeIdentifier("database name", name);
  }

  const dropped: string[] = [];

  // One session for all drops (each DROP still autocommits as its own statement);
  // fail-fast preserved — the first error aborts with prior drops already logged.
  await ctx.connector.withClient("postgres", async (client) => {
    for (const { name } of managed) {
      await client.query(dropDatabaseSql(name));
      log(ctx, `dropped ${name}`);
      dropped.push(name);
    }
  });

  log(ctx, `purged ${dropped.length} managed database(s); base "${ctx.naming.baseDbName}" untouched`);

  return dropped;
}

/** Checkpoints before the branch they are of, and what branches began with after those: what is left after a failure still works. */
const DROP_ORDER: readonly ProjectDbKind[] = ["checkpoint", "branch", "backup", "copy"];

/**
 * Drop those of `names` that are this project's ({@link listProjectDbs}), the snapshot and backups too: for an uninstall, after its
 * user agreed to that list. Refuses before any drop when one is pinned. One that can't be dropped does not stop the rest, except
 * for what it began with: that stays too, as a merge needs it.
 */
export async function dropProjectDbs(
  ctx: WorktreeOpsContext,
  repo: string | null,
  names: string[]
): Promise<{ dropped: string[]; failed: Array<{ error: unknown; name: string }> }> {
  assertNamingSafe(ctx.naming);
  const agreed = (await listProjectDbs(ctx.connector, ctx.naming, repo)).own.filter(({ name }) => names.includes(name));

  for (const { meta, name } of agreed) {
    assertSafeIdentifier("database name", name);
    assertNotPinned(name, meta);
  }

  const dropped: string[] = [];
  const failed: Array<{ error: unknown; name: string }> = [];

  for (const { kind, meta, name } of agreed.toSorted((a, b) => DROP_ORDER.indexOf(a.kind) - DROP_ORDER.indexOf(b.kind))) {
    const drop = async (): Promise<void> => {
      // Asked again: it can have been pinned while this one waited.
      await assertNotProtectedDb(ctx.connector, name);
      const usedBy = meta.startId === undefined ? [] : (await startUse(ctx.connector, meta.startId)).usedBy;

      if (usedBy.length > 0) {
        throw new RefusalError(`${usedBy.join(", ")} began with it, and a merge needs that`, { code: "IN_USE" });
      }

      await dropDatabase(ctx.connector, name);
    };

    try {
      await (kind === "branch" ? withBranchLock(ctx, name, drop) : withSnapshotLock(ctx, drop));
      log(ctx, `dropped ${name}`);
      dropped.push(name);
    } catch (error) {
      failed.push({ error, name });
    }
  }

  return { dropped, failed };
}

/** Take away what Branchkit recorded on the base about promotes and merges. A comment of the user's stays. */
export async function forgetBase({ connector, naming: { baseDbName } }: Pick<WorktreeOpsContext, "connector" | "naming">): Promise<void> {
  assertSafeIdentifier("base database", baseDbName);

  if (kindOf(await readDbMeta(connector, baseDbName)) === "base") {
    await connector.withClient("postgres", (client) => client.query(`COMMENT ON DATABASE "${baseDbName}" IS NULL;`));
  }
}

// ---------------------------------------------------------------------------
// Checkpoints (in-place save points) and forks (a branch cloned from a branch)
// ---------------------------------------------------------------------------
//
// Both copy a LIVE worktree database with CREATE DATABASE … TEMPLATE, which needs
// the source connection-free: the source's clients (a running dev server) are
// disconnected for the instant of the copy and reconnect on their next query. A
// client that reconnects inside that window makes Postgres refuse the copy
// ("source database is being accessed by other users") — nothing is changed; retry.

/** Resolve and guard the checkpoint database for `checkpoint` of the worktree DB `dbName`. */
function checkpointTarget(naming: NamingConfig, dbName: string, checkpoint: string): { checkpointDb: string; slug: string } {
  assertNamingSafe(naming);
  assertSafeIdentifier("database name", dbName);

  if (!isWorktreeCloneDbName(dbName, naming)) {
    throw new RefusalError(`refusing to checkpoint "${dbName}": not a worktree clone (expected prefix "${naming.devDbPrefix}")`, {
      code: "NOT_A_BRANCH_DATABASE",
    });
  }

  const slug = slugifyCheckpointName(checkpoint);

  if (slug.length === 0 || slug.length > MAX_CHECKPOINT_NAME_LENGTH) {
    throw new RefusalError(`checkpoint name "${checkpoint}" must contain 1-${MAX_CHECKPOINT_NAME_LENGTH} letters, digits or underscores`, {
      code: "BAD_NAME",
    });
  }

  const checkpointDb = checkpointDbName(dbName, slug);

  assertSafeIdentifier("checkpoint database", checkpointDb);

  // The checkpoint prefix must stay outside every catalog pattern, or the name would
  // be listed/swept as a worktree clone or accepted as a promote backup.
  if (collidesWithProject(naming, checkpointDb)) {
    throw new RefusalError(`refusing to use "${checkpointDb}" as a checkpoint: it collides with this project's database naming`, {
      code: "NAME_TAKEN",
    });
  }

  return { checkpointDb, slug };
}

/** The checkpoint `slug` of `dbName`, also under the name that an older version gave it; undefined when there is none. */
async function findCheckpoint(ctx: WorktreeOpsContext, dbName: string, slug: string): Promise<string | undefined> {
  const metas = await readDbMetas(ctx.connector, [checkpointDbName(dbName, slug), cutCheckpointDbName(dbName, slug)]);

  return [...metas].find(([, meta]) => meta.checkpointOf === dbName)?.[0];
}

/** The database of the checkpoint `checkpoint` of `dbName`, refusing when there is none. */
export async function existingCheckpoint(ctx: WorktreeOpsContext, dbName: string, checkpoint: string): Promise<string> {
  const { slug } = checkpointTarget(ctx.naming, dbName, checkpoint);
  const checkpointDb = await findCheckpoint(ctx, dbName, slug);

  if (checkpointDb === undefined) {
    throw new RefusalError(`"${dbName}" has no checkpoint "${slug}"`, { code: "NO_CHECKPOINT" });
  }

  return checkpointDb;
}

/**
 * Save a checkpoint: a full copy of the worktree DB as it is now, kept beside it for
 * an in-place {@link restoreCheckpoint}. Never overwrites — an existing checkpoint of
 * that name (or another database that is called the same) refuses.
 * Returns the checkpoint database's name.
 */
export async function saveCheckpoint(ctx: WorktreeOpsContext, dbName: string, checkpoint: string): Promise<string> {
  const target = checkpointTarget(ctx.naming, dbName, checkpoint);

  // Under both locks, so that the start they share can't change or go before the checkpoint refers to it.
  await withBranchLock(ctx, dbName, () => withSnapshotLock(ctx, () => saveCheckpointLocked(ctx, dbName, target)));

  return target.checkpointDb;
}

async function saveCheckpointLocked(
  ctx: WorktreeOpsContext,
  dbName: string,
  { checkpointDb, slug }: { checkpointDb: string; slug: string }
): Promise<void> {
  const existing = await databasesExist(ctx.connector, [dbName, checkpointDb]);

  if (!existing.has(dbName)) {
    throw new RefusalError(`"${dbName}" does not exist — nothing to checkpoint`, { code: "NO_DATABASE" });
  }

  if ((await findCheckpoint(ctx, dbName, slug)) !== undefined) {
    throw new RefusalError(`"${dbName}" already has a checkpoint "${slug}" — remove it first or pick another name`, {
      code: "ALREADY_EXISTS",
    });
  }

  if (existing.has(checkpointDb)) {
    throw new RefusalError(
      `refusing to save checkpoint "${slug}": "${checkpointDb}" already exists and is not a checkpoint of "${dbName}"`,
      { code: "NAME_TAKEN" }
    );
  }

  await step(ctx, "checkpoint-save", `save ${dbName} as checkpoint "${slug}" (TEMPLATE)`, async () => {
    const { mergedAt, mergedFrom, merges, start, startPoint } = await readDbMeta(ctx.connector, dbName);

    await installCopy(ctx, dbName, checkpointDb, {
      kind: "checkpoint",
      meta: { checkpointName: slug, checkpointOf: dbName, clonedAt: nowIso(), mergedAt, mergedFrom, merges, start, startPoint },
    });
  });
}

/**
 * Destructive: roll the worktree DB back to a checkpoint, in place — everything
 * written since is discarded and its clients are disconnected. The database keeps
 * its name and its provenance (clonedFrom, shadow, …), but gets the start and the merges the
 * checkpoint has, since a later merge moves the start on; refused while pinned.
 */
export async function restoreCheckpoint(ctx: WorktreeOpsContext, dbName: string, checkpoint: string): Promise<void> {
  await withBranchLock(ctx, dbName, () => withSnapshotLock(ctx, () => restoreCheckpointLocked(ctx, dbName, checkpoint)));
  await dropUnusedStarts(ctx);
}

async function restoreCheckpointLocked(ctx: WorktreeOpsContext, dbName: string, checkpoint: string): Promise<void> {
  const checkpointDb = await existingCheckpoint(ctx, dbName, checkpoint);
  // Database comments are not copied by TEMPLATE: carry it over.
  const meta = await readDbMeta(ctx.connector, dbName);

  assertNotPinned(dbName, meta);
  const { mergedAt, mergedFrom, merges, start, startPoint } = await readDbMeta(ctx.connector, checkpointDb);

  await step(ctx, "checkpoint-restore", `restore ${dbName} from ${checkpointDb} (TEMPLATE)`, async () => {
    await installCopy(ctx, checkpointDb, dbName, {
      kind: "branch",
      meta: { ...meta, mergedAt, mergedFrom, merges, restoredAt: nowIso(), restoredFrom: checkpointDb, start, startPoint },
    });
  });
}

/** Drop one checkpoint of a worktree DB, disconnecting its clients; with `force: false` Postgres refuses while it has any. */
export async function dropCheckpoint(
  ctx: WorktreeOpsContext,
  dbName: string,
  checkpoint: string,
  opts: { force?: boolean } = {}
): Promise<void> {
  const checkpointDb = await existingCheckpoint(ctx, dbName, checkpoint);

  await dropDatabase(ctx.connector, checkpointDb, opts.force);
  log(ctx, `dropped checkpoint ${checkpointDb}`);
  await dropUnusedStarts(ctx);
}

/** Drop every checkpoint of a worktree DB (they are useless without it). Returns the labels of those. */
export async function dropCheckpointsOf(ctx: WorktreeOpsContext, dbName: string): Promise<string[]> {
  const checkpoints = await listCheckpoints(ctx.connector, ctx.naming, dbName);

  for (const checkpoint of checkpoints) {
    await dropDatabase(ctx.connector, checkpoint.dbName);
    log(ctx, `dropped checkpoint ${checkpoint.dbName}`);
  }

  await dropUnusedStarts(ctx);

  return checkpoints.map((checkpoint) => checkpoint.name);
}

/**
 * Fork: create the worktree DB `dbName` as a copy of ANOTHER worktree's database
 * instead of the snapshot, so a branch can start from a sibling branch's data.
 * Never overwrites an existing database; provenance records the parent in `clonedFrom`.
 */
export async function forkWorktreeDb(ctx: WorktreeOpsContext, sourceDbName: string, dbName: string, link?: WorktreeLink): Promise<void> {
  // Under both locks for the reason in saveCheckpoint.
  await withBranchLock(ctx, sourceDbName, () => withSnapshotLock(ctx, () => forkWorktreeDbLocked(ctx, sourceDbName, dbName, link)));
}

async function forkWorktreeDbLocked(ctx: WorktreeOpsContext, sourceDbName: string, dbName: string, link?: WorktreeLink): Promise<void> {
  assertNamingSafe(ctx.naming);
  assertSafeIdentifier("source database", sourceDbName);
  assertSafeIdentifier("database name", dbName);
  assertNotReservedDb(ctx.naming, dbName);
  assertClaimableWorktreeName(ctx.naming, dbName);

  if (!isWorktreeCloneDbName(sourceDbName, ctx.naming)) {
    throw new RefusalError(`refusing to fork from "${sourceDbName}": not a worktree clone (expected prefix "${ctx.naming.devDbPrefix}")`, {
      code: "NOT_A_BRANCH_DATABASE",
    });
  }

  const existing = await databasesExist(ctx.connector, [sourceDbName, dbName]);

  if (!existing.has(sourceDbName)) {
    throw new RefusalError(`cannot fork from "${sourceDbName}": it does not exist`, { code: "NO_DATABASE" });
  }

  if (existing.has(dbName)) {
    throw new RefusalError(`refusing to fork into "${dbName}": it already exists — drop it first`, { code: "ALREADY_EXISTS" });
  }

  await step(ctx, "fork-db", `create ${dbName} from ${sourceDbName} (TEMPLATE)`, async () => {
    const { start, startPoint } = await readDbMeta(ctx.connector, sourceDbName);

    await installCopy(ctx, sourceDbName, dbName, {
      kind: "branch",
      meta: { clonedAt: nowIso(), clonedFrom: sourceDbName, start, startPoint, ...link },
    });
  });
}
