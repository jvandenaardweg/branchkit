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
 * - Codex: `.codex/hooks.json` uses Claude's three-level shape but only
 *   `SessionStart` is useful (no matcher — fire on every source, incl. resume);
 *   the hook gets JSON on stdin (`session_id`, `cwd`, …), runs with the session
 *   cwd as working directory (which can be any SUBDIRECTORY of a checkout), and
 *   its STDOUT becomes model context — our command keeps stdout empty. There are
 *   NO worktree/removal events (orphan sweep is the backstop, like Cursor), and
 *   Codex asks the user to trust the hook once via /hooks (hash-based).
 *
 * Commands embed the shim path as an UNEXPANDED `$HOME/...` reference: hook
 * commands run through a shell, so it resolves per user — the config file stays
 * portable across machines when committed (an expanded absolute path would break
 * every teammate's worktree creation and ping-pong on each "Update"). PATH is
 * still not relied on (GUI-spawned hook shells have unreliable PATHs).
 */

export type IntegrationTool = "claude" | "codex" | "cursor";

export const INTEGRATION_TOOLS: readonly IntegrationTool[] = ["claude", "cursor", "codex"];

/**
 * Whether a hook command is one the desktop app wrote. The app's CLI was called plain
 * `branchkit` before that name went to the standalone CLI (apps/cli), so both names count,
 * but only with the desktop CLI's own hook verbs: a hook running the standalone CLI is the user's.
 */
export function isOurCommand(command: string): boolean {
  return /branchkit(-desktop)?["']?\s+(claude-create|claude-remove|codex-setup|ensure|removed)\b/.test(command);
}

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
  codex: {
    tool: "codex",
    label: "Codex",
    description: "Provisions the database branch when Codex starts a session in a branchkit-managed worktree (SessionStart hook).",
    relativePath: ".codex/hooks.json",
    docsUrl: "https://developers.openai.com/codex/hooks",
  },
};

export function templateFor(tool: IntegrationTool): IntegrationTemplate {
  return TEMPLATES[tool];
}

/** Where the app installs the shim, relative to any user's home (see cli-install-model). */
export const PORTABLE_SHIM = '"$HOME/.local/bin/branchkit-desktop"';

export const CLAUDE_CREATE_COMMAND = `${PORTABLE_SHIM} claude-create`;

export const CLAUDE_REMOVE_COMMAND = `${PORTABLE_SHIM} claude-remove`;

export const CURSOR_SETUP_COMMAND = `${PORTABLE_SHIM} ensure --worktree "$(pwd)"`;

export const CODEX_SETUP_COMMAND = `${PORTABLE_SHIM} codex-setup`;
