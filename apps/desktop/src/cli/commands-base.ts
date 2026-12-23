/**
 * Shared foundation for the CLI command modules: the injectable process-boundary
 * deps (`CommandDeps` / `DEFAULT_DEPS`), worktree/branch resolution over one
 * `git worktree list --porcelain` parse, and the destructive-op confirm gate.
 * Command bodies live in ./commands (worktree-targeted), ./commands-server
 * (project-targeted), and ./commands-hooks (agent-hook wrappers).
 */
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { promisify } from "node:util";

import type { MigrationAdapter } from "@branchkit/core/adapters/adapter";
import { RefusalError } from "@branchkit/core/errors";
import type { OnEvent } from "@branchkit/core/pg-ports";
import type { WorktreeLink } from "@branchkit/core/worktree-link";
import { listWorktreeDbsWithMeta } from "@branchkit/core/worktree-ops";
import { fetchOrigin, type FetchOriginResult, getBranchForPath } from "@branchkit/node/git";
import { leftOverDbs } from "@branchkit/node/left-over";
import { type OriginMigrations, resolveOriginMigrations } from "@branchkit/node/origin-migrations";
import { availablePgMajorsAt } from "@branchkit/node/pg-tool-runner";
import { detachedHeadError, resolveWorktreeBranch } from "@branchkit/node/worktree-db-name";
import { linkedDbFor, type WorktreeLinkState, worktreeLinkState } from "@branchkit/node/worktree-link";

import { safeRealpath } from "./config";
import { buildCliContext, type CliContext } from "./context";
import { confirmDestructive } from "./output";
import { pgRootDirForCli } from "./pg-root";

const execFileAsync = promisify(execFile);

export type Print = (line: string) => void;

/**
 * Only the true process boundaries are injectable (tests hand in a FakePg-backed
 * context and a scripted git) — the core DB operations run for real, so tests
 * prove behavior (pins respected, provenance honored) rather than argument mapping.
 */
export interface CommandDeps {
  buildCliContext(startDir: string, urlFlag?: string, onEvent?: OnEvent, precomputed?: { mainWorktreeRoot?: string }): Promise<CliContext>;
  /** Destructive-op gate: true = proceed, false = user declined (command aborts quietly). */
  confirm(prompt: string, yes: boolean): Promise<boolean>;
  /** `--fetch`: foreground `git fetch origin` (interactive on a TTY; non-interactive + bounded off one); failure is a hard exit 1. */
  fetchOrigin(repoDir: string): Promise<FetchOriginResult>;
  getBranchForPath(worktreePath: string): Promise<string | null>;
  /** Raw `git <args>` returning stdout (worktree add / porcelain list). */
  git(args: string[]): Promise<string>;
  /** Which databases no worktree uses: null for one that is left over for certain, else why that can't be said. */
  leftOver: typeof leftOverDbs;
  /**
   * The worktree's link identity (writing its token when it has none — the primary
   * checkout gets none) and the tokens of the repo's live worktrees.
   */
  linkState(worktreePath: string): Promise<WorktreeLinkState>;
  /** Whether stdin is a TTY — i.e. a human can answer a prompt. */
  isInteractive(): boolean;
  pathExists(path: string): boolean;
  /** Whether the app-bundled pg_dump/pg_restore are present for this install. */
  pgToolsAvailable(): boolean;
  /** Entire stdin as a string (the Claude Code / Codex hook payloads arrive there). */
  readStdin(): Promise<string>;
  /** Origin default-branch migration state (best-effort, all-null on failure) for status + the promote guard. */
  resolveOriginMigrations(adapter: MigrationAdapter, mainWorktreePath: string): Promise<OriginMigrations>;
}

/** Concatenate a stream to a string (stdin for the hook commands; injectable in tests). */
export async function readStream(stream: AsyncIterable<string | Buffer>): Promise<string> {
  let data = "";
  for await (const chunk of stream) {
    data += chunk;
  }
  return data;
}

/** Bounds an off-TTY `--fetch` — in a script/CI, git could otherwise hang forever on a credential helper waiting for input nobody will type. */
const FETCH_TIMEOUT_MS = 120_000;

export const DEFAULT_DEPS: CommandDeps = {
  buildCliContext,
  confirm: confirmDestructive,
  // On a TTY the fetch stays fully interactive (git may prompt — this is the escape
  // hatch for repos the app's never-prompting background fetch can't refresh);
  // off a TTY prompts are suppressed and the fetch is time-bounded instead.
  fetchOrigin: (repoDir) =>
    process.stdin.isTTY ? fetchOrigin(repoDir) : fetchOrigin(repoDir, { nonInteractive: true, timeoutMs: FETCH_TIMEOUT_MS }),
  getBranchForPath,
  git: async (args) => (await execFileAsync("git", args)).stdout,
  isInteractive: () => Boolean(process.stdin.isTTY),
  leftOver: leftOverDbs,
  linkState: worktreeLinkState,
  pathExists: existsSync,
  pgToolsAvailable: () => availablePgMajorsAt(pgRootDirForCli()).length > 0,
  readStdin: () => readStream(process.stdin),
  resolveOriginMigrations,
};

/**
 * Fail a dump/restore-based command (refresh, backup, promote) up front — before
 * anything is dropped or cloned — when the bundled pg tools are absent. Template
 * clone commands (ensure/create/drop/sweep/backup restore) skip this check: they need
 * the tools only when ensure/create must first rebuild a missing or drifted snapshot,
 * and then fail at that step instead.
 */
export function assertPgToolsAvailable(deps: CommandDeps, command: string): void {
  if (!deps.pgToolsAvailable()) {
    throw new RefusalError(
      `${command} needs the app's bundled Postgres tools, which weren't found\n` +
        `  try: install the Branchkit app and re-run "Install command-line tool" in Settings\n` +
        "       (or set BRANCHKIT_PG_DIR to a directory containing pg_dump/pg_restore)"
    );
  }
}

/** Stderr note — progress/advisory text that must never pollute stdout (data/JSON). */
export function note(message: string): void {
  process.stderr.write(`${message}\n`);
}

/**
 * Destructive gate: notes "aborted." on stderr and returns false when declined, so
 * every command aborts with the same copy and stdout stays data-only under --json.
 */
export async function confirmOrAbort(deps: CommandDeps, prompt: string, yes: boolean): Promise<boolean> {
  if (await deps.confirm(prompt, yes)) {
    return true;
  }
  note("aborted.");
  return false;
}

/** One `git worktree list --porcelain` entry; `branch` is null for a detached HEAD. */
export interface WorktreeRecord {
  branch: string | null;
  path: string;
}

/** Parsed `git worktree list --porcelain` entries (incl. prunable ones — a gone dir still has a record). */
export async function worktreeRecords(deps: CommandDeps, repo: string): Promise<WorktreeRecord[]> {
  const stdout = await deps.git(["-C", repo, "worktree", "list", "--porcelain"]);
  const records: WorktreeRecord[] = [];
  for (const rawLine of stdout.split("\n")) {
    const line = rawLine.trim();
    if (line.startsWith("worktree ")) {
      records.push({ branch: null, path: resolve(line.slice("worktree ".length)) });
    } else if (line.startsWith("branch ") && records.length > 0) {
      records[records.length - 1].branch = line.slice("branch ".length).replace("refs/heads/", "");
    }
  }
  return records;
}

/**
 * One `git worktree list --porcelain` parse per run: the primary checkout is the
 * first record, and every worktree's branch rides along — so worktree commands
 * don't spawn a second git process (`rev-parse`) for data the listing already
 * carries. A git failure falls back to an empty layout: buildCliContext then
 * resolves the root itself and surfaces its usual error.
 */
export async function resolveWorktreeLayout(
  deps: CommandDeps,
  startDir: string
): Promise<{ mainRoot: string | null; records: WorktreeRecord[] }> {
  const records = await worktreeRecords(deps, startDir).catch(() => []);
  return { mainRoot: records[0]?.path ?? null, records };
}

/**
 * The target worktree's branch, from the porcelain layout when it lists the
 * path (a record without a branch IS a detached HEAD), falling back to git
 * when it doesn't — the target can be a SUBDIRECTORY of a worktree, which the
 * root-only porcelain listing never matches.
 */
export async function resolveBranch(deps: CommandDeps, layout: { records: WorktreeRecord[] }, worktree: string): Promise<string> {
  const record = layout.records.find((r) => safeRealpath(r.path) === safeRealpath(worktree));
  if (!record) {
    return resolveWorktreeBranch(worktree, deps.getBranchForPath);
  }
  if (record.branch === null) {
    throw detachedHeadError(worktree);
  }
  return record.branch;
}

/** Output + connection args every command takes (`--json`, `--url`, the progress renderer). */
export interface CommandArgs {
  json: boolean;
  onEvent?: OnEvent;
  url?: string;
}

/** Args shared by every worktree-targeted command. */
export interface WorktreeCommandArgs extends CommandArgs {
  /** Branch override (detached HEAD / slug collisions); defaults to the worktree's branch. */
  branch?: string;
  /** Defaults to the current directory, so `cd <worktree> && branchkit-desktop <cmd>` works. */
  worktree?: string;
}

/**
 * The run's cli context, handing in the primary root a porcelain listing already
 * found (null/undefined: the context resolves it via git itself).
 */
export function contextFor(
  deps: CommandDeps,
  startDir: string,
  mainRoot: string | null | undefined,
  args: Pick<CommandArgs, "onEvent" | "url"> = {}
): Promise<CliContext> {
  return deps.buildCliContext(startDir, args.url, args.onEvent, mainRoot ? { mainWorktreeRoot: mainRoot } : undefined);
}

/** Resolve the target worktree, its cli context, and its database name. */
export async function worktreeTarget(
  args: WorktreeCommandArgs,
  deps: CommandDeps
): Promise<{ branch: string; cli: CliContext; dbName: string; link: WorktreeLink | null; worktree: string }> {
  const worktree = resolve(args.worktree ?? process.cwd());
  const layout = await resolveWorktreeLayout(deps, worktree);
  const cli = await contextFor(deps, worktree, layout.mainRoot, args);
  const branch = args.branch ?? (await resolveBranch(deps, layout, worktree));
  return { branch, cli, ...(await resolveTargetDb(deps, cli, worktree, branch, args.branch)), worktree };
}

/**
 * The worktree's database — the one linked to it (so a renamed branch keeps its
 * database), else the name its branch derives — and the link to record on it, exactly
 * as the standalone CLI resolves it (core's matchWorktreeDb). `override` is `--branch`.
 */
export async function resolveTargetDb(
  deps: CommandDeps,
  cli: CliContext,
  worktree: string,
  branch: string,
  override?: string
): Promise<{ dbName: string; link: WorktreeLink | null }> {
  const [state, dbs] = await Promise.all([deps.linkState(worktree), listWorktreeDbsWithMeta(cli.ctx.connector, cli.entry.naming)]);
  const { dbName, link } = linkedDbFor(state, dbs, branch, cli.entry.naming, override);
  return { dbName, link };
}
