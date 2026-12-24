import { describe, expect, it } from "vitest";

import {
  detectClaude,
  detectCodex,
  detectCursor,
  detectIntegration,
  mergeClaude,
  mergeCodex,
  mergeCursor,
  mergeIntegration,
  removeClaude,
  removeCodex,
  removeCursor,
  removeIntegration,
} from "./integration-config";
import {
  CLAUDE_CREATE_COMMAND,
  CLAUDE_REMOVE_COMMAND,
  CODEX_SETUP_COMMAND,
  CURSOR_SETUP_COMMAND,
  INTEGRATION_TOOLS,
  isOurCommand,
  PORTABLE_SHIM,
  templateFor,
} from "./integration-templates";

/** A config written by an older build that baked the user's absolute shim path. */
const STALE_CLAUDE = JSON.stringify({
  hooks: {
    WorktreeCreate: [{ hooks: [{ type: "command", command: '"/Users/old/.local/bin/branchkit" claude-create' }] }],
    WorktreeRemove: [{ hooks: [{ type: "command", command: '"/Users/old/.local/bin/branchkit" claude-remove' }] }],
  },
});

const STALE_CODEX = JSON.stringify({
  hooks: {
    SessionStart: [{ matcher: "startup", hooks: [{ type: "command", command: '"/Users/old/.local/bin/branchkit" codex-setup' }] }],
  },
});

describe("templates", () => {
  it("commands embed the portable, unexpanded $HOME shim reference", () => {
    for (const command of [CLAUDE_CREATE_COMMAND, CLAUDE_REMOVE_COMMAND, CODEX_SETUP_COMMAND, CURSOR_SETUP_COMMAND]) {
      expect(command).toContain(PORTABLE_SHIM);
      expect(command).toContain("$HOME");
      expect(command).not.toContain("/Users/");
    }
  });
});

describe.each(INTEGRATION_TOOLS)("the integration of %s", (tool) => {
  it("is found once it was added, and is gone when it was removed, with what else is there left as it was", () => {
    const others = JSON.stringify({ hooks: { Stop: [{ hooks: [{ command: "say done", type: "command" }] }] }, version: 1 });
    for (const content of [null, "", others]) {
      expect(detectIntegration(tool, content)).toBe("not-configured");
      const merged = mergeIntegration(tool, content);
      expect(detectIntegration(tool, merged)).toBe("configured");
      expect(JSON.parse(removeIntegration(tool, merged))).toEqual(JSON.parse(content || "{}"));
    }
  });

  it("leaves a file alone that is no JSON object, or holds something it doesn't know", () => {
    for (const content of ["[]", "null", "1", "{ nope"]) {
      expect(detectIntegration(tool, content)).toBe("manual");
      expect(() => mergeIntegration(tool, content)).toThrow(`${templateFor(tool).relativePath} is not valid JSON`);
      expect(() => removeIntegration(tool, content)).toThrow(`${templateFor(tool).relativePath} is not valid JSON`);
    }
    const events = ["WorktreeCreate", "SessionStart"];
    const odd = [null, {}, { hooks: "nope" }, { hooks: [null, { command: 1 }, { type: "prompt" }] }];
    const strange = { hooks: Object.fromEntries(events.map((event) => [event, odd])), "setup-worktree": [null, 1] };
    const merged = mergeIntegration(tool, JSON.stringify(strange));
    expect(detectIntegration(tool, merged)).toBe("configured");
    expect(JSON.parse(removeIntegration(tool, merged))).toEqual(strange);
  });
});

describe("isOurCommand", () => {
  it("knows the commands the app wrote, under both names, and no other", () => {
    for (const command of [
      CLAUDE_CREATE_COMMAND,
      CLAUDE_REMOVE_COMMAND,
      CODEX_SETUP_COMMAND,
      CURSOR_SETUP_COMMAND,
      "branchkit ensure",
      "'/opt/branchkit-desktop'  removed --yes",
    ]) {
      expect(isOurCommand(command)).toBe(true);
    }
    for (const command of ["branchkit new", "branchkit ensured", "branchkit-desktop-ensure", "ensure branchkit", "npm run ensure"]) {
      expect(isOurCommand(command)).toBe(false);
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
        WorktreeCreate: [{ hooks: "nope" }, { hooks: [{ type: "command", command: '"/old/.local/bin/branchkit" claude-create' }] }],
        WorktreeRemove: [{ hooks: [{ type: "command", command: '"/old/.local/bin/branchkit" claude-remove' }] }],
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
    expect(detectCursor(JSON.stringify({ "setup-worktree": ['"/Users/old/.local/bin/branchkit" ensure'] }))).toBe("stale");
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
    const stale = JSON.stringify({ "setup-worktree-unix": ["npm ci", '"/Users/old/.local/bin/branchkit" ensure'] });
    const merged = JSON.parse(mergeCursor(stale));
    expect(merged["setup-worktree-unix"]).toEqual(["npm ci", CURSOR_SETUP_COMMAND]);
    expect(merged["setup-worktree"]).toBeUndefined();
  });

  it("leaves a command of the standalone CLI alone", () => {
    const standalone = '"$HOME/.local/bin/branchkit" new --json';
    const merged = mergeCursor(JSON.stringify({ "setup-worktree": [standalone] }));
    expect(JSON.parse(merged)["setup-worktree"]).toEqual([standalone, CURSOR_SETUP_COMMAND]);
    expect(JSON.parse(removeCursor(merged) ?? "{}")["setup-worktree"]).toEqual([standalone]);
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
    const stale = JSON.stringify({ "setup-worktree-unix": ['"/Users/old/.local/bin/branchkit" ensure'] });
    expect(JSON.parse(removeCursor(stale))).toEqual({});
    const script = JSON.stringify({ "setup-worktree": "./setup.sh" }, null, 2);
    expect(removeCursor(script)).toBe(`${script}\n`);
    expect(() => removeCursor("{ nope")).toThrow(/not valid JSON/);
  });
});

describe("codex — detect", () => {
  it("classifies missing/empty, foreign-only, current, stale, and unparseable content", () => {
    expect(detectCodex(null)).toBe("not-configured");
    expect(detectCodex("  ")).toBe("not-configured");
    expect(detectCodex(mergeCodex(null))).toBe("configured");
    expect(detectCodex(STALE_CODEX)).toBe("stale");
    expect(detectCodex("{ not json")).toBe("manual");
    expect(detectCodex("[]")).toBe("manual");
  });

  it("treats foreign SessionStart hooks as not-configured (they compose, unlike Claude's WorktreeCreate)", () => {
    const foreign = JSON.stringify({
      hooks: { SessionStart: [{ matcher: "startup", hooks: [{ type: "command", command: "./my-own-setup.sh" }] }] },
    });
    expect(detectCodex(foreign)).toBe("not-configured");
  });

  it("finds our command regardless of matcher grouping", () => {
    const resumeMatcher = JSON.stringify({
      hooks: { SessionStart: [{ matcher: "resume", hooks: [{ type: "command", command: CODEX_SETUP_COMMAND }] }] },
    });
    expect(detectCodex(resumeMatcher)).toBe("configured");
    const noMatcher = JSON.stringify({
      hooks: { SessionStart: [{ hooks: [{ type: "command", command: CODEX_SETUP_COMMAND }] }] },
    });
    expect(detectCodex(noMatcher)).toBe("configured");
  });

  it("skips malformed matcher entries and non-string commands", () => {
    expect(detectCodex(JSON.stringify({ hooks: { SessionStart: [{ hooks: "nope" }] } }))).toBe("not-configured");
    expect(detectCodex(JSON.stringify({ hooks: { SessionStart: [{ hooks: [{ type: "command" }] }] } }))).toBe("not-configured");
  });
});

describe("codex — merge", () => {
  it("creates the full structure from nothing, with no matcher (fires on every session source)", () => {
    const merged = JSON.parse(mergeCodex(null));
    expect(merged.hooks.SessionStart).toEqual([{ hooks: [{ type: "command", command: CODEX_SETUP_COMMAND }] }]);
  });

  it("preserves unrelated keys, other events, and foreign SessionStart hooks", () => {
    const existing = JSON.stringify({
      features: { hooks: true },
      hooks: {
        Stop: [{ hooks: [{ type: "command", command: "notify-send done" }] }],
        SessionStart: [{ matcher: "startup", hooks: [{ type: "command", command: "./my-own-setup.sh" }] }],
      },
    });
    const merged = JSON.parse(mergeCodex(existing));
    expect(merged.features).toEqual({ hooks: true });
    expect(merged.hooks.Stop).toHaveLength(1);
    expect(merged.hooks.SessionStart).toHaveLength(2);
    expect(merged.hooks.SessionStart[0].hooks[0].command).toBe("./my-own-setup.sh");
    expect(merged.hooks.SessionStart[1]).toEqual({ hooks: [{ type: "command", command: CODEX_SETUP_COMMAND }] });
  });

  it("replaces a stale command in place, preserving the user's matcher grouping", () => {
    const staleUnderResume = JSON.stringify({
      hooks: { SessionStart: [{ matcher: "resume", hooks: [{ type: "command", command: '"/old/.local/bin/branchkit" codex-setup' }] }] },
    });
    const merged = JSON.parse(mergeCodex(staleUnderResume));
    expect(merged.hooks.SessionStart).toHaveLength(1);
    expect(merged.hooks.SessionStart[0].matcher).toBe("resume");
    expect(merged.hooks.SessionStart[0].hooks[0].command).toBe(CODEX_SETUP_COMMAND);
  });

  it("is idempotent", () => {
    const once = mergeCodex(null);
    expect(mergeCodex(once)).toBe(once);
  });

  it("skips matcher entries whose hooks field is not an array while replacing our stale command", () => {
    const content = JSON.stringify({
      hooks: { SessionStart: [{ hooks: "nope" }, { hooks: [{ type: "command", command: '"/old/.local/bin/branchkit" codex-setup' }] }] },
    });
    const merged = JSON.parse(mergeCodex(content));
    expect(merged.hooks.SessionStart[0]).toEqual({ hooks: "nope" });
    expect(merged.hooks.SessionStart[1].hooks[0].command).toBe(CODEX_SETUP_COMMAND);
  });

  it("throws (manual) on unparseable or malformed shapes", () => {
    expect(() => mergeCodex("{ not json")).toThrow(/not valid JSON/);
    expect(() => mergeCodex(JSON.stringify({ hooks: "nope" }))).toThrow(/non-object "hooks"/);
    expect(() => mergeCodex(JSON.stringify({ hooks: { SessionStart: "nope" } }))).toThrow(/non-array/);
  });
});

describe("codex — remove", () => {
  it("undoes a merge exactly, leaving foreign keys and hooks intact", () => {
    const foreign = {
      features: { hooks: true },
      hooks: { Stop: [{ hooks: [{ type: "command", command: "notify-send done" }] }] },
    };
    const merged = mergeCodex(JSON.stringify(foreign));
    expect(JSON.parse(removeCodex(merged))).toEqual(foreign);
    expect(detectCodex(removeCodex(merged))).toBe("not-configured");
  });

  it("removes stale (old shim path) commands too", () => {
    expect(JSON.parse(removeCodex(STALE_CODEX)).hooks).toBeUndefined();
  });

  it("keeps foreign commands that share our matcher entry", () => {
    const content = JSON.stringify({
      hooks: {
        SessionStart: [
          {
            matcher: "startup",
            hooks: [
              { type: "command", command: CODEX_SETUP_COMMAND },
              { type: "command", command: "echo hi" },
            ],
          },
        ],
      },
    });
    const removed = JSON.parse(removeCodex(content));
    expect(removed.hooks.SessionStart).toEqual([{ matcher: "startup", hooks: [{ type: "command", command: "echo hi" }] }]);
  });

  it("is a no-op on content without our commands, and rejects invalid JSON", () => {
    const untouched = JSON.stringify({ hooks: { SessionStart: "nope" } }, null, 2);
    expect(removeCodex(untouched)).toBe(`${untouched}\n`);
    expect(removeCodex(null)).toBe("{}\n");
    expect(() => removeCodex("{ nope")).toThrow(/not valid JSON/);
  });
});
