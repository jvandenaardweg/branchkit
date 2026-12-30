/** `branchkit uninstall` of Branchkit itself, from a home folder of its own and without a Postgres. */
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { invoke } from "../testing/documented-cli";
import { type Releases, startReleases } from "../testing/releases";

let releases: Releases;
let repo: string;

beforeEach(async () => {
  releases = await startReleases("0.2.0");
  repo = join(releases.home, "shop");
  execFileSync("git", ["init", "-q", "-b", "main", repo]);

  for (const name of ["BRANCHKIT_BIN_DIR", "ZDOTDIR", "CODEX_HOME", "XDG_CONFIG_HOME", "DATABASE_URL"]) {
    vi.stubEnv(name, undefined);
  }
});

afterEach(() => releases.close());

const isInstalled = (): boolean => existsSync(releases.installed);

/** Run it on a terminal where the user gives these answers. */
async function asked(answers: boolean[], ...argv: string[]): Promise<{ code: number; err: string; out: string; questions: string[] }> {
  const questions: string[] = [];

  const result = await invoke(["uninstall", ...argv], {
    confirm(prompt) {
      questions.push(prompt);

      return Promise.resolve(answers[questions.length - 1]);
    },
    interactive: true,
  });

  return { ...result, questions };
}

const setUp = (): void => writeFileSync(join(repo, ".git", "branchkit.json"), "{}");

describe("uninstalling Branchkit itself", () => {
  it("is a question of its own, after the project", async () => {
    setUp();
    const no = await asked([true, false], "--keep-databases", "--worktree", repo);

    expect(no.code).toBe(0);

    expect(no.questions).toEqual(["This only removes the setup. The databases stay.", "Remove Branchkit itself, with the cache?"]);

    expect(no.out).toBe("removed the setup");
    expect(isInstalled()).toBe(true);

    expect(await asked([true], "--worktree", repo)).toMatchObject({
      code: 0,
      questions: ["Remove Branchkit itself, with the cache?"],
    });

    expect(isInstalled()).toBe(false);
  });

  it("is not asked after a no to the project", async () => {
    setUp();
    expect((await asked([false], "--keep-databases", "--worktree", repo)).questions).toHaveLength(1);
    expect(isInstalled()).toBe(true);
  });

  it("is in the one question with --everything", async () => {
    setUp();
    const { err, out, questions } = await asked([true], "--everything", "--keep-databases", "--worktree", repo);

    expect(questions).toEqual(["This only removes the setup. The databases stay."]);

    expect(err).toContain("Also removes Branchkit itself, with the cache, for all your projects");
    expect(out).toBe("removed the setup, Branchkit itself");
    expect(isInstalled()).toBe(false);
  });

  it("is shown once by a dry run, which removes nothing", async () => {
    setUp();
    const { code, err, out } = await invoke(["uninstall", "--everything", "--dry-run", "--keep-databases", "--worktree", repo]);

    expect(code).toBe(0);
    expect(err.match(/Removes Branchkit itself/g)).toHaveLength(1);
    expect(out).toBe("nothing is removed: this only shows what would be");
    expect(isInstalled()).toBe(true);
    expect(existsSync(join(repo, ".git", "branchkit.json"))).toBe(true);
  });

  it("works outside of a project, for who asks for it", async () => {
    const { home } = releases;

    expect((await invoke(["uninstall", "--everything", "--yes", "--worktree", home])).code).toBe(2);
    vi.spyOn(process, "cwd").mockReturnValue(home);
    expect((await invoke(["uninstall", "--yes"])).code).toBe(2);
    const planned = await invoke(["uninstall", "--everything", "--dry-run"]);

    expect(planned.code).toBe(0);
    expect(planned.err).toContain("note: no project is cleaned up, so its databases stay: ");
    expect(isInstalled()).toBe(true);
    const { out } = await invoke(["uninstall", "--everything", "--yes", "--json"]);

    expect(JSON.parse(out)).toMatchObject({ failed: [], project: null, removed: ["~/.cache/branchkit", "~/.local/share/branchkit"] });
    expect(existsSync(join(home, ".cache", "branchkit"))).toBe(false);
    expect(isInstalled()).toBe(false);
  });

  it("only says how when install.sh did not install it", async () => {
    process.argv[1] = join(releases.home, "elsewhere");
    writeFileSync(process.argv[1], "");
    const { err, out } = await invoke(["uninstall", "--everything", "--yes", "--worktree", repo]);

    expect(err).toContain("Branchkit has nothing to remove in ~/shop\n");

    expect(out).toContain("removed the cache\n\nLeft for you:\n  ~/elsewhere: install.sh did not install this Branchkit");
  });

  it("says nothing of itself in the question when there is nothing of it to remove", async () => {
    setUp();
    // The look for an update would write to the cache.
    vi.stubEnv("BRANCHKIT_NO_UPDATE_CHECK", "1");
    rmSync(join(releases.home, ".cache"), { force: true, recursive: true });
    process.argv[1] = join(releases.home, "elsewhere");
    writeFileSync(process.argv[1], "");
    const { err, out } = await invoke(["uninstall", "--everything", "--yes", "--keep-databases", "--worktree", repo]);

    expect(err).not.toContain("Branchkit itself");
    expect(out).toContain("removed the setup\n\nLeft for you:\n  ~/elsewhere: ");
  });

  it("asks only about the command when there is nothing with it", async () => {
    vi.stubEnv("BRANCHKIT_NO_UPDATE_CHECK", "1");
    rmSync(join(releases.home, ".cache"), { force: true, recursive: true });
    expect((await asked([false], "--worktree", repo)).questions).toEqual(["Remove Branchkit itself?"]);
  });

  it("says that there was nothing at all", async () => {
    expect((await invoke(["uninstall", "--yes", "--worktree", repo])).out).toBe("removed nothing");
  });

  it("goes on after a file that it can't remove, and says so", async () => {
    const cache = join(releases.home, ".cache");

    mkdirSync(join(cache, "branchkit"), { recursive: true });
    chmodSync(cache, 0o500);
    const { code, err, out } = await invoke(["uninstall", "--everything", "--yes", "--worktree", repo]);

    chmodSync(cache, 0o700);
    expect(code).toBe(1);
    expect(out).toContain("Not removed:\n  ~/.cache/branchkit: ");
    expect(err).toContain("error: 1 thing could not be removed");
    expect(existsSync(dirname(releases.installed))).toBe(false);
  });
});
