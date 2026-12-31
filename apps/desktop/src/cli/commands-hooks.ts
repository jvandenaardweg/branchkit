/**
 * Agent-hook wrappers: Claude Code WorktreeCreate/WorktreeRemove, Codex
 * SessionStart, and the per-tool hook config snippets. Hook stdin is untrusted
 * input, and (except a git failure in claude-create) NOTHING here may fail the
 * agent session — failures degrade to stderr notes.
 */
import { basename, dirname, join, resolve } from "node:path";

import { RefusalError } from "@branchkit/core/errors";
import { mergeClaude, mergeCodex, mergeCursor } from "@branchkit/node/integration-config";
import { PORTABLE_SHIM } from "@branchkit/node/integration-templates";

import { provision, runEnsure, runRemoved } from "./commands";
import {
  type CommandDeps,
  contextFor,
  DEFAULT_DEPS,
  note,
  type Print,
  resolveTargetDb,
  type WorktreeRecord,
  worktreeRecords,
} from "./commands-base";
import { safeRealpath } from "./config";
import type { CliContext } from "./context";
import { HOOK_TOOLS_LABEL, type HookTool, isHookTool } from "./hook-tools";
import { errorMessage } from "./output";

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
    // oxlint-disable-next-line branchkit/no-json-cast -- each hook checks the fields that it takes
    return JSON.parse(stdin) as T;
  } catch (error) {
    throw new Error("expected a JSON payload on stdin (this command is meant to run as a Claude Code hook)", { cause: error });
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

  const addArgs = branchExists ? ["worktree", "add", "--", dir, name] : ["worktree", "add", "-b", name, "--", dir];
  const gitOutput = await deps.git(["-C", basePath, ...addArgs]);

  if (gitOutput.trim()) {
    note(gitOutput.trim());
  }

  try {
    // The branch is the isolation name we just created — no git lookup needed.
    await runEnsure({ branch: name, json: false, worktree: dir }, deps, note);
  } catch (error) {
    note(`warning: worktree created but database provisioning failed: ${errorMessage(error)}`);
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
    note(`warning: ${errorMessage(error)}`);
  }
}

// ---------------------------------------------------------------------------
// Codex hook wrapper (JSON on stdin; see developers.openai.com/codex/hooks)
// ---------------------------------------------------------------------------

interface CodexSessionStartPayload {
  cwd?: unknown;
}

/** Tolerant parse — a malformed payload degrades to the cwd fallback instead of breaking the session. */
function parseCodexPayload(stdin: string): CodexSessionStartPayload {
  try {
    const parsed: unknown = JSON.parse(stdin);

    return typeof parsed === "object" && parsed !== null ? (parsed as CodexSessionStartPayload) : {};
  } catch {
    return {};
  }
}

/**
 * Codex `SessionStart` hook body. Codex fires it for EVERY session — the primary
 * checkout, its own detached-HEAD managed worktrees, repos branchkit doesn't
 * manage — its stdout becomes model context, and a non-zero exit surfaces inside
 * the session. So: stdout stays empty and NOTHING here may fail the session —
 * every non-provisionable target and even a genuine provisioning failure is a
 * stderr note + exit 0 (matching claude-create's "a broken database must never
 * block the agent" stance). Codex runs hooks with the session cwd as working
 * directory, so `process.cwd()` is the correct payload fallback — but that cwd
 * can be any SUBDIRECTORY of a checkout, so it is normalized to the worktree
 * root before the primary-checkout comparison and provisioning (the env file
 * must land at the root, and a subdir of the primary must still count as the
 * primary). The context (connection, adapters) is only built once the target is
 * known to be a provisionable non-primary worktree.
 */
export async function runCodexSetup(stdin: string, deps: CommandDeps = DEFAULT_DEPS): Promise<void> {
  const payload = parseCodexPayload(stdin);
  const cwd = resolve(typeof payload.cwd === "string" && payload.cwd !== "" ? payload.cwd : process.cwd());

  let worktree: string;

  try {
    worktree = resolve((await deps.git(["-C", cwd, "rev-parse", "--show-toplevel"])).trim());
  } catch {
    note(`${cwd} is not inside a git worktree — skipping database provisioning`);

    return;
  }

  // One porcelain listing answers both questions: the primary checkout (its
  // first block — never give the primary a worktree DB, it runs on base) and
  // this worktree's branch (worktree is a root, so its record is present).
  let records: WorktreeRecord[];

  try {
    records = await worktreeRecords(deps, worktree);

    if (records.length === 0) {
      throw new Error("empty worktree list");
    }
  } catch {
    note(`could not resolve the primary checkout for ${worktree} — skipping database provisioning`);

    return;
  }

  const mainRoot = records[0].path;

  if (safeRealpath(worktree) === safeRealpath(mainRoot)) {
    note("this is the primary checkout — leaving the base database alone");

    return;
  }

  // Attached worktrees carry their branch in the listing; only a detached (or
  // unlisted) one falls back to asking git directly.
  const branch =
    records.find((r) => safeRealpath(r.path) === safeRealpath(worktree))?.branch ??
    (await deps.getBranchForPath(worktree).catch(() => null));

  if (branch === null) {
    note(
      `${worktree} is in detached HEAD state — no branch to derive a database name from; skipping (run "branchkit-desktop ensure --worktree" after checking out a branch to provision manually)`
    );

    return;
  }

  let cli: CliContext;

  try {
    cli = await contextFor(deps, worktree, mainRoot);
  } catch (error) {
    note(`not a branchkit-managed project (${errorMessage(error)}) — skipping database provisioning`);

    return;
  }

  try {
    await provision({ worktree, json: false }, deps, note, {
      target: { cli, worktree, ...(await resolveTargetDb(deps, cli, worktree, branch)) },
    });
  } catch (error) {
    note(`warning: database provisioning failed: ${errorMessage(error)}`);
  }
}

// ---------------------------------------------------------------------------
// Hook config snippets
// ---------------------------------------------------------------------------

/**
 * The claude/codex/cursor snippets are the app's own merge output on an empty
 * file, so a followed snippet is byte-identical to what the Integrations UI
 * writes — and therefore always detects as "configured" (integration-config
 * matches exactly).
 */
const HOOK_SNIPPETS: Record<HookTool, () => string> = {
  claude: () => `Merge into .claude/settings.json:\n${mergeClaude(null).trimEnd()}`,
  codex: () => `Merge into .codex/hooks.json (trust it once via /hooks in Codex):\n${mergeCodex(null).trimEnd()}`,
  cursor: () => `Merge into .cursor/worktrees.json (runs inside the new worktree):\n${mergeCursor(null).trimEnd()}`,
  conductor: () =>
    [
      "Merge into .conductor/settings.toml:",
      "[scripts]",
      `setup = '${PORTABLE_SHIM} ensure --worktree "$CONDUCTOR_WORKSPACE_PATH"'`,
      `archive = '${PORTABLE_SHIM} removed --worktree "$CONDUCTOR_WORKSPACE_PATH"'`,
    ].join("\n"),
};

export function hookSnippet(tool: string): string {
  if (!isHookTool(tool)) {
    throw new RefusalError(`unknown tool "${tool}" — expected ${HOOK_TOOLS_LABEL}`, { code: "USAGE" });
  }

  return HOOK_SNIPPETS[tool]();
}
