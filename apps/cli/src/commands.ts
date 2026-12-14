/**
 * The standalone CLI's verbs. Each targets the database of ONE worktree (cwd, or
 * `--worktree`), named by @branchkit/core from that worktree's branch — this
 * module only orchestrates core operations and prints the result.
 *
 * stdout carries the result (one JSON object with --json); progress goes to stderr.
 */
import { RefusalError } from "@branchkit/core/errors";
import { DEFAULT_INJECTION } from "@branchkit/core/injection-settings";
import type { OnEvent } from "@branchkit/core/pg-ports";
import { devDbNameForBranch, slugifyCheckpointName } from "@branchkit/core/worktree-naming";
import {
  dropCheckpoint,
  dropCheckpointsOf,
  dropWorktreeDb,
  forkWorktreeDb,
  listCheckpoints,
  listWorktreeDbsWithMeta,
  restoreCheckpoint,
  saveCheckpoint,
} from "@branchkit/core/worktree-ops";
import { provisionWorktreeDb } from "@branchkit/core/worktree-provision";
import { getBranchForPath, listWorktrees } from "@branchkit/node/git";
import { resolveWorktreeDbName } from "@branchkit/node/worktree-db-name";

import { buildContext, type CliContext } from "./context";

export interface Io {
  /** Ask a yes/no question; refuses (throws) when there is no terminal to ask on. */
  confirm(prompt: string): Promise<boolean>;
  err(line: string): void;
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
    await fn({ ...context, dbName: await resolveWorktreeDbName(context.worktreePath, context.naming) });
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

async function provision(target: Target, destructive: boolean): Promise<{ envFile: string | null; name: string; url: string }> {
  const outcome = await provisionWorktreeDb(target.ctx, target.dbName, {
    connectionStringForDb: target.connectionStringForDb,
    destructive,
    injection: DEFAULT_INJECTION,
    shadowDb: false,
    worktreePath: target.worktreePath,
  });
  return { envFile: outcome.wroteFile ?? null, name: target.dbName, url: outcome.connectionString };
}

/**
 * `new` — give this worktree its database (idempotent) and write its URL into the
 * env file. `--from <branch>` forks another branch's database instead of the snapshot.
 */
export function runNew(globals: Globals, io: Io, opts: { from?: string }): Promise<void> {
  return withTarget(globals, io, async (target) => {
    assertBranchWorktree(target);
    const from = opts.from === undefined ? undefined : devDbNameForBranch(opts.from, target.naming);
    if (from !== undefined) {
      await forkWorktreeDb(target.ctx, from, target.dbName);
    }
    const result = await provision(target, false);
    print(globals, io, { ...result, from }, `${result.name} ready${result.envFile ? ` — DATABASE_URL written to ${result.envFile}` : ""}`);
  });
}

/** `reset` — destructive: replace this worktree's database with a fresh clone of the snapshot. */
export function runReset(globals: Globals, io: Io): Promise<void> {
  return withTarget(globals, io, async (target) => {
    assertBranchWorktree(target);
    if (!(await confirmed(globals, io, `This REPLACES database "${target.dbName}" with a fresh clone — its current data is lost.`))) {
      return;
    }
    const result = await provision(target, true);
    print(globals, io, result, `${result.name} reset`);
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
    const [dbs, checkpoints, worktrees, branch] = await Promise.all([
      listWorktreeDbsWithMeta(context.ctx.connector, context.naming),
      listCheckpoints(context.ctx.connector, context.naming),
      listWorktrees(context.mainWorktreeRoot),
      // Listing needs no branch of its own: a detached HEAD just has no current database.
      getBranchForPath(context.worktreePath),
    ]);
    const currentDb = branch === null ? null : devDbNameForBranch(branch, context.naming);
    const branchByDb = new Map(
      worktrees.flatMap((w) => (w.branch ? [[devDbNameForBranch(w.branch, context.naming), w.branch] as const] : []))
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
