import { describe, expect, it } from "vitest";
import { detectClaude, detectCursor, mergeClaude, mergeCursor } from "./integration-config";
import { claudeCreateCommand, claudeRemoveCommand, cursorSetupCommand } from "./integration-templates";

const SHIM = "/Users/u/.local/bin/pg-worktrees";
const OLD_SHIM = "/old/place/pg-worktrees";

describe("claude — detect", () => {
  it("classifies missing/empty, foreign-only, current, stale, and unparseable content", () => {
    expect(detectClaude(null, SHIM)).toBe("not-configured");
    expect(detectClaude("  ", SHIM)).toBe("not-configured");
    expect(detectClaude(JSON.stringify({ permissions: {} }), SHIM)).toBe("not-configured");
    expect(detectClaude(mergeClaude(null, SHIM), SHIM)).toBe("configured");
    expect(detectClaude(mergeClaude(null, OLD_SHIM), SHIM)).toBe("stale");
    expect(detectClaude("{ not json", SHIM)).toBe("manual");
  });

  it("treats a partial install (create hook only) as stale", () => {
    const partial = JSON.stringify({
      hooks: { WorktreeCreate: [{ hooks: [{ type: "command", command: claudeCreateCommand(SHIM) }] }] },
    });
    expect(detectClaude(partial, SHIM)).toBe("stale");
  });
});

describe("claude — merge", () => {
  it("creates the full structure from nothing", () => {
    const merged = JSON.parse(mergeClaude(null, SHIM));
    expect(merged.hooks.WorktreeCreate).toEqual([{ hooks: [{ type: "command", command: claudeCreateCommand(SHIM) }] }]);
    expect(merged.hooks.WorktreeRemove).toEqual([{ hooks: [{ type: "command", command: claudeRemoveCommand(SHIM) }] }]);
  });

  it("preserves unrelated keys and foreign hooks", () => {
    const existing = JSON.stringify({
      permissions: { allow: ["Bash(ls:*)"] },
      hooks: {
        PostToolUse: [{ matcher: "Edit", hooks: [{ type: "command", command: "biome check" }] }],
        WorktreeCreate: [{ hooks: [{ type: "command", command: "./my-own-setup.sh" }] }],
      },
    });
    const merged = JSON.parse(mergeClaude(existing, SHIM));
    expect(merged.permissions).toEqual({ allow: ["Bash(ls:*)"] });
    expect(merged.hooks.PostToolUse).toHaveLength(1);
    // The foreign WorktreeCreate hook stays; ours is appended alongside it.
    expect(merged.hooks.WorktreeCreate).toHaveLength(2);
    expect(merged.hooks.WorktreeCreate[0].hooks[0].command).toBe("./my-own-setup.sh");
    expect(merged.hooks.WorktreeCreate[1].hooks[0].command).toBe(claudeCreateCommand(SHIM));
  });

  it("replaces a stale command in place instead of duplicating", () => {
    const stale = mergeClaude(null, OLD_SHIM);
    const merged = JSON.parse(mergeClaude(stale, SHIM));
    expect(merged.hooks.WorktreeCreate).toHaveLength(1);
    expect(merged.hooks.WorktreeCreate[0].hooks[0].command).toBe(claudeCreateCommand(SHIM));
    expect(merged.hooks.WorktreeRemove[0].hooks[0].command).toBe(claudeRemoveCommand(SHIM));
  });

  it("is idempotent", () => {
    const once = mergeClaude(null, SHIM);
    expect(mergeClaude(once, SHIM)).toBe(once);
  });

  it("throws (manual) on unparseable or malformed shapes", () => {
    expect(() => mergeClaude("{ not json", SHIM)).toThrow(/not valid JSON/);
    expect(() => mergeClaude(JSON.stringify({ hooks: "nope" }), SHIM)).toThrow(/non-object "hooks"/);
    expect(() => mergeClaude(JSON.stringify({ hooks: { WorktreeCreate: "nope" } }), SHIM)).toThrow(/non-array/);
  });
});

describe("cursor — detect", () => {
  it("classifies missing, foreign-only, current, stale, script-path, and unparseable content", () => {
    expect(detectCursor(null, SHIM)).toBe("not-configured");
    expect(detectCursor(JSON.stringify({ "setup-worktree": ["npm ci"] }), SHIM)).toBe("not-configured");
    expect(detectCursor(mergeCursor(null, SHIM), SHIM)).toBe("configured");
    expect(detectCursor(mergeCursor(null, OLD_SHIM), SHIM)).toBe("stale");
    expect(detectCursor(JSON.stringify({ "setup-worktree": "./setup.sh" }), SHIM)).toBe("manual");
    expect(detectCursor("[]", SHIM)).toBe("manual");
  });

  it("finds our command in the platform-specific keys too", () => {
    const unix = JSON.stringify({ "setup-worktree-unix": [cursorSetupCommand(SHIM)] });
    expect(detectCursor(unix, SHIM)).toBe("configured");
  });
});

describe("cursor — merge", () => {
  it("creates the array from nothing and appends after existing commands", () => {
    expect(JSON.parse(mergeCursor(null, SHIM))).toEqual({ "setup-worktree": [cursorSetupCommand(SHIM)] });
    const existing = JSON.stringify({ "setup-worktree": ["npm ci", "cp $ROOT_WORKTREE_PATH/.env .env"] });
    expect(JSON.parse(mergeCursor(existing, SHIM))["setup-worktree"]).toEqual([
      "npm ci",
      "cp $ROOT_WORKTREE_PATH/.env .env",
      cursorSetupCommand(SHIM),
    ]);
  });

  it("replaces a stale command in place, wherever it lives", () => {
    const stale = JSON.stringify({ "setup-worktree-unix": ["npm ci", cursorSetupCommand(OLD_SHIM)] });
    const merged = JSON.parse(mergeCursor(stale, SHIM));
    expect(merged["setup-worktree-unix"]).toEqual(["npm ci", cursorSetupCommand(SHIM)]);
    expect(merged["setup-worktree"]).toBeUndefined();
  });

  it("is idempotent", () => {
    const once = mergeCursor(null, SHIM);
    expect(mergeCursor(once, SHIM)).toBe(once);
  });

  it("refuses the script-path form and invalid JSON", () => {
    expect(() => mergeCursor(JSON.stringify({ "setup-worktree": "./setup.sh" }), SHIM)).toThrow(/script-path form/);
    expect(() => mergeCursor("{ nope", SHIM)).toThrow(/not valid JSON/);
  });
});
