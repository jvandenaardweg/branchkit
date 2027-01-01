import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  AGENT_NOTE,
  allowCommands,
  allowedCommands,
  ALLOWED_RULES,
  commandsAllowed,
  disallowCommands,
  notedIn,
  noteTargets,
  writeNote,
} from "./agents";

describe("agent setup", () => {
  let dir: string;
  const read = (file: string): string => readFileSync(join(dir, file), "utf8");

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "branchkit-agents-"));
  });

  afterEach(() => rmSync(dir, { force: true, recursive: true }));

  it("allows only commands that keep data, and never `run`", () => {
    expect(ALLOWED_RULES).toContain("Bash(branchkit new --json)");
    expect(ALLOWED_RULES).toContain("Bash(branchkit update --check --json)");
    expect(ALLOWED_RULES).not.toContain("Bash(branchkit update)");

    expect(ALLOWED_RULES.some((rule) => /branchkit (run|rm|reset|promote|init|checkpoint (restore|rm)|skill install)|\*/.test(rule))).toBe(
      false
    );
  });

  it("adds the rules to Claude Code's settings once, keeping the rest", () => {
    mkdirSync(join(dir, ".claude"));

    writeFileSync(
      join(dir, ".claude", "settings.json"),
      JSON.stringify({ model: "opus", permissions: { allow: ["Bash(ls)"], defaultMode: "plan" } })
    );

    expect(commandsAllowed(dir)).toBe(false);

    allowCommands(dir);
    allowCommands(dir);

    const settings = JSON.parse(read(".claude/settings.json"));

    expect(settings).toMatchObject({ model: "opus", permissions: { defaultMode: "plan" } });
    expect(settings.permissions.allow).toEqual(["Bash(ls)", ...ALLOWED_RULES]);
    expect(commandsAllowed(dir)).toBe(true);
  });

  it("makes the settings where there are none, and is not content with a part of the rules", () => {
    expect(commandsAllowed(dir)).toBe(false);
    expect(allowCommands(dir)).toBe(join(dir, ".claude", "settings.json"));
    expect(JSON.parse(read(".claude/settings.json"))).toEqual({ permissions: { allow: ALLOWED_RULES } });
    writeFileSync(join(dir, ".claude", "settings.json"), JSON.stringify({ permissions: { allow: ALLOWED_RULES.slice(1) } }));
    expect(commandsAllowed(dir)).toBe(false);
  });

  it("adds them to settings without permissions, or with something else in their place", () => {
    mkdirSync(join(dir, ".claude"));

    const cases: Array<[permissions: unknown, kept: string[]]> = [
      [undefined, []],
      [null, []],
      ["none", []],
      [{ allow: "all" }, []],
      [{ allow: [1, "Bash(ls)"] }, ["Bash(ls)"]],
    ];

    for (const [permissions, kept] of cases) {
      writeFileSync(join(dir, ".claude", "settings.json"), JSON.stringify({ permissions }));
      expect(commandsAllowed(dir)).toBe(false);
      allowCommands(dir);
      expect(commandsAllowed(dir)).toBe(true);
      expect(JSON.parse(read(".claude/settings.json"))).toEqual({ permissions: { allow: [...kept, ...ALLOWED_RULES] } });
    }
  });

  it("leaves settings that it can't read as they are", () => {
    mkdirSync(join(dir, ".claude"));
    const allow = (): string => allowCommands(dir);

    for (const text of ["[]", "null", '"text"', "{ // mine\n}"]) {
      writeFileSync(join(dir, ".claude", "settings.json"), text);
      expect(commandsAllowed(dir)).toBe(false);
      expect(allow).toThrow(text.startsWith("{") ? SyntaxError : `${dir}/.claude/settings.json is not a JSON object`);
      expect(read(".claude/settings.json")).toBe(text);
    }
  });

  it("sends an agent without the skill to the command that prints it", () => {
    expect(AGENT_NOTE).toContain("run `branchkit skill` and follow what it prints");
    expect(ALLOWED_RULES).toContain("Bash(branchkit skill)");
  });

  it("says in the note where to get the command, for a teammate or agent without it", () => {
    expect(AGENT_NOTE).toMatch(/ask the user to\s+install it from\s+https:\/\/branchkit\.dev\.\n/);
  });

  it("creates AGENTS.md and a CLAUDE.md that imports it when the repo has neither", () => {
    expect(writeNote(dir)).toEqual(["AGENTS.md", "CLAUDE.md"]);
    expect(read("AGENTS.md")).toBe(`${AGENT_NOTE}\n`);
    expect(read("CLAUDE.md")).toBe("@AGENTS.md\n");
    expect(noteTargets(dir)).toEqual([]);
  });

  it("appends to the files there are, skipping a CLAUDE.md that imports AGENTS.md", () => {
    writeFileSync(join(dir, "AGENTS.md"), "# Rules");
    writeFileSync(join(dir, "CLAUDE.md"), "Read this.\n@AGENTS.md\n");
    expect(writeNote(dir)).toEqual(["AGENTS.md"]);
    expect(read("AGENTS.md")).toBe(`# Rules\n\n${AGENT_NOTE}\n`);

    writeFileSync(join(dir, "CLAUDE.md"), "# Claude only\n");
    rmSync(join(dir, "AGENTS.md"));
    expect(writeNote(dir)).toEqual(["CLAUDE.md"]);
    expect(writeNote(dir)).toEqual([]);
  });

  it("leaves a note from an older version as it is", () => {
    const older = "<!-- branchkit -->\nThe branchkit skill has the commands.\n<!-- /branchkit -->\n";

    writeFileSync(join(dir, "AGENTS.md"), older);
    expect(writeNote(dir)).toEqual([]);
    expect(read("AGENTS.md")).toBe(older);
    expect(notedIn(dir)).toEqual(["AGENTS.md"]);
  });

  it("appends to both files when neither has the other in it, also to an empty one", () => {
    writeFileSync(join(dir, "AGENTS.md"), "");
    writeFileSync(join(dir, "CLAUDE.md"), "Mail me@AGENTS.md\nor see\n@AGENTS.md.bak\n");
    expect(writeNote(dir)).toEqual(["AGENTS.md", "CLAUDE.md"]);
    expect(read("AGENTS.md")).toBe(`\n${AGENT_NOTE}\n`);
    expect(read("CLAUDE.md")).toBe(`Mail me@AGENTS.md\nor see\n@AGENTS.md.bak\n\n${AGENT_NOTE}\n`);
  });

  it("writes a linked file once, and never through a link out of the checkout", () => {
    writeFileSync(join(dir, "AGENTS.md"), "# Rules\n");
    symlinkSync("AGENTS.md", join(dir, "CLAUDE.md"));
    expect(writeNote(dir)).toEqual(["AGENTS.md"]);
    expect(read("AGENTS.md")).toBe(`# Rules\n\n${AGENT_NOTE}\n`);

    const outside = mkdtempSync(join(tmpdir(), "branchkit-outside-"));

    writeFileSync(join(outside, "AGENTS.md"), "elsewhere\n");
    rmSync(join(dir, "CLAUDE.md"));
    rmSync(join(dir, "AGENTS.md"));
    symlinkSync(join(outside, "AGENTS.md"), join(dir, "AGENTS.md"));
    writeFileSync(join(dir, "CLAUDE.md"), "# Claude\n");
    expect(writeNote(dir)).toEqual(["CLAUDE.md"]);
    expect(readFileSync(join(outside, "AGENTS.md"), "utf8")).toBe("elsewhere\n");

    // Both names linked out: nothing to write, and nothing replaced.
    rmSync(join(dir, "CLAUDE.md"));
    symlinkSync(join(outside, "AGENTS.md"), join(dir, "CLAUDE.md"));
    expect(writeNote(dir)).toEqual([]);
    expect(readFileSync(join(outside, "AGENTS.md"), "utf8")).toBe("elsewhere\n");
    rmSync(outside, { force: true, recursive: true });
  });

  it("takes out every rule for branchkit, and no other", () => {
    expect(allowedCommands(dir)).toEqual({ count: 0, path: join(dir, ".claude", "settings.json") });
    mkdirSync(join(dir, ".claude"));
    const others = ["Bash(ls)", "Bash(branchkit-desktop status)"];

    writeFileSync(
      join(dir, ".claude", "settings.json"),
      JSON.stringify({ model: "opus", permissions: { allow: [...others, "Bash(branchkit rm:*)", "Bash(branchkit)"], deny: ["Read"] } })
    );

    allowCommands(dir);
    expect(allowedCommands(dir).count).toBe(ALLOWED_RULES.length + 2);
    disallowCommands(dir);
    expect(JSON.parse(read(".claude/settings.json"))).toEqual({ model: "opus", permissions: { allow: others, deny: ["Read"] } });
  });

  it("knows which files have the note", () => {
    expect(notedIn(dir)).toEqual([]);
    writeFileSync(join(dir, "CLAUDE.md"), "# Shop\n");
    writeNote(dir);
    expect(notedIn(dir)).toEqual(["CLAUDE.md"]);
  });
});
