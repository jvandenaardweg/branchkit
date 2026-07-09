import { describe, expect, it } from "vitest";

import { detectClaude, detectCursor, mergeClaude, mergeCursor, removeClaude, removeCursor } from "./integration-config";
import { CLAUDE_CREATE_COMMAND, CLAUDE_REMOVE_COMMAND, CURSOR_SETUP_COMMAND, PORTABLE_SHIM } from "./integration-templates";

/** A config written by an older build that baked the user's absolute shim path. */
const STALE_CLAUDE = JSON.stringify({
  hooks: {
    WorktreeCreate: [{ hooks: [{ type: "command", command: '"/Users/old/.local/bin/pg-worktrees" claude-create' }] }],
    WorktreeRemove: [{ hooks: [{ type: "command", command: '"/Users/old/.local/bin/pg-worktrees" claude-remove' }] }],
  },
});

describe("templates", () => {
  it("commands embed the portable, unexpanded $HOME shim reference", () => {
    for (const command of [CLAUDE_CREATE_COMMAND, CLAUDE_REMOVE_COMMAND, CURSOR_SETUP_COMMAND]) {
      expect(command).toContain(PORTABLE_SHIM);
      expect(command).toContain("$HOME");
      expect(command).not.toContain("/Users/");
    }
  });
});

describe("claude — detect", () => {
  it("classifies missing/empty, foreign-only, current, stale, and unparseable content", () => {
    expect(detectClaude(null)).toBe("not-configured");
    expect(detectClaude("  ")).toBe("not-configured");
    expect(detectClaude(JSON.stringify({ permissions: {} }))).toBe("not-configured");
    expect(detectClaude(mergeClaude(null))).toBe("configured");
    expect(detectClaude(STALE_CLAUDE)).toBe("stale");
    expect(detectClaude("{ not json")).toBe("manual");
  });

  it("treats a partial install (create hook only) as stale", () => {
    const partial = JSON.stringify({
      hooks: { WorktreeCreate: [{ hooks: [{ type: "command", command: CLAUDE_CREATE_COMMAND }] }] },
    });
    expect(detectClaude(partial)).toBe("stale");
  });

  it("skips matcher entries whose hooks field is not an array", () => {
    // entry.hooks is not an array → no command surfaces → nothing of ours found.
    const content = JSON.stringify({ hooks: { WorktreeCreate: [{ hooks: "nope" }] } });
    expect(detectClaude(content)).toBe("not-configured");
  });

  it("ignores hook items whose command is not a string", () => {
    const content = JSON.stringify({ hooks: { WorktreeCreate: [{ hooks: [{ type: "command" }] }] } });
    expect(detectClaude(content)).toBe("not-configured");
  });
});

describe("claude — merge", () => {
  it("creates the full structure from nothing", () => {
    const merged = JSON.parse(mergeClaude(null));
    expect(merged.hooks.WorktreeCreate).toEqual([{ hooks: [{ type: "command", command: CLAUDE_CREATE_COMMAND }] }]);
    expect(merged.hooks.WorktreeRemove).toEqual([{ hooks: [{ type: "command", command: CLAUDE_REMOVE_COMMAND }] }]);
  });

  it("preserves unrelated keys and hooks on other events", () => {
    const existing = JSON.stringify({
      permissions: { allow: ["Bash(ls:*)"] },
      hooks: {
        PostToolUse: [{ matcher: "Edit", hooks: [{ type: "command", command: "biome check" }] }],
      },
    });
    const merged = JSON.parse(mergeClaude(existing));
    expect(merged.permissions).toEqual({ allow: ["Bash(ls:*)"] });
    expect(merged.hooks.PostToolUse).toHaveLength(1);
    expect(merged.hooks.WorktreeCreate[0].hooks[0].command).toBe(CLAUDE_CREATE_COMMAND);
  });

  it("refuses a foreign WorktreeCreate hook (two creation-replacing hooks would conflict)", () => {
    const foreign = JSON.stringify({
      hooks: { WorktreeCreate: [{ hooks: [{ type: "command", command: "./my-own-setup.sh" }] }] },
    });
    expect(detectClaude(foreign)).toBe("manual");
    expect(() => mergeClaude(foreign)).toThrow(/already has a WorktreeCreate hook/);
  });

  it("replaces a stale command in place instead of duplicating", () => {
    const merged = JSON.parse(mergeClaude(STALE_CLAUDE));
    expect(merged.hooks.WorktreeCreate).toHaveLength(1);
    expect(merged.hooks.WorktreeCreate[0].hooks[0].command).toBe(CLAUDE_CREATE_COMMAND);
    expect(merged.hooks.WorktreeRemove[0].hooks[0].command).toBe(CLAUDE_REMOVE_COMMAND);
  });

  it("is idempotent", () => {
    const once = mergeClaude(null);
    expect(mergeClaude(once)).toBe(once);
  });

  it("skips matcher entries whose hooks field is not an array while replacing our stale command", () => {
    const content = JSON.stringify({
      hooks: {
        WorktreeCreate: [{ hooks: "nope" }, { hooks: [{ type: "command", command: '"/old/.local/bin/pg-worktrees" claude-create' }] }],
        WorktreeRemove: [{ hooks: [{ type: "command", command: '"/old/.local/bin/pg-worktrees" claude-remove' }] }],
      },
    });
    const merged = JSON.parse(mergeClaude(content));
    expect(merged.hooks.WorktreeCreate[0]).toEqual({ hooks: "nope" });
    expect(merged.hooks.WorktreeCreate[1].hooks[0].command).toBe(CLAUDE_CREATE_COMMAND);
    expect(merged.hooks.WorktreeRemove[0].hooks[0].command).toBe(CLAUDE_REMOVE_COMMAND);
  });

  it("throws (manual) on unparseable or malformed shapes", () => {
    expect(() => mergeClaude("{ not json")).toThrow(/not valid JSON/);
    expect(() => mergeClaude(JSON.stringify({ hooks: "nope" }))).toThrow(/non-object "hooks"/);
    expect(() => mergeClaude(JSON.stringify({ hooks: { WorktreeCreate: "nope" } }))).toThrow(/non-array/);
  });
});

describe("cursor — detect", () => {
  it("classifies missing, foreign-only, current, stale, script-path, and unparseable content", () => {
    expect(detectCursor(null)).toBe("not-configured");
    expect(detectCursor(JSON.stringify({ "setup-worktree": ["npm ci"] }))).toBe("not-configured");
    expect(detectCursor(mergeCursor(null))).toBe("configured");
    expect(detectCursor(JSON.stringify({ "setup-worktree": ['"/Users/old/.local/bin/pg-worktrees" ensure'] }))).toBe("stale");
    expect(detectCursor(JSON.stringify({ "setup-worktree": "./setup.sh" }))).toBe("manual");
    expect(detectCursor("[]")).toBe("manual");
  });

  it("finds our command in the platform-specific keys too", () => {
    const unix = JSON.stringify({ "setup-worktree-unix": [CURSOR_SETUP_COMMAND] });
    expect(detectCursor(unix)).toBe("configured");
  });
});

describe("cursor — merge", () => {
  it("creates the array from nothing and appends after existing commands", () => {
    expect(JSON.parse(mergeCursor(null))).toEqual({ "setup-worktree": [CURSOR_SETUP_COMMAND] });
    const existing = JSON.stringify({ "setup-worktree": ["npm ci", "cp $ROOT_WORKTREE_PATH/.env .env"] });
    expect(JSON.parse(mergeCursor(existing))["setup-worktree"]).toEqual([
      "npm ci",
      "cp $ROOT_WORKTREE_PATH/.env .env",
      CURSOR_SETUP_COMMAND,
    ]);
  });

  it("replaces a stale command in place, wherever it lives", () => {
    const stale = JSON.stringify({ "setup-worktree-unix": ["npm ci", '"/Users/old/.local/bin/pg-worktrees" ensure'] });
    const merged = JSON.parse(mergeCursor(stale));
    expect(merged["setup-worktree-unix"]).toEqual(["npm ci", CURSOR_SETUP_COMMAND]);
    expect(merged["setup-worktree"]).toBeUndefined();
  });

  it("is idempotent", () => {
    const once = mergeCursor(null);
    expect(mergeCursor(once)).toBe(once);
  });

  it("refuses the script-path form and invalid JSON", () => {
    expect(() => mergeCursor(JSON.stringify({ "setup-worktree": "./setup.sh" }))).toThrow(/script-path form/);
    expect(() => mergeCursor("{ nope")).toThrow(/not valid JSON/);
  });
});

describe("claude — remove", () => {
  it("undoes a merge exactly, leaving foreign keys and hooks intact", () => {
    const foreign = {
      permissions: { allow: ["Bash"] },
      hooks: { PostToolUse: [{ hooks: [{ type: "command", command: "eslint --fix" }] }] },
    };
    const merged = mergeClaude(JSON.stringify(foreign));
    expect(JSON.parse(removeClaude(merged))).toEqual(foreign);
    expect(detectClaude(removeClaude(merged))).toBe("not-configured");
  });

  it("removes stale (old shim path) commands too", () => {
    const removed = JSON.parse(removeClaude(STALE_CLAUDE));
    expect(removed.hooks).toBeUndefined();
  });

  it("keeps foreign commands that share our matcher entry", () => {
    const content = JSON.stringify({
      hooks: {
        WorktreeCreate: [
          {
            hooks: [
              { type: "command", command: CLAUDE_CREATE_COMMAND },
              { type: "command", command: "echo hi" },
            ],
          },
        ],
        WorktreeRemove: [{ hooks: [{ type: "command", command: CLAUDE_REMOVE_COMMAND }] }],
      },
    });
    const removed = JSON.parse(removeClaude(content));
    expect(removed.hooks.WorktreeCreate).toEqual([{ hooks: [{ type: "command", command: "echo hi" }] }]);
    expect(removed.hooks.WorktreeRemove).toBeUndefined();
  });

  it("is a no-op on content without our commands, and rejects invalid JSON", () => {
    const untouched = JSON.stringify({ hooks: { WorktreeCreate: "nope" } }, null, 2);
    expect(removeClaude(untouched)).toBe(`${untouched}\n`);
    expect(removeClaude(null)).toBe("{}\n");
    expect(() => removeClaude("{ nope")).toThrow(/not valid JSON/);
  });
});

describe("cursor — remove", () => {
  it("undoes a merge exactly, keeping foreign commands and dropping emptied keys", () => {
    const existing = JSON.stringify({ "setup-worktree": ["npm ci"] });
    const removed = JSON.parse(removeCursor(mergeCursor(existing)));
    expect(removed).toEqual({ "setup-worktree": ["npm ci"] });
    expect(JSON.parse(removeCursor(mergeCursor(null)))).toEqual({});
  });

  it("removes stale commands wherever they live and leaves the script-path form alone", () => {
    const stale = JSON.stringify({ "setup-worktree-unix": ['"/Users/old/.local/bin/pg-worktrees" ensure'] });
    expect(JSON.parse(removeCursor(stale))).toEqual({});
    const script = JSON.stringify({ "setup-worktree": "./setup.sh" }, null, 2);
    expect(removeCursor(script)).toBe(`${script}\n`);
    expect(() => removeCursor("{ nope")).toThrow(/not valid JSON/);
  });
});
