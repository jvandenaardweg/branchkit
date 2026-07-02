/**
 * The ONE module holding every third-party hook constant: file paths, event
 * names, and command builders. Detection, preview, apply, and tests all import
 * from here so they can never disagree about what "configured" means.
 *
 * Hook schemas verified against vendor docs 2026-07 (Claude Code hooks reference;
 * Cursor worktrees docs). Re-verify here first if an integration stops working:
 * - Claude Code: `WorktreeCreate` REPLACES worktree creation (hook must run
 *   `git worktree add` + echo the path — our `claude-create` command does);
 *   `WorktreeRemove` fires at teardown, cannot block.
 * - Cursor: only `setup-worktree[-unix|-windows]` exists (array of commands or a
 *   script path), runs INSIDE the new worktree; there is NO removal hook.
 *
 * Commands embed the shim path as an UNEXPANDED `$HOME/...` reference: hook
 * commands run through a shell, so it resolves per user — the config file stays
 * portable across machines when committed (an expanded absolute path would break
 * every teammate's worktree creation and ping-pong on each "Update"). PATH is
 * still not relied on (GUI-spawned hook shells have unreliable PATHs).
 */

import type { IntegrationTool } from "../shared/api";

export type { IntegrationTool };

export const INTEGRATION_TOOLS: readonly IntegrationTool[] = ["claude", "cursor"];

/** Substring marking a command as ours during detection. */
export const COMMAND_MARKER = "pg-worktrees";

export interface IntegrationTemplate {
  description: string;
  docsUrl: string;
  label: string;
  /** Config file, relative to the repo root (fixed constant — never renderer-supplied). */
  relativePath: string;
  tool: IntegrationTool;
}

const TEMPLATES: Record<IntegrationTool, IntegrationTemplate> = {
  claude: {
    tool: "claude",
    label: "Claude Code",
    description: "Creates the database branch when Claude Code creates a worktree; marks it when the worktree is removed.",
    relativePath: ".claude/settings.json",
    docsUrl: "https://code.claude.com/docs/en/hooks",
  },
  cursor: {
    tool: "cursor",
    label: "Cursor",
    description: "Provisions the database branch in Cursor's worktree setup step (Agents window / parallel agents).",
    relativePath: ".cursor/worktrees.json",
    docsUrl: "https://cursor.com/docs/configuration/worktrees",
  },
};

export function templateFor(tool: IntegrationTool): IntegrationTemplate {
  return TEMPLATES[tool];
}

/** Where the app installs the shim, relative to any user's home (see cli-install-model). */
export const PORTABLE_SHIM = '"$HOME/.local/bin/pg-worktrees"';

export const CLAUDE_CREATE_COMMAND = `${PORTABLE_SHIM} claude-create`;

export const CLAUDE_REMOVE_COMMAND = `${PORTABLE_SHIM} claude-remove`;

export const CURSOR_SETUP_COMMAND = `${PORTABLE_SHIM} ensure --worktree "$(pwd)"`;
