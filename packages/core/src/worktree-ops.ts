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
import type { MigrationAdapter } from "./adapters/adapter";
import { RefusalError } from "./errors";
import type { OnEvent, PgConnector, PgToolRunner } from "./pg-ports";
import { assessMigrationStatus, migrationsBehind } from "./worktree-migrations";
import {
  assertNamingSafe,
  assertSafeIdentifier,
  backupDbName,
  backupDbPrefix,
  isBackupDbName,
  type NamingConfig,
  shadowDbNameFor,
} from "./worktree-naming";

// assertNamingSafe now lives in the dependency-free worktree-naming module (so the
// sandboxed renderer and the shared project schema can import it without pulling in
// this module's node-only dependencies). Re-exported here for its existing callers.
export { assertNamingSafe };

export interface WorktreeOpsContext {
  connector: PgConnector;
  migrations: MigrationAdapter;
  naming: NamingConfig;
  onEvent: OnEvent;
  /**
   * Fired the moment an operation is about to mutate the snapshot DB (drop +
   * recreate). Failures before this point leave the snapshot intact, so callers
   * tracking snapshot health must not attribute them to the snapshot.
   */
  onSnapshotRebuildStart?: () => void;
  tools: PgToolRunner;
}

/**
 * Refuse a destructive worktree operation targeting the base or snapshot DB.
 * Worktree names come from devDbNameForBranch, but a misconfigured prefix (or a
 * name passed directly) could resolve to base/snapshot; dropping or re-cloning
 * either would destroy the source of truth this tool exists to protect.
 */
function assertNotReservedDb(naming: NamingConfig, dbName: string): void {
  if (dbName === naming.baseDbName || dbName === naming.snapshotDbName) {
    const role = dbName === naming.baseDbName ? "base" : "snapshot";
    throw new RefusalError(`refusing to operate on "${dbName}": it is the ${role} database, not a worktree clone`);
  }
}

function log(ctx: WorktreeOpsContext, message: string): void {
  ctx.onEvent({ type: "log", data: message });
}

function warn(ctx: WorktreeOpsContext, message: string): void {
  ctx.onEvent({ type: "log", data: `warning: ${message}` });
}

/**
 * Bracket a phase of a multi-step operation with step:start/step:done events so
 * renderers can show a live checklist. A failing phase emits no step:done — the
 * thrown error carries the failure story.
 */
async function step<T>(ctx: WorktreeOpsContext, id: string, label: string, fn: () => Promise<T>): Promise<T> {
  ctx.onEvent({ type: "step:start", step: id, data: label });
  const result = await fn();
  ctx.onEvent({ type: "step:done", step: id, data: label });
  return result;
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

async function dropDatabase(connector: PgConnector, dbName: string): Promise<void> {
  assertSafeIdentifier("database name", dbName);
  // No existence pre-check: IF EXISTS already handles absence (a NOTICE, not an
  // error), and the check cost a full connect/disconnect per drop site.
  // WITH (FORCE) (Postgres 13+) terminates remaining connections atomically,
  // avoiding a terminate -> drop race if a client reconnects in between.
  await connector.withClient("postgres", (client) => client.query(`DROP DATABASE IF EXISTS "${dbName}" WITH (FORCE);`));
}

/**
 * Provenance stored as a JSON `COMMENT ON DATABASE`. The single source of truth for
 * this shape: {@link setDbComment} writes it and the topology reads it back via
 * shobj_description(), so both sides share one type instead of drifting.
 */
export interface DbMeta {
  clonedAt?: string;
  clonedFrom?: string;
  /**
   * On a worktree DB: when it was last promoted into base. Unlike base's
   * promotedFrom (which only names the most recent promote), this survives later
   * promotes by other branches — the durable "already promoted" mark.
   */
  lastPromotedAt?: string;
  promotedAt?: string;
  promotedFrom?: string;
  /** Set when the user pins the database; destructive ops refuse while present. */
  protectedAt?: string;
  restoredAt?: string;
  restoredFrom?: string;
  /** On a shadow database: the worktree DB it belongs to. */
  shadowOf?: string;
  snapshotAt?: string;
  /** Set when the worktree was removed (hook/CLI) but the DB was kept for sweeping. */
  worktreeRemovedAt?: string;
}

/** The known {@link DbMeta} fields — all optional strings; {@link sanitizeDbMeta} drops
 * anything else so a foreign comment can't inject unexpected types readers trust. */
const DB_META_KEYS = [
  "clonedAt",
  "clonedFrom",
  "lastPromotedAt",
  "promotedAt",
  "promotedFrom",
  "protectedAt",
  "restoredAt",
  "restoredFrom",
  "shadowOf",
  "snapshotAt",
  "worktreeRemovedAt",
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
 * by the topology via shobj_description() — no external state store.
 */
async function setDbComment(connector: PgConnector, dbName: string, meta: DbMeta): Promise<void> {
  assertSafeIdentifier("database name", dbName);
  const json = JSON.stringify(meta).replace(/'/g, "''");
  await connector.withClient("postgres", (client) => client.query(`COMMENT ON DATABASE "${dbName}" IS '${json}';`));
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

/**
 * Pin (or unpin) a worktree database. While pinned, drop/re-clone/sweep refuse it.
 * Base/snapshot are refused — they are already implicitly protected. Merges into
 * the existing comment so provenance (clonedFrom/clonedAt) survives the toggle.
 */
export async function setWorktreeDbProtected(connector: PgConnector, naming: NamingConfig, dbName: string, value: boolean): Promise<void> {
  assertSafeIdentifier("database name", dbName);
  assertNotReservedDb(naming, dbName);
  const meta = await readDbMeta(connector, dbName);
  // undefined (not delete) — JSON.stringify in setDbComment drops the key either way.
  meta.protectedAt = value ? nowIso() : undefined;
  await setDbComment(connector, dbName, meta);
}

/** Refuse a destructive operation while the database is pinned. */
async function assertNotProtectedDb(connector: PgConnector, dbName: string): Promise<void> {
  const meta = await readDbMeta(connector, dbName);
  if (meta.protectedAt) {
    throw new RefusalError(`refusing to operate on "${dbName}": it is protected (pinned) — unpin it first`);
  }
}

async function createEmptyDatabase(connector: PgConnector, dbName: string): Promise<void> {
  assertSafeIdentifier("database name", dbName);
  await connector.withClient("postgres", (client) => client.query(`CREATE DATABASE "${dbName}";`));
}

/** Replace `toDb` with a full (schema + data + migration history) copy of `fromDb` via dump/restore. */
async function cloneViaDump(ctx: WorktreeOpsContext, fromDb: string, toDb: string): Promise<void> {
  assertSafeIdentifier("target database", toDb);
  await dropDatabase(ctx.connector, toDb);
  await createEmptyDatabase(ctx.connector, toDb);
  await ctx.tools.dumpRestore(fromDb, toDb, ctx.onEvent);
}

/**
 * Replace `toDb` with an instant filesystem-level copy of `fromDb` via
 * `CREATE DATABASE … TEMPLATE`. Kicking the source's connections is acceptable only
 * where the caller overwrites `fromDb` moments later (promote) or the source is the
 * idle snapshot — which is why refreshSnapshot/backupBase (standalone actions against
 * the live base) intentionally stay dump/restore.
 *
 * The terminate + CREATE run on ONE connection but as two SEPARATE statements: a
 * combined multi-statement string runs inside an implicit transaction block, and
 * Postgres refuses CREATE DATABASE there ("cannot run inside a transaction block")
 * regardless of statement position — verified on both v16 and v18. Sharing the
 * session keeps the window in which a client could reconnect to `fromDb` between
 * the two statements to microseconds.
 *
 * Deliberately does NOT call assertNotReservedDb — promote's snapshot pass targets
 * the reserved snapshot name by design. Reserved-name protection stays at the
 * worktree-facing call sites (cloneFromSnapshot / ensureWorktreeDb / dropWorktreeDb).
 */
async function cloneViaTemplate(ctx: WorktreeOpsContext, fromDb: string, toDb: string): Promise<void> {
  assertSafeIdentifier("source database", fromDb);
  assertSafeIdentifier("target database", toDb);
  await dropDatabase(ctx.connector, toDb);
  await ctx.connector.withClient("postgres", async (client) => {
    await client.query(`SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = '${fromDb}' AND pid <> pg_backend_pid();`);
    await client.query(`CREATE DATABASE "${toDb}" TEMPLATE "${fromDb}";`);
  });
}

export async function refreshSnapshot(ctx: WorktreeOpsContext): Promise<void> {
  assertNamingSafe(ctx.naming);
  const { baseDbName, snapshotDbName } = ctx.naming;
  if (!(await databaseExists(ctx.connector, baseDbName))) {
    throw new Error(`base database "${baseDbName}" does not exist — start your stack and migrate it first`);
  }
  await step(ctx, "refresh-snapshot", `refresh ${snapshotDbName} from ${baseDbName} (pg_dump | pg_restore)`, async () => {
    ctx.onSnapshotRebuildStart?.();
    await cloneViaDump(ctx, baseDbName, snapshotDbName);
    await setDbComment(ctx.connector, snapshotDbName, { snapshotAt: nowIso() });
  });
  log(ctx, `snapshot ready: ${snapshotDbName}`);
}

/** Full pg_dump | pg_restore copy of the base DB to a timestamped backup database. */
export async function backupBase(ctx: WorktreeOpsContext): Promise<string> {
  assertNamingSafe(ctx.naming);
  const { baseDbName } = ctx.naming;
  if (!(await databaseExists(ctx.connector, baseDbName))) {
    throw new Error(`base database "${baseDbName}" does not exist — nothing to back up`);
  }
  const name = backupDbName(timestamp(), ctx.naming);
  await step(ctx, "backup-base", `back up ${baseDbName} -> ${name}`, () => cloneViaDump(ctx, baseDbName, name));
  log(ctx, `backup ready: ${name}`);
  return name;
}

/**
 * Repair the base DB after the server's collation library changed underneath it
 * (e.g. a glibc upgrade in the Postgres Docker image): Postgres then refuses
 * `CREATE DATABASE … TEMPLATE base` — step 1 of promote, backup, and snapshot
 * refresh — with a "collation version mismatch" error. REINDEX rebuilds every
 * index that could be affected, then REFRESH COLLATION VERSION updates the
 * recorded stamp. Base only: snapshot and worktree DBs self-heal by being
 * recreated. REINDEX must run connected to the target database and outside a
 * transaction (each withClient statement is autocommit).
 */
export async function repairCollation(ctx: WorktreeOpsContext): Promise<void> {
  assertNamingSafe(ctx.naming);
  const { baseDbName } = ctx.naming;
  if (!(await databaseExists(ctx.connector, baseDbName))) {
    throw new Error(`base database "${baseDbName}" does not exist — nothing to repair`);
  }
  log(ctx, `reindexing ${baseDbName} (may take a while on large databases)...`);
  await ctx.connector.withClient(baseDbName, (client) => client.query(`REINDEX DATABASE "${baseDbName}";`));
  log(ctx, "refreshing collation version...");
  await ctx.connector.withClient("postgres", (client) => client.query(`ALTER DATABASE "${baseDbName}" REFRESH COLLATION VERSION;`));
  log(ctx, `collation repaired: ${baseDbName}`);
}

export async function dropBackupDb(ctx: WorktreeOpsContext, name: string): Promise<void> {
  assertNamingSafe(ctx.naming);
  assertSafeIdentifier("database name", name);
  const { baseDbName, snapshotDbName, backupInfix } = ctx.naming;
  if (!isBackupDbName(name, ctx.naming)) {
    throw new RefusalError(`refusing to drop "${name}" — not a backup database (expected ${baseDbName}${backupInfix}<timestamp>)`);
  }
  if (name === baseDbName || name === snapshotDbName) {
    throw new RefusalError(`refusing to drop protected database "${name}"`);
  }
  await dropDatabase(ctx.connector, name);
  log(ctx, `dropped backup ${name}`);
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
    return migrationsBehind(await migrations.listOnDiskMigrations(mainWorktreePath), applied);
  } catch {
    return null;
  }
}

/**
 * Restore a backup over base (and then the snapshot), so the whole graph reflects
 * the restored state. The current base is preserved as a NEW timestamped backup
 * first, so a restore is always reversible (undo = restore that backup). Every
 * copy is an instant TEMPLATE clone — `CREATE … TEMPLATE` never destroys its
 * source, so the backup being restored survives.
 */
export async function restoreBackupDb(ctx: WorktreeOpsContext, name: string, mainWorktreePath: string): Promise<void> {
  assertNamingSafe(ctx.naming);
  assertSafeIdentifier("database name", name);
  const { baseDbName, snapshotDbName, backupInfix } = ctx.naming;
  if (!isBackupDbName(name, ctx.naming)) {
    throw new RefusalError(`refusing to restore "${name}" — not a backup database (expected ${baseDbName}${backupInfix}<timestamp>)`);
  }
  if (name === baseDbName || name === snapshotDbName) {
    throw new RefusalError(`refusing to restore protected database "${name}" onto itself`);
  }
  if (!(await databaseExists(ctx.connector, name))) {
    throw new Error(`backup database "${name}" does not exist — nothing to restore`);
  }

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

  // TEMPLATE, not dump: a backup is idle, and TEMPLATE never destroys its source.
  await replaceBaseAndSnapshot(ctx, name, {
    baseMeta: { restoredFrom: name, restoredAt: nowIso() },
    cloneBase: "template",
    opLabel: "restore",
  });
}

/**
 * Shared tail of {@link promoteWorktreeDb} and {@link restoreBackupDb}: preserve the
 * current base as a NEW timestamped backup, replace base from `source`, then
 * re-snapshot base — so either op is reversible (undo = restore the preservation
 * backup). `backup` is assigned only after its clone succeeds, so the failure path
 * never names a backup that doesn't exist.
 */
async function replaceBaseAndSnapshot(
  ctx: WorktreeOpsContext,
  source: string,
  opts: {
    baseMeta: DbMeta;
    /** How base is rebuilt from `source`; the caller documents why at the call site. */
    cloneBase: "dump" | "template";
    /** Names the operation in the failure message. */
    opLabel: "promote" | "restore";
  }
): Promise<void> {
  const { baseDbName, snapshotDbName } = ctx.naming;

  let backup: string | null = null;
  if (await databaseExists(ctx.connector, baseDbName)) {
    // Instant TEMPLATE clone: base is overwritten moments later anyway, so kicking
    // its connections here is fine (unlike the standalone backup action, which stays
    // dump/restore to leave the dev server's base connections alone).
    const preserved = backupDbName(timestamp(), ctx.naming);
    // Same-second collision (restoring a backup taken this second): the preservation
    // backup would DROP the very database being restored before cloning from it.
    if (preserved === source) {
      throw new Error(`"${source}" shares the current timestamp with the preservation backup — retry in a second`);
    }
    await step(ctx, "preserve-base", `preserve ${baseDbName} -> ${preserved} (TEMPLATE)`, () =>
      cloneViaTemplate(ctx, baseDbName, preserved)
    );
    log(ctx, `backup ready: ${preserved}`);
    backup = preserved; // assign only after success so the failure path never names a backup that doesn't exist
  } else {
    log(ctx, `${baseDbName} does not exist — creating it from ${source} (no preservation backup needed).`);
  }

  try {
    await step(
      ctx,
      "replace-base",
      `replace ${baseDbName} with ${source}${opts.cloneBase === "template" ? " (TEMPLATE)" : " (pg_dump | pg_restore)"}`,
      async () => {
        if (opts.cloneBase === "template") {
          await cloneViaTemplate(ctx, source, baseDbName);
        } else {
          await cloneViaDump(ctx, source, baseDbName);
        }
        await setDbComment(ctx.connector, baseDbName, opts.baseMeta);
      }
    );

    await step(ctx, "refresh-snapshot", `refresh ${snapshotDbName} from ${baseDbName} (TEMPLATE)`, async () => {
      ctx.onSnapshotRebuildStart?.();
      await cloneViaTemplate(ctx, baseDbName, snapshotDbName);
      await setDbComment(ctx.connector, snapshotDbName, { snapshotAt: nowIso() });
    });
  } catch (error) {
    if (backup) {
      ctx.onEvent({
        type: "error",
        data: `${opts.opLabel} failed after preserving ${baseDbName} as "${backup}". ${baseDbName} may be missing or incomplete — restore from "${backup}".`,
      });
    }
    throw error;
  }

  log(ctx, `done. ${baseDbName} and ${snapshotDbName} now reflect ${source}.`);
  if (backup) {
    log(ctx, `previous base preserved as "${backup}" — drop it once you're happy.`);
  }
}

async function listApplied(ctx: WorktreeOpsContext, dbName: string, journalDirs?: readonly string[]): Promise<string[] | null> {
  return ctx.migrations.listAppliedMigrations(ctx.connector, dbName, journalDirs);
}

/**
 * Refuse promote unless the source DB's applied migrations are consistent with the
 * main checkout (no ahead/behind/pending). Skipped entirely for adapters that do
 * not guard promote (the "none" adapter), which instead warns.
 */
async function assertPromoteSafe(ctx: WorktreeOpsContext, source: string, worktreePath: string, mainWorktreePath: string): Promise<void> {
  if (!ctx.migrations.guardsPromote) {
    warn(ctx, "no migration adapter — cannot verify schema safety; promoting without a guard");
    return;
  }

  const applied = await listApplied(ctx, source, [worktreePath, mainWorktreePath]);
  if (applied === null) {
    throw new Error(`could not read applied migrations from "${source}" — apply migrations in this worktree first`);
  }

  const [mainOnDisk, worktreeOnDisk] = await Promise.all([
    ctx.migrations.listOnDiskMigrations(mainWorktreePath),
    ctx.migrations.listOnDiskMigrations(worktreePath),
  ]);
  const assessment = assessMigrationStatus({ applied, dbExists: true, mainOnDisk, worktreeOnDisk });

  if (assessment.ahead.length > 0) {
    throw new RefusalError(
      `refusing to promote: ${assessment.ahead.length} migration(s) applied in "${source}" but not on main checkout (${mainWorktreePath}). Merge first:\n${assessment.ahead.join("\n")}`
    );
  }
  if (assessment.behind.length > 0) {
    throw new RefusalError(
      `refusing to promote: ${assessment.behind.length} migration(s) on main checkout (${mainWorktreePath}) but missing from "${source}" — promoting would regress the schema. Merge/rebase from main first:\n${assessment.behind.join("\n")}`
    );
  }
  if (assessment.pending.length > 0) {
    throw new RefusalError(
      `refusing to promote: ${assessment.pending.length} pending migration(s) on disk but not applied in "${source}". Apply migrations first:\n${assessment.pending.join("\n")}`
    );
  }
}

/**
 * Ensure the snapshot DB matches base before cloning from it. Snapshot must match
 * base in BOTH directions: `behind` (base has migrations snapshot lacks) and
 * `ahead` (snapshot carries migrations base no longer has). Either way the fix is
 * a fresh refresh. No-op for adapters that don't track migrations.
 */
async function syncSnapshotBeforeClone(ctx: WorktreeOpsContext): Promise<void> {
  const { baseDbName, snapshotDbName } = ctx.naming;
  const existing = await databasesExist(ctx.connector, [snapshotDbName, baseDbName]);
  if (!existing.has(snapshotDbName)) {
    log(ctx, `snapshot "${snapshotDbName}" missing — building it first`);
    await refreshSnapshot(ctx);
    return;
  }
  if (!ctx.migrations.guardsPromote) {
    return;
  }
  if (!existing.has(baseDbName)) {
    return;
  }
  try {
    // No journalDirs: this is a hash-vs-hash comparison via migrationsBehind, which is
    // internally consistent regardless of namespace, and WorktreeOpsContext deliberately
    // carries no repo path to resolve a journal from.
    const [baseApplied, snapshotApplied] = await Promise.all([listApplied(ctx, baseDbName), listApplied(ctx, snapshotDbName)]);
    if (baseApplied === null || snapshotApplied === null) {
      warn(ctx, "could not compare base/snapshot migrations — using snapshot as-is (refresh if needed)");
      return;
    }
    const behind = migrationsBehind(baseApplied, snapshotApplied);
    const ahead = migrationsBehind(snapshotApplied, baseApplied);
    if (behind.length > 0 || ahead.length > 0) {
      log(
        ctx,
        `snapshot drifted from base (${behind.length} behind, ${ahead.length} ahead) — refreshing before clone:\n${[...behind, ...ahead].join("\n")}`
      );
      await refreshSnapshot(ctx);
    }
  } catch {
    warn(ctx, "could not compare base/snapshot migrations — using snapshot as-is (refresh if needed)");
  }
}

/** Drop any existing DB of this name and re-create it from the snapshot (fast TEMPLATE copy). */
async function cloneFromSnapshot(ctx: WorktreeOpsContext, dbName: string): Promise<void> {
  assertNamingSafe(ctx.naming);
  assertSafeIdentifier("database name", dbName);
  assertNotReservedDb(ctx.naming, dbName);
  await assertNotProtectedDb(ctx.connector, dbName);
  const { snapshotDbName } = ctx.naming;
  await syncSnapshotBeforeClone(ctx);
  await step(ctx, "clone-db", `create ${dbName} from ${snapshotDbName} (TEMPLATE)`, async () => {
    await cloneViaTemplate(ctx, snapshotDbName, dbName);
    await setDbComment(ctx.connector, dbName, { clonedFrom: snapshotDbName, clonedAt: nowIso() });
  });
  log(ctx, `${dbName} ready — point your tools at it via its connection string.`);
}

/** Destructive: always drops and re-clones from snapshot. */
export async function createWorktreeDb(ctx: WorktreeOpsContext, dbName: string): Promise<void> {
  await cloneFromSnapshot(ctx, dbName);
}

/**
 * Idempotent provisioning: clone from snapshot only when the DB does not already
 * exist. When it does, the branch's local data is preserved untouched.
 */
export async function ensureWorktreeDb(ctx: WorktreeOpsContext, dbName: string): Promise<void> {
  assertSafeIdentifier("database name", dbName);
  assertNotReservedDb(ctx.naming, dbName);
  if (await databaseExists(ctx.connector, dbName)) {
    log(ctx, `${dbName} already exists — skipping clone to preserve branch-local data`);
    return;
  }
  await cloneFromSnapshot(ctx, dbName);
}

export async function dropWorktreeDb(ctx: WorktreeOpsContext, dbName: string): Promise<void> {
  assertSafeIdentifier("database name", dbName);
  assertNotReservedDb(ctx.naming, dbName);
  await assertNotProtectedDb(ctx.connector, dbName);
  // The shadow (if the project ever opted in) is useless without its parent — drop
  // it too, but ONLY a database whose provenance says it is this parent's shadow:
  // a branch literally named "<x>_shadow" legitimately owns the same name, and a
  // pinned shadow must survive like any other pinned database.
  const shadowName = shadowDbNameFor(dbName);
  const shadowMeta = shadowName === dbName ? null : await readDbMeta(ctx.connector, shadowName);
  await dropDatabase(ctx.connector, dbName);
  if (shadowMeta?.shadowOf === dbName) {
    if (shadowMeta.protectedAt) {
      log(ctx, `keeping ${shadowName} — protected (pinned)`);
    } else {
      await dropDatabase(ctx.connector, shadowName);
    }
  }
  log(ctx, `dropped ${dbName} (if it existed)`);
}

/**
 * Idempotent companion to ensureWorktreeDb for projects that opt into a per-branch
 * Prisma shadow database: create `<dbName>_shadow` EMPTY (Prisma resets it on every
 * `migrate dev`, so cloning data would be waste) with provenance pointing at its
 * parent. Returns the shadow's name.
 */
export async function ensureShadowDb(ctx: WorktreeOpsContext, dbName: string): Promise<string> {
  assertSafeIdentifier("database name", dbName);
  const shadowName = shadowDbNameFor(dbName);
  assertNotReservedDb(ctx.naming, shadowName);
  if (await databaseExists(ctx.connector, shadowName)) {
    return shadowName;
  }
  log(ctx, `creating shadow database ${shadowName} (empty)...`);
  await createEmptyDatabase(ctx.connector, shadowName);
  await setDbComment(ctx.connector, shadowName, { shadowOf: dbName, clonedAt: nowIso() });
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
  meta.worktreeRemovedAt = nowIso();
  await setDbComment(ctx.connector, dbName, meta);
  log(ctx, `marked ${dbName}: worktree removed, database kept for sweeping`);
}

/**
 * Drop a batch of orphaned worktree databases (names the caller computed via
 * findOrphanDbNames), skipping pinned ones instead of failing the whole sweep.
 * A non-dev-prefixed name is a caller bug and aborts.
 */
export async function sweepOrphanDbs(ctx: WorktreeOpsContext, dbNames: string[]): Promise<{ dropped: string[]; skipped: string[] }> {
  // All guards run before any drop, so a bad name aborts with nothing touched.
  for (const dbName of dbNames) {
    assertSafeIdentifier("database name", dbName);
    assertNotReservedDb(ctx.naming, dbName);
    if (!dbName.startsWith(ctx.naming.devDbPrefix)) {
      throw new RefusalError(`refusing to sweep "${dbName}": not a worktree clone (expected prefix "${ctx.naming.devDbPrefix}")`);
    }
  }
  // One batched pin read + one session for all drops, instead of two fresh
  // connections per orphan. Each DROP still autocommits as its own statement.
  const metas = await readDbMetas(ctx.connector, dbNames);
  const dropped: string[] = [];
  const skipped: string[] = [];
  await ctx.connector.withClient("postgres", async (client) => {
    for (const dbName of dbNames) {
      if (metas.get(dbName)?.protectedAt) {
        log(ctx, `skipping ${dbName} — protected`);
        skipped.push(dbName);
        continue;
      }
      await client.query(`DROP DATABASE IF EXISTS "${dbName}" WITH (FORCE);`);
      log(ctx, `dropped ${dbName}`);
      dropped.push(dbName);
    }
  });
  log(ctx, `swept ${dropped.length} orphaned database(s), skipped ${skipped.length} protected`);
  return { dropped, skipped };
}

/**
 * Promote a worktree DB's contents into base (and then the snapshot), so future
 * worktrees and the main checkout start from this branch's data. The current base
 * is backed up first so the operation is reversible. Guarded by the migration
 * adapter — refuses when the source is ahead/behind/pending relative to main.
 */
export async function promoteWorktreeDb(
  ctx: WorktreeOpsContext,
  { source, worktreePath, mainWorktreePath }: { source: string; worktreePath: string; mainWorktreePath: string }
): Promise<void> {
  assertNamingSafe(ctx.naming);
  assertSafeIdentifier("source database", source);
  const { baseDbName, snapshotDbName } = ctx.naming;

  if (!(await databaseExists(ctx.connector, source))) {
    throw new Error(`source database "${source}" does not exist — nothing to promote`);
  }
  if (source === baseDbName || source === snapshotDbName) {
    throw new RefusalError(`refusing to promote "${source}" onto itself`);
  }

  await assertPromoteSafe(ctx, source, worktreePath, mainWorktreePath);

  // Dump/restore, NOT template: the source worktree's dev server may stay connected
  // (pg_dump needs no exclusivity), and the source must survive the promote.
  await replaceBaseAndSnapshot(ctx, source, {
    baseMeta: { promotedFrom: source, promotedAt: nowIso() },
    cloneBase: "dump",
    opLabel: "promote",
  });

  // Durable "already promoted" mark on the SOURCE itself — merged so clonedFrom/
  // clonedAt/protectedAt survive. Base's promotedFrom is overwritten by the next
  // promote/restore; this stamp is what "was this branch ever promoted?" reads.
  // Best-effort: base + snapshot are already replaced by this point, so a failure
  // to write this advisory comment must NOT surface the promote as failed.
  try {
    const sourceMeta = await readDbMeta(ctx.connector, source);
    await setDbComment(ctx.connector, source, { ...sourceMeta, lastPromotedAt: nowIso() });
  } catch (error) {
    warn(ctx, `promote succeeded but could not stamp lastPromotedAt on "${source}": ${error instanceof Error ? error.message : error}`);
  }
}

/**
 * Escape a literal prefix for use in a LIKE pattern: backslashes first (the LIKE
 * escape char), then the wildcards, so the prefix matches literally.
 */
function escapeLikePrefix(prefix: string): string {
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

/**
 * All per-worktree clone databases WITH parsed provenance — one catalog query,
 * where {@link listWorktreeDbs} + a per-name {@link readDbMeta} would open one
 * connection per database.
 */
export async function listWorktreeDbsWithMeta(
  connector: PgConnector,
  naming: NamingConfig
): Promise<Array<{ meta: DbMeta; name: string }>> {
  const escapedPrefix = escapeLikePrefix(naming.devDbPrefix);
  return connector.withClient("postgres", async (client) => {
    const { rows } = await client.query<{ comment: string | null; name: string }>(
      `SELECT d.datname AS name, shobj_description(d.oid, 'pg_database') AS comment FROM pg_database d
       WHERE d.datname LIKE $1 ESCAPE '\\' ORDER BY d.datname;`,
      [`${escapedPrefix}%`]
    );
    return rows.map((row) => ({ meta: parseDbMeta(row.comment), name: row.name }));
  });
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
 * Every database this tool manages for a project EXCEPT base: the snapshot, all
 * dev-prefix clones (shadows share the prefix, so they're included), and promote
 * backups. One catalog query, ordered by name — the enumeration behind
 * {@link purgeProjectDbs} and the delete-project preview.
 */
export async function listManagedDbs(connector: PgConnector, naming: NamingConfig): Promise<ManagedDb[]> {
  const devPattern = `${escapeLikePrefix(naming.devDbPrefix)}%`;
  const backupPattern = `${escapeLikePrefix(backupDbPrefix(naming))}%`;
  return connector.withClient("postgres", async (client) => {
    const { rows } = await client.query<{ comment: string | null; datname: string }>(
      `SELECT datname, shobj_description(d.oid, 'pg_database') AS comment FROM pg_database d
       WHERE datname <> $1 AND (datname = $2 OR datname LIKE $3 ESCAPE '\\' OR datname LIKE $4 ESCAPE '\\') ORDER BY datname;`,
      [naming.baseDbName, naming.snapshotDbName, devPattern, backupPattern]
    );
    return rows.map((row) => ({ name: row.datname, pinned: Boolean(parseDbMeta(row.comment).protectedAt) }));
  });
}

/**
 * Drop EVERY managed database for a project — clones, shadows, the snapshot, and
 * promote backups — leaving only base behind. Runs when the user deletes a project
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
      throw new RefusalError(`refusing to drop "${name}": it is the base database`);
    }
    assertSafeIdentifier("database name", name);
  }
  const dropped: string[] = [];
  // One session for all drops (each DROP still autocommits as its own statement);
  // fail-fast preserved — the first error aborts with prior drops already logged.
  await ctx.connector.withClient("postgres", async (client) => {
    for (const { name } of managed) {
      await client.query(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE);`);
      log(ctx, `dropped ${name}`);
      dropped.push(name);
    }
  });
  log(ctx, `purged ${dropped.length} managed database(s); base "${ctx.naming.baseDbName}" untouched`);
  return dropped;
}
