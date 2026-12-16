/**
 * The standalone CLI's verbs. Each targets the database of ONE worktree (cwd, or
 * `--worktree`), named by @branchkit/core from that worktree's branch — this
 * module only orchestrates core operations and prints the result.
 *
 * stdout carries the result (one JSON object with --json); progress goes to stderr.
 */
import { homedir } from "node:os";
import { basename } from "node:path";

import { RefusalError } from "@branchkit/core/errors";
import { DEFAULT_INJECTION } from "@branchkit/core/injection-settings";
import type { OnEvent } from "@branchkit/core/pg-ports";
import { readSnapshotDataFreshness, type SnapshotDataFreshness } from "@branchkit/core/snapshot-freshness";
import { assignWorktreeDbs, type LinkContext, linkContextOf, matchWorktreeDb } from "@branchkit/core/worktree-link";
import { assessMigrationStatus, missingFrom } from "@branchkit/core/worktree-migrations";
import { devDbNameForBranch, slugifyCheckpointName } from "@branchkit/core/worktree-naming";
import {
  dropCheckpoint,
  dropCheckpointsOf,
  dropWorktreeDb,
  forkWorktreeDb,
  listCheckpoints,
  listWorktreeDbsWithMeta,
  parseDbMeta,
  readDbMetas,
  refreshSnapshot,
  restoreCheckpoint,
  saveCheckpoint,
} from "@branchkit/core/worktree-ops";
import { provisionWorktreeDb } from "@branchkit/core/worktree-provision";
import { resolveOriginMigrations } from "@branchkit/node/origin-migrations";
import { databaseSizeBytes, listDatabases, serverMajorVersion } from "@branchkit/node/pg-client";
import { pgConnectionParams } from "@branchkit/node/pg-connection-url";
import {
  listLocalBranches,
  listWorktreesWithTokens,
  readWorktreeIdentity,
  resolveWorktreeDb,
  worktreeLinkAt,
} from "@branchkit/node/worktree-link";

import { buildContext, type CliContext } from "./context";
import { buildTree, formatAge, renderTree, type TreeDb } from "./tree";

export interface Io {
  /** Whether `out` is a terminal that wants colour. */
  color: boolean;
  /** The terminal's width; undefined when `out` is not a terminal. */
  columns?: number;
  /** Ask a yes/no question; refuses (throws) when there is no terminal to ask on. */
  confirm(prompt: string): Promise<boolean>;
  err(line: string): void;
  /** Whether both ends are a terminal a full-screen view can take over; bare `branchkit` prints the plain tree otherwise. */
  interactive?: boolean;
  out(line: string): void;
}

export interface Globals {
  allowRemote?: boolean;
  json: boolean;
  url?: string;
  worktree?: string;
  yes: boolean;
}

interface Target extends CliContext {
  /** This worktree's database. */
  dbName: string;
}

/** Progress on stderr: one line per step, plus warnings — core's detail log lines stay quiet. */
function progress(io: Io): OnEvent {
  return (event) => {
    if (event.type === "step:start") {
      io.err(`→ ${event.data}`);
    } else if (event.type === "error" || event.data.startsWith("warning:")) {
      io.err(event.data);
    }
  };
}

/** Run `fn` against this invocation's worktree database, always releasing the connection. */
async function withTarget(globals: Globals, io: Io, fn: (target: Target) => Promise<void>): Promise<void> {
  const context = await buildContext(globals, progress(io));
  try {
    const { match } = await resolveWorktreeDb({
      connector: context.ctx.connector,
      naming: context.naming,
      worktreePath: context.worktreePath,
    });
    if (match.kind === "linked" && match.renamedFrom !== null) {
      io.err(`${match.dbName} is this worktree's database (its branch was renamed from ${match.renamedFrom})`);
    }
    await fn({ ...context, dbName: match.dbName });
  } finally {
    await context.dispose();
  }
}

/** Gate a destructive command: `--yes`, or an explicit yes on a terminal. */
async function confirmed(globals: Globals, io: Io, prompt: string): Promise<boolean> {
  if (globals.yes || (await io.confirm(prompt))) {
    return true;
  }
  io.err("aborted");
  return false;
}

function print(globals: Globals, io: Io, result: Record<string, unknown>, human: string): void {
  io.out(globals.json ? JSON.stringify(result) : human);
}

function table(rows: string[][]): string {
  const widths = rows[0].map((_, column) => Math.max(...rows.map((row) => row[column].length)));
  return rows
    .map((row) =>
      row
        .map((cell, column) => cell.padEnd(widths[column]))
        .join("  ")
        .trimEnd()
    )
    .join("\n");
}

/**
 * The primary checkout works on the base database. Provisioning there would create a
 * branch database for the default branch and repoint the checkout's .env.local at it.
 */
function assertBranchWorktree(target: Target): void {
  if (target.isPrimaryCheckout) {
    throw new RefusalError(
      `${target.worktreePath} is the primary checkout, which uses the base database — branch databases belong to worktrees (git worktree add <path> -b <branch>, then run this there or pass --worktree <path>)`
    );
  }
}

/** Clone (or with `destructive`, re-clone) `dbName` and write its URL into the env file of the worktree at `worktreePath`. */
export async function provisionAt(
  context: CliContext,
  dbName: string,
  worktreePath: string,
  destructive: boolean
): Promise<{ envFile: string | null; name: string; url: string }> {
  // No worktree (a database whose worktree is gone, reset from the picker): keep whatever link it has.
  const link = worktreePath === "" ? undefined : ((await worktreeLinkAt(worktreePath)) ?? undefined);
  const outcome = await provisionWorktreeDb(context.ctx, dbName, {
    connectionStringForDb: context.connectionStringForDb,
    destructive,
    injection: DEFAULT_INJECTION,
    link,
    shadowDb: false,
    worktreePath,
  });
  return { envFile: outcome.wroteFile ?? null, name: dbName, url: outcome.connectionString };
}

function provision(target: Target, destructive: boolean): Promise<{ envFile: string | null; name: string; url: string }> {
  return provisionAt(target, target.dbName, target.worktreePath, destructive);
}

/**
 * Before a clone from the snapshot: with `fresh`, refresh it from base first; without,
 * say so when base has data written since the snapshot was taken. Returns the
 * snapshot's freshness as the clone will see it (null when there is no snapshot yet —
 * the clone builds one from base).
 */
async function prepareSnapshot(target: Target, io: Io, fresh: boolean): Promise<SnapshotDataFreshness | null> {
  if (fresh) {
    await refreshSnapshot(target.ctx);
    return readSnapshotDataFreshness(target.ctx.connector, target.naming);
  }
  const freshness = await readSnapshotDataFreshness(target.ctx.connector, target.naming);
  if (freshness?.state === "stale") {
    const taken = freshness.snapshotAt === null ? "" : ` (taken ${formatAge(freshness.snapshotAt, Date.now())})`;
    io.err(
      `warning: base has ~${freshness.changedRows} rows written since the snapshot${taken} — ${target.dbName} will not have them. Pass --fresh to refresh the snapshot first.`
    );
  }
  return freshness;
}

/**
 * The database of the live worktree that has `branch` checked out — found by its link, so
 * it survives that worktree's earlier renames — else the name `branch` derives.
 */
async function branchDbName(context: CliContext, branch: string): Promise<string> {
  const [dbs, worktrees, localBranches] = await Promise.all([
    listWorktreeDbsWithMeta(context.ctx.connector, context.naming),
    listWorktreesWithTokens(context.mainWorktreeRoot),
    listLocalBranches(context.mainWorktreeRoot),
  ]);
  for (const [dbName, worktree] of assignWorktreeDbs(worktrees, dbs, context.naming, localBranches)) {
    if (worktree.branch === branch) {
      return dbName;
    }
  }
  return devDbNameForBranch(branch, context.naming);
}

/**
 * The database this invocation's worktree has (or would get), judged as every command
 * judges it, without writing a token; null in the primary checkout or on a refusal.
 */
async function currentWorktreeDb(
  context: CliContext,
  dbs: Parameters<typeof matchWorktreeDb>[1],
  links: LinkContext
): Promise<string | null> {
  if (context.isPrimaryCheckout) {
    return context.naming.baseDbName;
  }
  try {
    return matchWorktreeDb(await readWorktreeIdentity(context.worktreePath), dbs, links, context.naming).dbName;
  } catch {
    return null;
  }
}

/**
 * `new` — give this worktree its database (idempotent) and write its URL into the
 * env file. `--from <branch>` forks another branch's database instead of the snapshot;
 * `--fresh` refreshes the snapshot from base before cloning it.
 */
export function runNew(globals: Globals, io: Io, opts: { fresh?: boolean; from?: string }): Promise<void> {
  return withTarget(globals, io, async (target) => {
    assertBranchWorktree(target);
    const from = opts.from === undefined ? undefined : await branchDbName(target, opts.from);
    if (from !== undefined && opts.fresh) {
      throw new RefusalError("--fresh refreshes the snapshot, which --from does not clone — pass one or the other");
    }
    let snapshot: SnapshotDataFreshness | null = null;
    if (from !== undefined) {
      await forkWorktreeDb(target.ctx, from, target.dbName);
    } else if ((await readDbMetas(target.ctx.connector, [target.dbName])).has(target.dbName)) {
      if (opts.fresh) {
        throw new RefusalError(`${target.dbName} already exists — \`reset --fresh\` replaces it with a clone of a fresh snapshot`);
      }
    } else {
      snapshot = await prepareSnapshot(target, io, Boolean(opts.fresh));
    }
    const result = await provision(target, false);
    print(
      globals,
      io,
      { ...result, from, snapshot },
      `${result.name} ready${result.envFile ? ` — DATABASE_URL written to ${result.envFile}` : ""}`
    );
  });
}

/** `reset` — destructive: replace this worktree's database with a fresh clone of the snapshot (`--fresh`: refreshed from base first). */
export function runReset(globals: Globals, io: Io, opts: { fresh?: boolean } = {}): Promise<void> {
  return withTarget(globals, io, async (target) => {
    assertBranchWorktree(target);
    if (!(await confirmed(globals, io, `This REPLACES database "${target.dbName}" with a fresh clone — its current data is lost.`))) {
      return;
    }
    const snapshot = await prepareSnapshot(target, io, Boolean(opts.fresh));
    const result = await provision(target, true);
    print(globals, io, { ...result, snapshot }, `${result.name} reset`);
  });
}

/** `rm` — destructive: drop this worktree's database and its checkpoints. */
export function runRm(globals: Globals, io: Io): Promise<void> {
  return withTarget(globals, io, async (target) => {
    if (!(await confirmed(globals, io, `This DROPS database "${target.dbName}" and its checkpoints.`))) {
      return;
    }
    // The database first: its pin guard must refuse before any checkpoint is lost.
    await dropWorktreeDb(target.ctx, target.dbName);
    const checkpoints = await dropCheckpointsOf(target.ctx, target.dbName);
    print(globals, io, { checkpoints, dropped: target.dbName }, `dropped ${target.dbName}`);
  });
}

/** `ls` — every branch database of this project, with where it came from and its checkpoints. */
export async function runLs(globals: Globals, io: Io): Promise<void> {
  const context = await buildContext(globals, progress(io));
  try {
    const [dbs, checkpoints, worktrees, localBranches] = await Promise.all([
      listWorktreeDbsWithMeta(context.ctx.connector, context.naming),
      listCheckpoints(context.ctx.connector, context.naming),
      listWorktreesWithTokens(context.mainWorktreeRoot),
      listLocalBranches(context.mainWorktreeRoot),
    ]);
    const currentDb = await currentWorktreeDb(context, dbs, linkContextOf(worktrees, localBranches));
    const branchByDb = new Map(
      [...assignWorktreeDbs(worktrees, dbs, context.naming, localBranches)].map(([dbName, w]) => [dbName, w.branch])
    );
    const databases = dbs
      .filter((db) => !db.meta.shadowOf)
      .map((db) => ({
        branch: branchByDb.get(db.name) ?? null,
        checkpoints: checkpoints.filter((c) => c.of === db.name).map((c) => c.name),
        clonedAt: db.meta.clonedAt ?? null,
        current: db.name === currentDb,
        from: db.meta.clonedFrom ?? null,
        name: db.name,
        pinned: Boolean(db.meta.protectedAt),
      }));
    const rows = databases.map((db) => [
      `${db.current ? "*" : " "} ${db.name}`,
      db.branch ?? "(no worktree)",
      db.from ?? "-",
      db.checkpoints.join(", ") || "-",
    ]);
    const human =
      databases.length > 0
        ? table([["  NAME", "BRANCH", "FROM", "CHECKPOINTS"], ...rows])
        : "no branch databases yet — run `new` in a worktree";
    print(globals, io, { databases }, human);
  } finally {
    await context.dispose();
  }
}

/** Fill in each worktree database's migration state, judged exactly as the desktop app judges it. */
async function assessBranches(context: CliContext, dbs: TreeDb[]): Promise<void> {
  const { connector, migrations } = context.ctx;
  if (!migrations.guardsPromote) {
    return;
  }
  const [mainOnDisk, origin] = await Promise.all([
    migrations.listOnDiskMigrations(context.mainWorktreeRoot),
    resolveOriginMigrations(migrations, context.mainWorktreeRoot),
  ]);
  await Promise.all(
    dbs.map(async (db) => {
      if (db.role !== "branch" || db.path === null) {
        return;
      }
      const [applied, worktreeOnDisk] = await Promise.all([
        migrations.listAppliedMigrations(connector, db.name, [db.path, context.mainWorktreeRoot]),
        migrations.listOnDiskMigrations(db.path),
      ]);
      // Unreadable history: say nothing rather than guess.
      if (applied !== null) {
        const originMigrations = origin.migrations ?? undefined;
        db.migrations = {
          ...assessMigrationStatus({ applied, dbExists: true, mainOnDisk, originMigrations, worktreeOnDisk }),
          guarded: true,
        };
      }
    })
  );
}

/** Compare the snapshot's applied migrations with base's, as the desktop app does. */
async function assessSnapshot(context: CliContext, dbs: TreeDb[]): Promise<void> {
  const { connector, migrations } = context.ctx;
  const snapshot = dbs.find((db) => db.role === "snapshot");
  if (!(snapshot && migrations.guardsPromote)) {
    return;
  }
  const journal = [context.mainWorktreeRoot];
  const [base, applied] = await Promise.all([
    migrations.listAppliedMigrations(connector, context.naming.baseDbName, journal),
    migrations.listAppliedMigrations(connector, snapshot.name, journal),
  ]);
  if (base !== null && applied !== null) {
    snapshot.snapshotDrift = { ahead: missingFrom(base, applied).length, behind: missingFrom(applied, base).length };
  }
}

export interface LoadedTree {
  /** The database the invoking worktree works on (base in the primary checkout); null on a detached HEAD. */
  currentDb: string | null;
  databases: TreeDb[];
  project: string;
  /** e.g. `localhost:5432  ·  PostgreSQL 18`. */
  server: string;
}

/** Everything `tree` shows: the project's databases, placed and assessed. Shared with the interactive view. */
export async function loadTree(context: CliContext): Promise<LoadedTree> {
  const { connector } = context.ctx;
  const [catalog, checkpoints, worktrees, major, localBranches] = await Promise.all([
    listDatabases(connector, context.naming),
    listCheckpoints(connector, context.naming),
    listWorktreesWithTokens(context.mainWorktreeRoot),
    serverMajorVersion(connector),
    listLocalBranches(context.mainWorktreeRoot),
  ]);
  const rows = catalog.map((db) => ({ meta: parseDbMeta(db.comment), name: db.name, sizeBytes: db.sizeBytes, writes: db.writes }));
  // The primary checkout works on the base database, whatever branch it has checked out.
  const currentDb = await currentWorktreeDb(context, rows, linkContextOf(worktrees, localBranches));
  const databases = buildTree({
    catalog: rows,
    checkpoints: await Promise.all(checkpoints.map(async (c) => ({ ...c, sizeBytes: await databaseSizeBytes(connector, c.dbName) }))),
    currentDb,
    localBranches,
    naming: context.naming,
    worktrees,
  });
  await Promise.all([assessBranches(context, databases), assessSnapshot(context, databases)]);
  const { host, port } = pgConnectionParams(context.connectionStringForDb("postgres"));
  return {
    currentDb,
    databases,
    project: basename(context.mainWorktreeRoot),
    server: `${decodeURIComponent(host)}:${port}${major === null ? "" : `  ·  PostgreSQL ${major}`}`,
  };
}

/** `tree` — every database of this project under the one it came from, and where its worktree is. */
export async function runTree(globals: Globals, io: Io): Promise<void> {
  const context = await buildContext(globals, progress(io));
  try {
    const { currentDb, databases, project, server } = await loadTree(context);
    const human = renderTree(databases, {
      color: io.color,
      columns: io.columns,
      home: homedir(),
      naming: context.naming,
      now: Date.now(),
      project,
      server,
    });
    const missing = currentDb !== null && !databases.some((db) => db.current);
    print(globals, io, { databases }, missing ? `${human}\n\nThis worktree has no database yet — run \`branchkit new\`.` : human);
  } finally {
    await context.dispose();
  }
}

/** `checkpoint save <name>` — save point of this worktree's database (briefly disconnects its clients). */
export function runCheckpointSave(globals: Globals, io: Io, name: string): Promise<void> {
  return withTarget(globals, io, async (target) => {
    const database = await saveCheckpoint(target.ctx, target.dbName, name);
    const checkpoint = slugifyCheckpointName(name);
    print(globals, io, { checkpoint, database, of: target.dbName }, `saved checkpoint "${checkpoint}" of ${target.dbName}`);
  });
}

/** `checkpoint restore <name>` — destructive: roll this worktree's database back, in place. */
export function runCheckpointRestore(globals: Globals, io: Io, name: string): Promise<void> {
  return withTarget(globals, io, async (target) => {
    const checkpoint = slugifyCheckpointName(name);
    const prompt = `This ROLLS BACK database "${target.dbName}" to checkpoint "${checkpoint}" — everything written since is lost.`;
    if (!(await confirmed(globals, io, prompt))) {
      return;
    }
    await restoreCheckpoint(target.ctx, target.dbName, name);
    print(globals, io, { checkpoint, restored: target.dbName }, `restored ${target.dbName} to checkpoint "${checkpoint}"`);
  });
}

/** `checkpoint ls` — this worktree database's checkpoints. */
export function runCheckpointLs(globals: Globals, io: Io): Promise<void> {
  return withTarget(globals, io, async (target) => {
    const checkpoints = await listCheckpoints(target.ctx.connector, target.naming, target.dbName);
    const human =
      checkpoints.length > 0
        ? table([["NAME", "SAVED", "DATABASE"], ...checkpoints.map((c) => [c.name, c.savedAt ?? "-", c.dbName])])
        : `no checkpoints of ${target.dbName}`;
    print(globals, io, { checkpoints, of: target.dbName }, human);
  });
}

/** `checkpoint rm <name>` — destructive: drop one checkpoint. */
export function runCheckpointRm(globals: Globals, io: Io, name: string): Promise<void> {
  return withTarget(globals, io, async (target) => {
    const checkpoint = slugifyCheckpointName(name);
    if (!(await confirmed(globals, io, `This DROPS checkpoint "${checkpoint}" of "${target.dbName}".`))) {
      return;
    }
    await dropCheckpoint(target.ctx, target.dbName, name);
    print(globals, io, { checkpoint, of: target.dbName }, `dropped checkpoint "${checkpoint}" of ${target.dbName}`);
  });
}
