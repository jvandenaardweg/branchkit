import { lstatSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { AGENT_NOTE } from "./agents";
import { buildProgram, defaultIo } from "./program";
import { installSkill, skillMarkdown } from "./skill";

describe("the agent skill", () => {
  let home: string;

  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), "branchkit-skill-"));
  });

  afterEach(() => rmSync(home, { force: true, recursive: true }));

  it("is a model-invoked skill named after the command", () => {
    expect(skillMarkdown()).toMatch(/^---\nname: branchkit\ndescription: .+\n---\n/);
  });

  it("names only commands and options that exist, and so does the note for a project", () => {
    const program = buildProgram(defaultIo());
    const text = `${skillMarkdown()}${AGENT_NOTE}`;
    const named = [...text.matchAll(/`branchkit ([a-z][^`]*)`/g)].map(([, words]) => words.split(" "));

    expect(named.length).toBeGreaterThan(10);

    for (const [name, sub, ...rest] of named) {
      const verb = program.commands.find((command) => command.name() === name);
      // What follows a verb with subcommands is one of those, unless it is an option.
      const isSub = Boolean(verb?.commands.length && sub && !sub.startsWith("-"));
      const command = isSub ? verb?.commands.find((other) => other.name() === sub) : verb;

      expect(command, [name, sub].join(" ")).toBeDefined();
      const options = [...program.options, ...(command?.options ?? [])].map(({ long }) => long);

      expect(options, name).toEqual(expect.arrayContaining([sub, ...rest].filter((word) => word?.startsWith("--") && word !== "--")));
    }

    // The options that it names on their own, such as `--yes`.
    const everywhere = [program, ...program.commands].flatMap((command) => command.options.map(({ long }) => long));

    expect([...everywhere, "--help"]).toEqual(expect.arrayContaining([...text.matchAll(/`(--[a-z-]+)`/g)].map(([, option]) => option)));
  });

  it("installs for Claude Code and the shared ~/.agents folder when no other agent is present", () => {
    const result = installSkill(home, {});

    const shared = join(home, ".agents", "skills", "branchkit");

    expect(result).toEqual({ linked: [shared], path: join(home, ".claude", "skills", "branchkit", "SKILL.md"), skipped: [] });
    expect(readFileSync(join(shared, "SKILL.md"), "utf8")).toBe(skillMarkdown());
    expect(readFileSync(result.path, "utf8")).toBe(skillMarkdown());
  });

  it("also links the same directory for Codex ($CODEX_HOME) and OpenCode when they exist, idempotently", () => {
    const codexHome = join(home, "custom-codex");

    mkdirSync(codexHome);
    mkdirSync(join(home, ".config", "opencode"), { recursive: true });

    installSkill(home, { CODEX_HOME: codexHome });
    const result = installSkill(home, { CODEX_HOME: codexHome });

    const links = [
      join(home, ".agents", "skills", "branchkit"),
      join(codexHome, "skills", "branchkit"),
      join(home, ".config", "opencode", "skills", "branchkit"),
    ];

    expect(result.linked).toEqual(links);

    for (const link of links) {
      expect(readlinkSync(link)).toBe(join(home, ".claude", "skills", "branchkit"));
    }
  });

  it("changes nothing for an agent whose skills folder is Claude's own", () => {
    mkdirSync(join(home, ".claude", "skills"), { recursive: true });
    mkdirSync(join(home, "elsewhere"));
    symlinkSync(join(home, "elsewhere"), join(home, ".claude", "skills", "branchkit"));
    mkdirSync(join(home, ".codex"));
    symlinkSync(join(home, ".claude", "skills"), join(home, ".codex", "skills"));

    installSkill(home, {});
    expect(readFileSync(installSkill(home, {}).path, "utf8")).toBe(skillMarkdown());
  });

  it("changes nothing when Claude's own skill is a link into ~/.agents", () => {
    const shared = join(home, ".agents", "skills", "branchkit");

    mkdirSync(shared, { recursive: true });
    mkdirSync(join(home, ".claude", "skills"), { recursive: true });
    symlinkSync(shared, join(home, ".claude", "skills", "branchkit"));

    const result = installSkill(home, {});

    expect(result).toMatchObject({ linked: [shared], skipped: [] });
    expect(lstatSync(shared).isDirectory()).toBe(true);
    expect(readFileSync(join(shared, "SKILL.md"), "utf8")).toBe(skillMarkdown());
  });

  it("takes the place of a link to a folder that is gone", () => {
    const skill = join(home, ".claude", "skills", "branchkit");

    mkdirSync(join(home, ".claude", "skills"), { recursive: true });
    symlinkSync("../../.agents/skills/branchkit", skill);

    const shared = join(home, ".agents", "skills", "branchkit");

    expect(installSkill(home, {})).toEqual({ linked: [shared], path: join(skill, "SKILL.md"), skipped: [] });
    expect(lstatSync(skill).isDirectory()).toBe(true);
    expect(readFileSync(join(shared, "SKILL.md"), "utf8")).toBe(skillMarkdown());
  });

  it("leaves a real directory at a link target alone", () => {
    const existing = join(home, ".codex", "skills", "branchkit");

    mkdirSync(existing, { recursive: true });
    writeFileSync(join(existing, "SKILL.md"), "someone else's");

    const result = installSkill(home, {});

    expect(result.skipped).toEqual([existing]);
    expect(lstatSync(existing).isDirectory()).toBe(true);
    expect(readFileSync(join(existing, "SKILL.md"), "utf8")).toBe("someone else's");
  });
});
