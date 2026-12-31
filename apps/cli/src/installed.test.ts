import { existsSync, lstatSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { removeParts } from "./actions/parts";
import { allowCommands } from "./agents";
import { installedParts } from "./installed";
import { installSkill } from "./skill";
import { type Releases, startReleases } from "./testing/releases";

describe("what Branchkit has on this computer", () => {
  let releases: Releases;
  let home: string;
  let bin: string;

  beforeEach(async () => {
    releases = await startReleases("0.2.0");
    ({ home } = releases);
    bin = join(home, ".local", "bin");
    mkdirSync(bin, { recursive: true });
    symlinkSync(releases.installed, join(bin, "branchkit"));
  });

  afterEach(() => releases.close());

  const names = (env = {}): string[] => installedParts(home, env).parts.map(({ name }) => name);

  const put = (path: string, text = ""): string => {
    mkdirSync(dirname(join(home, path)), { recursive: true });
    writeFileSync(join(home, path), text);

    return join(home, path);
  };

  it("is all removed, itself last, and nothing beside it", async () => {
    const folder = dirname(releases.installed);

    for (const name of ["branchkit.previous.cjs", "LICENSES.txt", "program-failed"]) {
      writeFileSync(join(folder, name), "");
    }

    mkdirSync(join(folder, "new-a1B2c3"));
    put(".cache/branchkit/latest.json");
    mkdirSync(join(home, ".codex"));
    installSkill(home, {});
    allowCommands(home);
    const zshrc = put(".zshrc", `alias a=b\n\n# branchkit\nexport PATH="${bin}:$PATH"\nalias c=d\n`);
    const fish = put(".config/fish/config.fish", `\n# branchkit\nfish_add_path "${bin}"\n`);
    const { kept, parts } = installedParts(home, {});

    expect(kept).toEqual([]);

    expect(parts.map(({ name }) => name)).toEqual([
      expect.stringMatching(/^\d+ rules for branchkit in ~\/\.claude\/settings\.json$/),
      "~/.agents/skills/branchkit",
      "~/.codex/skills/branchkit",
      "~/.claude/skills/branchkit",
      "~/.cache/branchkit",
      "the PATH line for ~/.local/bin in ~/.zshrc",
      "the PATH line for ~/.local/bin in ~/.config/fish/config.fish",
      "~/.local/bin/branchkit",
      "~/.local/share/branchkit",
    ]);

    expect(await removeParts(parts)).toEqual({ failed: [], kept: [], removed: parts.map(({ name }) => name) });
    expect(readFileSync(zshrc, "utf8")).toBe("alias a=b\nalias c=d\n");
    expect(readFileSync(fish, "utf8")).toBe("");
    expect([folder, join(bin, "branchkit"), join(home, ".cache", "branchkit")].filter((path) => existsSync(path))).toEqual([]);
    expect(existsSync(join(home, ".codex", "skills"))).toBe(true);
  });

  it("leaves the PATH line when other commands are in that folder, and files that are not its own", async () => {
    writeFileSync(join(bin, "other"), "");
    const profile = put(".profile", `\n# branchkit\nexport PATH="${bin}:$PATH"\n`);
    const mine = join(dirname(releases.installed), "notes.txt");

    writeFileSync(mine, "");
    const { kept, parts } = installedParts(home, {});

    expect(kept).toEqual(["the PATH line for ~/.local/bin in ~/.profile: other commands are in that folder"]);
    expect((await removeParts(parts)).kept).toEqual(["~/.local/share/branchkit: it has files that are not Branchkit's"]);
    expect(existsSync(mine)).toBe(true);
    expect(existsSync(releases.installed)).toBe(false);
    expect(readFileSync(profile, "utf8")).toContain("# branchkit");
  });

  it("is found where the environment says it is", () => {
    const own = join(home, "tools");
    const config = join(home, "config");

    mkdirSync(own);
    symlinkSync(releases.installed, join(own, "branchkit"));
    put("zsh/.zshrc", `\n# branchkit\nexport PATH="${own}:$PATH"\n`);
    put("config/fish/config.fish", `\n# branchkit\nfish_add_path "${own}"\n`);
    put("cache/branchkit/latest.json");
    const env = { BRANCHKIT_BIN_DIR: own, XDG_CACHE_HOME: join(home, "cache"), XDG_CONFIG_HOME: config, ZDOTDIR: join(home, "zsh") };

    expect(names(env)).toEqual([
      "~/cache/branchkit",
      "the PATH line for ~/tools in ~/zsh/.zshrc",
      "the PATH line for ~/tools in ~/config/fish/config.fish",
      "~/tools/branchkit",
      "~/.local/bin/branchkit",
      "~/.local/share/branchkit",
    ]);

    expect(names({ PATH: `/usr/bin:${own}:` })).toContain("~/tools/branchkit");
  });

  it("is found from a home folder that is a link", () => {
    symlinkSync(home, join(home, "link"));
    vi.stubEnv("HOME", join(home, "link"));

    expect(installedParts(join(home, "link"), {}).parts.map(({ name }) => name)).toEqual([
      "~/.local/bin/branchkit",
      "~/.local/share/branchkit",
    ]);
  });

  it("leaves a branchkit of something else alone, with its PATH", () => {
    rmSync(join(bin, "branchkit"));
    writeFileSync(join(bin, "branchkit"), "of a package manager");
    expect(names()).toEqual(["~/.local/share/branchkit"]);
    process.argv[1] = put("brew/branchkit");

    expect(installedParts(home, {})).toEqual({
      hasProgram: false,
      kept: ["~/brew/branchkit: install.sh did not install this Branchkit, so remove it the way you installed it"],
      parts: [],
    });
  });

  it("leaves somebody else's skill of that name, and a settings file that it can't read", () => {
    put(".claude/skills/branchkit/SKILL.md", "my own");
    put(".codex/skills/branchkit/SKILL.md", "---\nname: branchkit\n---\n");
    put(".codex/skills/branchkit/more.md");
    put(".claude/settings.json", "{");
    const { kept, parts } = installedParts(home, {});

    expect(kept).toEqual([expect.stringMatching(/^rules for branchkit in Claude Code's settings, if there are any: /)]);
    expect(parts.map(({ name }) => name)).toEqual(["~/.local/bin/branchkit", "~/.local/share/branchkit"]);
  });

  it("also has links to a skill that is gone", () => {
    mkdirSync(join(home, ".agents", "skills"), { recursive: true });
    symlinkSync(join(home, "gone"), join(home, ".agents", "skills", "branchkit"));
    expect(names()).toContain("~/.agents/skills/branchkit");
    expect(lstatSync(join(home, ".agents", "skills", "branchkit")).isSymbolicLink()).toBe(true);
  });
});
