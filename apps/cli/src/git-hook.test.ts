import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { hasConfigHooks, hasHook, installHook, removeHook } from "./git-hook";
import { programsIn } from "./testing/on-path";

let repo: string;
const git = (...args: string[]): string => execFileSync("git", ["-C", repo, ...args], { encoding: "utf8" }).trim();
const isNew = hasConfigHooks(execFileSync("git", ["version"], { encoding: "utf8" }));
const file = (): string => join(repo, ".git", "hooks", "post-checkout");

beforeEach(() => {
  repo = realpathSync(mkdtempSync(join(tmpdir(), "branchkit-hook-")));
  execFileSync("git", ["init", "-q", "-b", "main", repo]);
  mkdirSync(join(repo, ".git", "hooks"), { recursive: true });
});

afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(repo, { force: true, recursive: true });
});

/** The git of this machine, which says that it is `version`: what is asked of it is all that Branchkit goes by. */
function gitThatIs(version: string): void {
  const real = execFileSync("which", ["git"], { encoding: "utf8" }).trim();
  const script = `case "$*" in *" version") echo "git version ${version}";; *) exec "${real}" "$@";; esac`;

  vi.stubEnv("PATH", `${programsIn(join(repo, "older"), { git: script })}:${process.env.PATH}`);
}

describe("the git hook", () => {
  it("knows which git has hooks in its config", () => {
    const versions = ["1.60.0", "2.43.0", "2.53.9", "2.54.0 (Apple Git-161)", "3.0.1"].map((version) => `git version ${version}`);

    expect([...versions, "", null].map(hasConfigHooks)).toEqual([false, false, false, true, true, false, false]);
  });

  it("is there when git's config has it, also for a git that does not run it from there", async () => {
    git("config", "hook.branchkit.command", "of another Node");
    expect(await hasHook(repo)).toBe(true);
  });

  // Every git runs hook files, so what an older one gets is also tried with this one.
  it.each([undefined, "2.47.3"])("is added once, runs after a switch, and is taken out again (git %s)", async (version) => {
    if (version !== undefined) {
      gitThatIs(version);
    }

    expect(await hasHook(repo)).toBe(false);
    expect(await installHook(repo)).toContain("added a git hook");
    expect(await hasHook(repo)).toBe(true);
    expect(await installHook(repo)).toBe("the git hook is there already");
    expect(existsSync(file())).toBe(!isNew || version !== undefined);

    if (existsSync(file())) {
      expect(statSync(file()).mode % 0o1000).toBe(0o755);
    }

    // A `branchkit` that only says how it was called.
    const bin = join(repo, "bin");

    mkdirSync(bin);
    writeFileSync(join(bin, "branchkit"), '#!/bin/sh\necho "$@" >> "$OUT"\nexit 3\n', { mode: 0o755 });
    const out = join(repo, "out");
    const env = { ...process.env, OUT: out, PATH: `${bin}:${process.env.PATH}` };

    writeFileSync(join(repo, "tracked"), "");
    git("add", "tracked");
    git("-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-q", "-m", "init");
    // What the hook ends with is no failure of the switch.
    execFileSync("git", ["-C", repo, "switch", "-q", "-c", "feature"], { env });
    execFileSync("git", ["-C", repo, "checkout", "-q", "main"], { env });
    // Only files: no switch, so it isn't started.
    execFileSync("git", ["-C", repo, "checkout", "-q", "--", "tracked"], { env });
    expect(readFileSync(out, "utf8")).toMatch(/^(hook post-checkout [0-9a-f]{40} [0-9a-f]{40} 1\n){2}$/);

    expect(await removeHook(repo)).toBe("removed the git hook");
    expect([await hasHook(repo), existsSync(file())]).toEqual([false, false]);
    expect(await removeHook(repo)).toBe("there is no git hook to remove");
  });

  it("finds the Node that it was installed with from a git app, whose PATH is short", async () => {
    await installHook(repo);
    const home = join(repo, "home");

    mkdirSync(join(home, ".local", "bin"), { recursive: true });
    const script = '#!/usr/bin/env node\nrequire("node:fs").writeFileSync(process.env.OUT, process.execPath);\n';

    writeFileSync(join(home, ".local", "bin", "branchkit"), script, { mode: 0o755 });
    git("-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-q", "--allow-empty", "-m", "init");
    const out = join(repo, "out");
    // Only what git itself needs.
    const path = [dirname(execFileSync("which", ["git"], { encoding: "utf8" }).trim()), "/usr/bin", "/bin"].join(":");

    execFileSync("git", ["-C", repo, "switch", "-q", "-c", "feature"], { env: { HOME: home, OUT: out, PATH: path } });
    expect(existsSync(out)).toBe(true);
  });

  it("says so when git's config can't be written", async () => {
    gitThatIs("2.54.0");
    // As another git that is busy with it has.
    writeFileSync(join(repo, ".git", "config.lock"), "");

    await expect(installHook(repo)).rejects.toMatchObject({
      code: "GIT_CONFIG",
      message: expect.stringContaining(`could not write to the git config of ${repo}`),
    });

    rmSync(join(repo, ".git", "config.lock"));
    git("config", "hook.branchkit.command", "of another Node");
    writeFileSync(join(repo, ".git", "config.lock"), "");
    await expect(installHook(repo)).rejects.toThrow(`could not write to the git config of ${repo}`);
  });

  it("is renewed when it was installed with another Node", async () => {
    gitThatIs("2.54.0");
    await installHook(repo);
    const command = git("config", "hook.branchkit.command");

    expect(command).toContain(dirname(process.execPath));
    git("config", "hook.branchkit.command", command.replace(dirname(process.execPath), "/gone"));
    expect(await installHook(repo)).toBe("renewed the git hook");
    expect(await installHook(repo)).toBe("the git hook is there already");
    expect(git("config", "--get-all", "hook.branchkit.command")).toBe(command);
  });

  it("never changes somebody else's hook with a git that has only files: it says what to add", async () => {
    gitThatIs("2.53.9");
    writeFileSync(file(), "#!/bin/sh\necho mine\n");

    await expect(installHook(repo)).rejects.toMatchObject({
      code: "GIT_HOOK",
      message: expect.stringMatching(/its own git hooks in .+\/hooks,[^]+branchkit hook post-checkout "\$@" \|\| true/),
    });

    expect(readFileSync(file(), "utf8")).toBe("#!/bin/sh\necho mine\n");

    rmSync(file());
    git("config", "core.hooksPath", ".husky/_");

    await expect(installHook(repo)).rejects.toMatchObject({
      code: "GIT_HOOK",
      message: expect.stringContaining("with Husky the file .husky/post-checkout"),
    });

    expect(existsSync(file())).toBe(false);
  });

  it("gives a line for a shared hook that is silent for a colleague without Branchkit", async () => {
    gitThatIs("2.53.9");
    writeFileSync(file(), "#!/bin/sh\necho mine\n");
    const line = await installHook(repo).catch((error: Error) => error.message.split("\n").at(-1)?.trim());
    const home = join(repo, "home");
    const out = join(repo, "out");

    const hook = (...args: string[]): string =>
      execFileSync("sh", ["-ec", `${line}\necho "$PATH"`, "post-checkout", ...args], {
        encoding: "utf8",
        env: { HOME: home, OUT: out, PATH: "/usr/bin:/bin" },
        stdio: ["ignore", "pipe", "pipe"],
      });

    // With what it says on stderr, which is nothing.
    const quiet = execFileSync("sh", ["-ec", `{ ${line}\n} 2>&1`, "post-checkout", "a", "b", "1"], {
      encoding: "utf8",
      env: { HOME: home, PATH: "/usr/bin:/bin" },
    });

    expect(quiet).toBe("");

    programsIn(join(home, ".local", "bin"), { branchkit: 'echo "$@" >> "$OUT"; exit 3' });
    expect(hook("a", "b", "0")).toBe("/usr/bin:/bin\n");
    expect(existsSync(out)).toBe(false);
    expect(hook("a", "b", "1")).toBe("/usr/bin:/bin\n");
    expect(readFileSync(out, "utf8")).toBe("hook post-checkout a b 1\n");
  });

  it("makes the folder for it in a repository that was made without one", async () => {
    gitThatIs("2.47.3");
    rmSync(dirname(file()), { force: true, recursive: true });
    expect(await installHook(repo)).toContain("added a git hook");
    expect(await hasHook(repo)).toBe(true);
  });

  it("sees the line in a file of the user's, also Husky's, and leaves taking it out to them", async () => {
    git("config", "core.hooksPath", ".husky/_");
    mkdirSync(join(repo, ".husky", "_"), { recursive: true });
    writeFileSync(join(repo, ".husky", "post-checkout"), 'branchkit hook post-checkout "$@" || true\n');

    expect(await hasHook(repo)).toBe(true);
    await expect(removeHook(repo)).rejects.toThrow("take it out there");
  });

  it("does not remove its own file once somebody added to it", async () => {
    gitThatIs("2.47.3");
    await installHook(repo);
    const own = readFileSync(file(), "utf8");

    for (const text of [`${own}echo mine\n`, `#!/bin/sh\necho mine\n${own}`]) {
      writeFileSync(file(), text);
      await expect(removeHook(repo)).rejects.toThrow("take it out there");
      expect(readFileSync(file(), "utf8")).toBe(text);
    }
  });

  it("refuses a folder that is in no repository", async () => {
    rmSync(join(repo, ".git"), { recursive: true });

    await expect(installHook(repo)).rejects.toMatchObject({
      code: "NO_REPOSITORY",
      message: expect.stringContaining("is not inside a git repository"),
    });
  });
});
