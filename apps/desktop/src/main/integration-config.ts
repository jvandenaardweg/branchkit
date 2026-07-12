/**
 * Pure detection + non-destructive merging of our hook entries into third-party
 * config files, operating on content STRINGS only (FS wiring in integrations.ts).
 *
 * Merge strategy per file:
 * - `.claude/settings.json`: append our matcher entry to hooks.WorktreeCreate /
 *   hooks.WorktreeRemove (creating the arrays), or replace an existing
 *   branchkit command in place (stale shim path). All other keys/hooks are
 *   preserved verbatim (JSON.parse/stringify keeps insertion order).
 * - `.cursor/worktrees.json`: append to the `setup-worktree` command array (or
 *   replace our stale command wherever it lives, incl. -unix/-windows). A string
 *   value (script-path form) cannot be merged safely → "manual".
 * - `.codex/hooks.json`: append our matcher entry to hooks.SessionStart (creating
 *   the array), or replace an existing branchkit command in place. SessionStart
 *   hooks compose, so foreign hooks are never a conflict (unlike Claude's
 *   WorktreeCreate) — they're preserved verbatim.
 *
 * States: configured (our current commands present) · stale (our command present
 * but wrong shim path / partial) · not-configured · manual (unparseable or a
 * shape we refuse to rewrite — the UI shows a copyable snippet instead).
 */
import {
  CLAUDE_CREATE_COMMAND,
  CLAUDE_REMOVE_COMMAND,
  CODEX_SETUP_COMMAND,
  COMMAND_MARKER,
  CURSOR_SETUP_COMMAND,
  type IntegrationTool,
} from "./integration-templates";

export type IntegrationState = "configured" | "manual" | "not-configured" | "stale";

type Json = Record<string, unknown>;

function parseObject(content: string): Json | null {
  try {
    const parsed = JSON.parse(content);
    return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed) ? (parsed as Json) : null;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Claude Code — .claude/settings.json
// ---------------------------------------------------------------------------

const CLAUDE_EVENTS = ["WorktreeCreate", "WorktreeRemove"] as const;
type ClaudeEvent = (typeof CLAUDE_EVENTS)[number];

// Claude Code and Codex share the same three-level hooks shape (event → matcher
// entries → hook items), so the scan helpers below serve both sections.
interface HookItem {
  command?: unknown;
  type?: unknown;
}

interface MatcherEntry {
  hooks?: unknown;
}

function hookCommandsIn(settings: Json, event: string): string[] {
  const hooks = settings.hooks as Json | undefined;
  const entries = hooks?.[event];
  if (!Array.isArray(entries)) {
    return [];
  }
  return entries.flatMap((entry: MatcherEntry) => {
    if (!Array.isArray(entry?.hooks)) {
      return [];
    }
    return entry.hooks.flatMap((item: HookItem) => (typeof item?.command === "string" ? [item.command] : []));
  });
}

function claudeCommandFor(event: ClaudeEvent): string {
  return event === "WorktreeCreate" ? CLAUDE_CREATE_COMMAND : CLAUDE_REMOVE_COMMAND;
}

export function detectClaude(content: string | null): IntegrationState {
  if (content === null || content.trim() === "") {
    return "not-configured";
  }
  const settings = parseObject(content);
  if (!settings) {
    return "manual";
  }
  const ours = CLAUDE_EVENTS.map((event) => hookCommandsIn(settings, event).filter((cmd) => cmd.includes(COMMAND_MARKER)));
  if (ours.every((commands) => commands.length === 0)) {
    // A foreign WorktreeCreate hook REPLACES worktree creation — adding ours
    // alongside it means two competing `git worktree add`s. Hands off.
    return hookCommandsIn(settings, "WorktreeCreate").length > 0 ? "manual" : "not-configured";
  }
  const current = CLAUDE_EVENTS.every((event, i) => ours[i].includes(claudeCommandFor(event)));
  return current ? "configured" : "stale";
}

/** Post-merge content. Throws for shapes detectClaude classifies as "manual". */
export function mergeClaude(content: string | null): string {
  const settings = content === null || content.trim() === "" ? {} : parseObject(content);
  if (!settings) {
    throw new Error(".claude/settings.json is not valid JSON — fix it by hand, then retry");
  }
  settings.hooks ??= {};
  const hooks = settings.hooks as Json;
  if (typeof hooks !== "object" || Array.isArray(hooks)) {
    throw new Error('.claude/settings.json has a non-object "hooks" key — fix it by hand, then retry');
  }
  for (const event of CLAUDE_EVENTS) {
    const command = claudeCommandFor(event);
    hooks[event] ??= [];
    const entries = hooks[event] as unknown;
    if (!Array.isArray(entries)) {
      throw new Error(`.claude/settings.json has a non-array hooks.${event} — fix it by hand, then retry`);
    }
    let replaced = false;
    for (const entry of entries as MatcherEntry[]) {
      if (!Array.isArray(entry?.hooks)) {
        continue;
      }
      for (const item of entry.hooks as HookItem[]) {
        if (typeof item?.command === "string" && item.command.includes(COMMAND_MARKER)) {
          item.command = command;
          replaced = true;
        }
      }
    }
    if (!replaced) {
      if (event === "WorktreeCreate" && hookCommandsIn(settings, event).length > 0) {
        throw new Error(
          ".claude/settings.json already has a WorktreeCreate hook — it replaces worktree creation, so two would conflict. Merge by hand."
        );
      }
      entries.push({ hooks: [{ type: "command", command }] });
    }
  }
  return `${JSON.stringify(settings, null, 2)}\n`;
}

/**
 * Post-removal content: strips every command of ours (marker match, so stale
 * paths go too) and prunes the now-empty entries/arrays/`hooks` key it leaves
 * behind; everything foreign stays verbatim. Throws only for unparseable JSON.
 */
export function removeClaude(content: string | null): string {
  const settings = content === null || content.trim() === "" ? {} : parseObject(content);
  if (!settings) {
    throw new Error(".claude/settings.json is not valid JSON — fix it by hand, then retry");
  }
  const hooks = settings.hooks as Json | undefined;
  if (hooks && typeof hooks === "object" && !Array.isArray(hooks)) {
    for (const event of CLAUDE_EVENTS) {
      const entries = hooks[event];
      if (!Array.isArray(entries)) {
        continue;
      }
      const kept = entries.filter((entry: MatcherEntry) => {
        if (!Array.isArray(entry?.hooks)) {
          return true;
        }
        const remaining = entry.hooks.filter(
          (item: HookItem) => !(typeof item?.command === "string" && item.command.includes(COMMAND_MARKER))
        );
        entry.hooks = remaining;
        return remaining.length > 0;
      });
      // Emptied keys are set to undefined instead of deleted (lint: no-dynamic-delete);
      // JSON.stringify below omits them, which is all this string-in/string-out code needs.
      hooks[event] = kept.length > 0 ? kept : undefined;
    }
    if (Object.values(hooks).every((value) => value === undefined)) {
      settings.hooks = undefined;
    }
  }
  return `${JSON.stringify(settings, null, 2)}\n`;
}

// ---------------------------------------------------------------------------
// Cursor — .cursor/worktrees.json
// ---------------------------------------------------------------------------

const CURSOR_KEYS = ["setup-worktree", "setup-worktree-unix", "setup-worktree-windows"] as const;

export function detectCursor(content: string | null): IntegrationState {
  if (content === null || content.trim() === "") {
    return "not-configured";
  }
  const config = parseObject(content);
  if (!config) {
    return "manual";
  }
  const commands = CURSOR_KEYS.flatMap((key) => {
    const value = config[key];
    return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
  });
  const ours = commands.filter((cmd) => cmd.includes(COMMAND_MARKER));
  if (ours.length === 0) {
    // Nothing of ours anywhere; if the key we'd write to is a script-path string,
    // we can't append a command — the user manages that script by hand.
    return typeof config["setup-worktree"] === "string" ? "manual" : "not-configured";
  }
  return ours.includes(CURSOR_SETUP_COMMAND) ? "configured" : "stale";
}

/** Post-merge content. Throws for shapes detectCursor classifies as "manual". */
export function mergeCursor(content: string | null): string {
  const config = content === null || content.trim() === "" ? {} : parseObject(content);
  if (!config) {
    throw new Error(".cursor/worktrees.json is not valid JSON — fix it by hand, then retry");
  }
  const command = CURSOR_SETUP_COMMAND;
  let replaced = false;
  for (const key of CURSOR_KEYS) {
    const value = config[key];
    if (Array.isArray(value)) {
      for (let i = 0; i < value.length; i++) {
        if (typeof value[i] === "string" && (value[i] as string).includes(COMMAND_MARKER)) {
          value[i] = command;
          replaced = true;
        }
      }
    }
  }
  if (!replaced) {
    const existing = config["setup-worktree"];
    if (typeof existing === "string") {
      throw new Error('.cursor/worktrees.json uses the script-path form of "setup-worktree" — add the command to your script instead');
    }
    config["setup-worktree"] = [...(Array.isArray(existing) ? existing : []), command];
  }
  return `${JSON.stringify(config, null, 2)}\n`;
}

/**
 * Post-removal content: strips our commands (marker match) from the setup
 * arrays, dropping arrays that become empty. A script-path `setup-worktree`
 * can't contain our command, so it passes through untouched. Throws only for
 * unparseable JSON.
 */
export function removeCursor(content: string | null): string {
  const config = content === null || content.trim() === "" ? {} : parseObject(content);
  if (!config) {
    throw new Error(".cursor/worktrees.json is not valid JSON — fix it by hand, then retry");
  }
  for (const key of CURSOR_KEYS) {
    const value = config[key];
    if (!Array.isArray(value)) {
      continue;
    }
    const kept = value.filter((item) => !(typeof item === "string" && item.includes(COMMAND_MARKER)));
    // undefined instead of delete (lint: no-dynamic-delete) — JSON.stringify omits it.
    config[key] = kept.length > 0 ? kept : undefined;
  }
  return `${JSON.stringify(config, null, 2)}\n`;
}

// ---------------------------------------------------------------------------
// Codex — .codex/hooks.json
// ---------------------------------------------------------------------------

const CODEX_EVENT = "SessionStart";

export function detectCodex(content: string | null): IntegrationState {
  if (content === null || content.trim() === "") {
    return "not-configured";
  }
  const config = parseObject(content);
  if (!config) {
    return "manual";
  }
  const ours = hookCommandsIn(config, CODEX_EVENT).filter((cmd) => cmd.includes(COMMAND_MARKER));
  if (ours.length === 0) {
    // SessionStart hooks compose (all matching hooks run), so foreign hooks are
    // never a conflict — unlike Claude's WorktreeCreate.
    return "not-configured";
  }
  return ours.includes(CODEX_SETUP_COMMAND) ? "configured" : "stale";
}

/** Post-merge content. Throws for shapes detectCodex classifies as "manual". */
export function mergeCodex(content: string | null): string {
  const config = content === null || content.trim() === "" ? {} : parseObject(content);
  if (!config) {
    throw new Error(".codex/hooks.json is not valid JSON — fix it by hand, then retry");
  }
  config.hooks ??= {};
  const hooks = config.hooks as Json;
  if (typeof hooks !== "object" || Array.isArray(hooks)) {
    throw new Error('.codex/hooks.json has a non-object "hooks" key — fix it by hand, then retry');
  }
  hooks[CODEX_EVENT] ??= [];
  const entries = hooks[CODEX_EVENT] as unknown;
  if (!Array.isArray(entries)) {
    throw new Error(`.codex/hooks.json has a non-array hooks.${CODEX_EVENT} — fix it by hand, then retry`);
  }
  let replaced = false;
  for (const entry of entries as MatcherEntry[]) {
    if (!Array.isArray(entry?.hooks)) {
      continue;
    }
    for (const item of entry.hooks as HookItem[]) {
      if (typeof item?.command === "string" && item.command.includes(COMMAND_MARKER)) {
        // Repair in place, preserving the user's matcher grouping.
        item.command = CODEX_SETUP_COMMAND;
        replaced = true;
      }
    }
  }
  if (!replaced) {
    entries.push({ matcher: "startup", hooks: [{ type: "command", command: CODEX_SETUP_COMMAND }] });
  }
  return `${JSON.stringify(config, null, 2)}\n`;
}

/**
 * Post-removal content: strips every command of ours (marker match, so stale
 * paths go too) and prunes the now-empty entries/arrays/`hooks` key it leaves
 * behind; everything foreign stays verbatim. Throws only for unparseable JSON.
 */
export function removeCodex(content: string | null): string {
  const config = content === null || content.trim() === "" ? {} : parseObject(content);
  if (!config) {
    throw new Error(".codex/hooks.json is not valid JSON — fix it by hand, then retry");
  }
  const hooks = config.hooks as Json | undefined;
  if (hooks && typeof hooks === "object" && !Array.isArray(hooks)) {
    const entries = hooks[CODEX_EVENT];
    if (Array.isArray(entries)) {
      const kept = entries.filter((entry: MatcherEntry) => {
        if (!Array.isArray(entry?.hooks)) {
          return true;
        }
        const remaining = entry.hooks.filter(
          (item: HookItem) => !(typeof item?.command === "string" && item.command.includes(COMMAND_MARKER))
        );
        entry.hooks = remaining;
        return remaining.length > 0;
      });
      // undefined instead of delete (lint: no-dynamic-delete) — JSON.stringify omits it.
      hooks[CODEX_EVENT] = kept.length > 0 ? kept : undefined;
    }
    if (Object.values(hooks).every((value) => value === undefined)) {
      config.hooks = undefined;
    }
  }
  return `${JSON.stringify(config, null, 2)}\n`;
}

// ---------------------------------------------------------------------------
// Generic dispatch
// ---------------------------------------------------------------------------

const DETECTORS: Record<IntegrationTool, (content: string | null) => IntegrationState> = {
  claude: detectClaude,
  codex: detectCodex,
  cursor: detectCursor,
};

const MERGERS: Record<IntegrationTool, (content: string | null) => string> = {
  claude: mergeClaude,
  codex: mergeCodex,
  cursor: mergeCursor,
};

const REMOVERS: Record<IntegrationTool, (content: string | null) => string> = {
  claude: removeClaude,
  codex: removeCodex,
  cursor: removeCursor,
};

export function detectIntegration(tool: IntegrationTool, content: string | null): IntegrationState {
  return DETECTORS[tool](content);
}

export function mergeIntegration(tool: IntegrationTool, content: string | null): string {
  return MERGERS[tool](content);
}

export function removeIntegration(tool: IntegrationTool, content: string | null): string {
  return REMOVERS[tool](content);
}
