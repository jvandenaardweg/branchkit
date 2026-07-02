/**
 * CLI command implementations. Destructive surface is deliberately tiny: `ensure`
 * and `removed` (plus their Claude Code stdin wrappers) — create/drop/promote stay
 * in the app. Every dependency with side effects is injectable for tests.
 */
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { promisify } from "node:util";
import type { PgConnector } from "@pg-worktrees/core/pg-ports";
import { devDbNameForBranch, type NamingConfig } from "@pg-worktrees/core/worktree-naming";
import {
  type DbMeta,
  dropWorktreeDb,
  listWorktreeDbs,
  markWorktreeRemoved,
  readDbMeta,
  type WorktreeOpsContext,
} from "@pg-worktrees/core/worktree-ops";
import { type ProvisionOutcome, type ProvisionRequest, provisionWorktreeDb } from "@pg-worktrees/core/worktree-provision";
import { getBranchForPath } from "../main/git";
import { mergeClaude, mergeCursor } from "../main/integration-config";
import { PORTABLE_SHIM } from "../main/integration-templates";
import { buildCliContext, type CliContext } from "./context";

const execFileAsync = promisify(execFile);

export type Print = (line: string) => void;

export interface CommandDeps {
  buildCliContext(startDir: string, urlFlag?: string): Promise<CliContext>;
  dropWorktreeDb(ctx: WorktreeOpsContext, dbName: string): Promise<void>;
  getBranchForPath(worktreePath: string): Promise<string>;
  /** Raw `git <args>` returning stdout (worktree add / porcelain list). */
  git(args: string[]): Promise<string>;
  listWorktreeDbs(connector: PgConnector, naming: NamingConfig): Promise<string[]>;
  markWorktreeRemoved(ctx: WorktreeOpsContext, dbName: string): Promise<void>;
  pathExists(path: string): boolean;
  provisionWorktreeDb(ctx: WorktreeOpsContext, dbName: string, req: ProvisionRequest): Promise<ProvisionOutcome>;
  readDbMeta(connector: PgConnector, dbName: string): Promise<DbMeta>;
}

export const DEFAULT_DEPS: CommandDeps = {
  buildCliContext,
  dropWorktreeDb,
  getBranchForPath,
  git: async (args) => (await execFileAsync("git", args)).stdout,
  listWorktreeDbs,
  markWorktreeRemoved,
  pathExists: existsSync,
  provisionWorktreeDb,
  readDbMeta,
};

function note(message: string): void {
  process.stderr.write(`${message}\n`);
}

async function branchOrThrow(deps: CommandDeps, worktreePath: string): Promise<string> {
  const branch = await deps.getBranchForPath(worktreePath);
  if (branch === "HEAD") {
    throw new Error(`worktree at ${worktreePath} is in detached HEAD state — cannot derive a database name`);
  }
  return branch;
}

export interface EnsureArgs {
  json: boolean;
  url?: string;
  worktree: string;
}

/** Idempotent provisioning of the worktree's database (+ env, + optional shadow). */
export async function runEnsure(args: EnsureArgs, deps: CommandDeps = DEFAULT_DEPS, print: Print = console.log): Promise<ProvisionOutcome> {
  const worktree = resolve(args.worktree);
  const cli = await deps.buildCliContext(worktree, args.url);
  const branch = await branchOrThrow(deps, worktree);
  const dbName = devDbNameForBranch(branch, cli.entry.naming);
  const outcome = await deps.provisionWorktreeDb(cli.ctx, dbName, {
    connectionStringForDb: cli.connectionStringForDb,
    destructive: false,
    injection: cli.entry.injection,
    shadowDb: cli.entry.provisioning.shadowDb,
    worktreePath: worktree,
  });
  if (args.json) {
    print(JSON.stringify(outcome));
  } else {
    print(`database: ${outcome.dbName}`);
    if (outcome.wroteFile) {
      print(`env: ${outcome.wroteFile}`);
    }
  }
  return outcome;
}

export interface RemovedArgs {
  repo?: string;
  url?: string;
  worktree: string;
}

/** Parsed `git worktree list --porcelain` entries (incl. prunable ones — a gone dir still has a record). */
async function worktreeRecords(deps: CommandDeps, repo: string): Promise<Array<{ branch: string | null; path: string }>> {
  const stdout = await deps.git(["-C", repo, "worktree", "list", "--porcelain"]);
  const records: Array<{ branch: string | null; path: string }> = [];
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
 * Handle a removed worktree per the project's policy: `autoDrop` drops the DB,
 * otherwise the DB is kept and marked `worktreeRemovedAt` for a confident drop
 * from the app. Guards mirror the app's drop surfaces: a database a SURVIVING
 * branch still claims (slug collision) is left untouched entirely, the drop is
 * provenance-gated to databases this tool cloned (the settings checkbox's exact
 * promise), and pinned databases are kept. Unresolvable situations are notes,
 * not errors — the app's orphan sweep is the backstop.
 */
export async function runRemoved(args: RemovedArgs, deps: CommandDeps = DEFAULT_DEPS): Promise<void> {
  const worktree = resolve(args.worktree);
  const worktreeExists = deps.pathExists(worktree);
  const startDir = worktreeExists ? worktree : args.repo ? resolve(args.repo) : null;
  if (!startDir) {
    note(`worktree ${worktree} no longer exists and no --repo was given — leaving cleanup to the app's orphan sweep`);
    return;
  }

  const cli = await deps.buildCliContext(startDir, args.url);
  const records = await worktreeRecords(deps, startDir);
  const branch = worktreeExists ? await branchOrThrow(deps, worktree) : (records.find((r) => r.path === worktree)?.branch ?? null);
  if (!branch) {
    note(`could not resolve the branch for ${worktree} — leaving cleanup to the app's orphan sweep`);
    return;
  }

  const dbName = devDbNameForBranch(branch, cli.entry.naming);
  const claimedBySurvivor = records.some(
    (r) => r.path !== worktree && r.branch !== null && devDbNameForBranch(r.branch, cli.entry.naming) === dbName
  );
  if (claimedBySurvivor) {
    note(`${dbName} is still claimed by a live worktree branch (slug collision) — leaving it untouched`);
    return;
  }

  if (cli.entry.provisioning.autoDrop) {
    const meta = await deps.readDbMeta(cli.ctx.connector, dbName);
    if (meta.protectedAt) {
      note(`${dbName} is protected — keeping it and marking the worktree as removed`);
      await deps.markWorktreeRemoved(cli.ctx, dbName);
      return;
    }
    if (!meta.clonedAt) {
      note(`${dbName} was not cloned by pg-worktrees — keeping it and marking the worktree as removed`);
      await deps.markWorktreeRemoved(cli.ctx, dbName);
      return;
    }
    await deps.dropWorktreeDb(cli.ctx, dbName);
  } else {
    await deps.markWorktreeRemoved(cli.ctx, dbName);
  }
}

export interface ListArgs {
  json: boolean;
  repo?: string;
  url?: string;
  worktree?: string;
}

export async function runList(args: ListArgs, deps: CommandDeps = DEFAULT_DEPS, print: Print = console.log): Promise<void> {
  const startDir = resolve(args.repo ?? args.worktree ?? process.cwd());
  const cli = await deps.buildCliContext(startDir, args.url);
  const names = await deps.listWorktreeDbs(cli.ctx.connector, cli.entry.naming);
  const rows = await Promise.all(
    names.map(async (name) => {
      const meta = await deps.readDbMeta(cli.ctx.connector, name);
      return { name, meta };
    })
  );
  if (args.json) {
    print(JSON.stringify(rows));
    return;
  }
  for (const { name, meta } of rows) {
    const tags = [
      meta.shadowOf ? `shadow of ${meta.shadowOf}` : null,
      meta.protectedAt ? "protected" : null,
      meta.worktreeRemovedAt ? "worktree removed" : null,
    ].filter(Boolean);
    print(tags.length ? `${name}  (${tags.join(", ")})` : name);
  }
}

// ---------------------------------------------------------------------------
// Claude Code hook wrappers (JSON on stdin; see code.claude.com/docs/en/hooks)
// ---------------------------------------------------------------------------

interface WorktreeCreatePayload {
  worktree_request?: { base_path?: string; isolation_name?: string };
}

interface WorktreeRemovePayload {
  worktree_path?: string;
}

function parsePayload<T>(stdin: string): T {
  try {
    return JSON.parse(stdin) as T;
  } catch {
    throw new Error("expected a JSON payload on stdin (this command is meant to run as a Claude Code hook)");
  }
}

/**
 * Where claude-create puts worktrees: a sibling of the repo, one dir per
 * isolation name. The name arrives on hook stdin (untrusted), so the resolved
 * directory must land INSIDE the worktrees parent — `..`, `.`, or an absolute
 * name would otherwise escape it (git would reject the branch name later, but
 * traversal safety must not be an incidental property of a downstream command).
 */
export function worktreeDirFor(basePath: string, isolationName: string): string {
  const parent = join(dirname(resolve(basePath)), `${basename(resolve(basePath))}-worktrees`);
  const dir = resolve(parent, isolationName.replace(/\//g, "-"));
  if (dirname(dir) !== parent || dir === parent) {
    throw new Error(`invalid isolation name "${isolationName}" — resolves outside the worktrees directory`);
  }
  return dir;
}

/**
 * Claude Code `WorktreeCreate` hook body: this REPLACES git's default worktree
 * creation, so it must run `git worktree add` itself and echo the new path as the
 * ONLY stdout line. A DB provisioning failure is non-fatal by design — a broken
 * database must never strand a created worktree or block the agent from coding.
 * Only a git failure (nothing was created) may make the hook exit non-zero.
 */
export async function runClaudeCreate(stdin: string, deps: CommandDeps = DEFAULT_DEPS, print: Print = console.log): Promise<void> {
  const payload = parsePayload<WorktreeCreatePayload>(stdin);
  const basePath = payload.worktree_request?.base_path;
  const name = payload.worktree_request?.isolation_name;
  if (!basePath || !name) {
    throw new Error("WorktreeCreate payload is missing worktree_request.base_path / isolation_name");
  }

  const dir = worktreeDirFor(basePath, name);
  const branchExists = await deps
    .git(["-C", basePath, "rev-parse", "--verify", "--quiet", `refs/heads/${name}`])
    .then(() => true)
    .catch(() => false);
  const addArgs = branchExists ? ["worktree", "add", dir, name] : ["worktree", "add", "-b", name, dir];
  const gitOutput = await deps.git(["-C", basePath, ...addArgs]);
  if (gitOutput.trim()) {
    note(gitOutput.trim());
  }

  try {
    await runEnsure({ worktree: dir, json: false }, deps, note);
  } catch (error) {
    note(`warning: worktree created but database provisioning failed: ${error instanceof Error ? error.message : String(error)}`);
  }

  print(dir);
}

/** Claude Code `WorktreeRemove` hook body. Never fails — exit codes are ignored anyway. */
export async function runClaudeRemove(stdin: string, deps: CommandDeps = DEFAULT_DEPS): Promise<void> {
  try {
    const payload = parsePayload<WorktreeRemovePayload>(stdin);
    if (!payload.worktree_path) {
      note("WorktreeRemove payload has no worktree_path — nothing to do");
      return;
    }
    await runRemoved({ worktree: payload.worktree_path }, deps);
  } catch (error) {
    note(`warning: ${error instanceof Error ? error.message : String(error)}`);
  }
}

// ---------------------------------------------------------------------------
// Hook config snippets
// ---------------------------------------------------------------------------

/**
 * The claude/cursor snippets are the app's own merge output on an empty file, so
 * a followed snippet is byte-identical to what the Integrations UI writes — and
 * therefore always detects as "configured" (integration-config matches exactly).
 */
export function hookSnippet(tool: string): string {
  switch (tool) {
    case "claude":
      return `Merge into .claude/settings.json:\n${mergeClaude(null).trimEnd()}`;
    case "cursor":
      return `Merge into .cursor/worktrees.json (runs inside the new worktree):\n${mergeCursor(null).trimEnd()}`;
    case "conductor":
      return [
        "Merge into .conductor/settings.toml:",
        "[scripts]",
        `setup = '${PORTABLE_SHIM} ensure --worktree "$CONDUCTOR_WORKSPACE_PATH"'`,
        `archive = '${PORTABLE_SHIM} removed --worktree "$CONDUCTOR_WORKSPACE_PATH"'`,
      ].join("\n");
    default:
      throw new Error(`unknown tool "${tool}" — expected claude, cursor, or conductor`);
  }
}
