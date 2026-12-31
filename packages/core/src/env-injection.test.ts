import { execFile, execFileSync } from "node:child_process";
import { existsSync, realpathSync } from "node:fs";
import { chmod, mkdir, mkdtemp, readFile, readdir, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

import { describe, expect, it, vi } from "vitest";

import { detectInjectionTarget, envFileProblem, injectConnection, isIgnored, reposNotIgnoring, setEnvKey } from "./env-injection";
import { isRefusalError } from "./errors";
import { isRunning } from "./testing/is-running";

const execFileAsync = promisify(execFile);

async function tmp(): Promise<string> {
  return mkdtemp(join(tmpdir(), "branchkit-inject-"));
}

describe("setEnvKey", () => {
  it("creates the file with the assignment when it does not exist", async () => {
    const dir = await tmp();
    const file = join(dir, ".env");

    setEnvKey(file, "DATABASE_URL", "postgres://x/db");
    expect(await readFile(file, "utf8")).toBe("DATABASE_URL=postgres://x/db\n");
  });

  it("makes a new file readable for its owner only, and keeps the mode of one that is there", async () => {
    const dir = await tmp();
    const file = join(dir, ".env");
    const mode = async (): Promise<number> => (await stat(file)).mode & 0o777;

    setEnvKey(file, "DATABASE_URL", "postgres://x/db");
    expect(await mode()).toBe(0o600);
    await chmod(file, 0o644);
    setEnvKey(file, "DATABASE_URL", "postgres://x/new");
    expect(await mode()).toBe(0o644);
  });

  it("replaces the key in place, preserving other lines", async () => {
    const dir = await tmp();
    const file = join(dir, ".env");

    await writeFile(file, "FOO=1\nDATABASE_URL=old\nBAR=2\n");
    setEnvKey(file, "DATABASE_URL", "postgres://x/new");
    expect(await readFile(file, "utf8")).toBe("FOO=1\nDATABASE_URL=postgres://x/new\nBAR=2\n");
  });

  it("appends the key when the file exists but lacks it", async () => {
    const dir = await tmp();
    const file = join(dir, ".env");

    await writeFile(file, "FOO=1\n");
    setEnvKey(file, "DATABASE_URL", "postgres://x/db");
    expect(await readFile(file, "utf8")).toBe("FOO=1\nDATABASE_URL=postgres://x/db\n");
  });

  it("preserves a CRLF ending on a non-final target line", async () => {
    const dir = await tmp();
    const file = join(dir, ".env");

    await writeFile(file, "DATABASE_URL=old\r\nBAR=2\r\n");
    setEnvKey(file, "DATABASE_URL", "postgres://x/new");
    expect(await readFile(file, "utf8")).toBe("DATABASE_URL=postgres://x/new\r\nBAR=2\r\n");
  });

  it("preserves a CRLF ending when the target key is the final line", async () => {
    const dir = await tmp();
    const file = join(dir, ".env");

    // Regression: the trailing \r\n was stripped before the split, so the last
    // line's CRLF was silently converted to a bare LF.
    await writeFile(file, "FOO=1\r\nDATABASE_URL=old\r\n");
    setEnvKey(file, "DATABASE_URL", "postgres://x/new");
    expect(await readFile(file, "utf8")).toBe("FOO=1\r\nDATABASE_URL=postgres://x/new\r\n");
  });

  it("writes an export line in shell format", async () => {
    const dir = await tmp();
    const file = join(dir, ".envrc");

    setEnvKey(file, "DATABASE_URL", "postgres://x/db", "shell");
    expect(await readFile(file, "utf8")).toBe("export DATABASE_URL=postgres://x/db\n");
  });

  it("quotes a value in shell format that the shell would act on, so sourcing the file gives it back", async () => {
    const file = join(await tmp(), ".envrc");

    for (const url of ["postgres://u:p$x@localhost/db?sslmode=disable&schema=public", "postgres://u:it's@localhost/db"]) {
      setEnvKey(file, "DATABASE_URL", url, "shell");
      expect(execFileSync("sh", ["-c", '. "$0"; printf %s "$DATABASE_URL"', file], { encoding: "utf8" })).toBe(url);
    }
  });

  it("updates the last of several lines that set the key: the one loaders use", async () => {
    const file = join(await tmp(), ".env");

    await writeFile(file, "DATABASE_URL=a\nFOO=1\nDATABASE_URL=b\n");
    setEnvKey(file, "DATABASE_URL", "postgres://x/new");
    expect(await readFile(file, "utf8")).toBe("DATABASE_URL=a\nFOO=1\nDATABASE_URL=postgres://x/new\n");
  });

  it("shell format updates an existing export line in place", async () => {
    const dir = await tmp();
    const file = join(dir, ".envrc");

    await writeFile(file, "export DATABASE_URL=old\nexport OTHER=1\n");
    setEnvKey(file, "DATABASE_URL", "postgres://x/new", "shell");
    expect(await readFile(file, "utf8")).toBe("export DATABASE_URL=postgres://x/new\nexport OTHER=1\n");
  });

  it("rewrites a plain KEY= line in place when switching to shell format", async () => {
    const dir = await tmp();
    const file = join(dir, ".env");

    await writeFile(file, "DATABASE_URL=old\n");
    setEnvKey(file, "DATABASE_URL", "postgres://x/new", "shell");
    // No stale duplicate — the existing line is matched regardless of format.
    expect(await readFile(file, "utf8")).toBe("export DATABASE_URL=postgres://x/new\n");
  });

  it("skips the write when the file already holds the exact value", async () => {
    const dir = await tmp();
    const file = join(dir, ".env");

    await writeFile(file, "FOO=1\nDATABASE_URL=postgres://x/db\n");
    const before = await stat(file);

    // A rewrite would bump mtime and trip env-file watchers; a byte-identical
    // result must not touch the file at all.
    await new Promise((resolveSleep) => setTimeout(resolveSleep, 10));
    setEnvKey(file, "DATABASE_URL", "postgres://x/db");
    const after = await stat(file);

    expect(after.mtimeMs).toBe(before.mtimeMs);
    expect(await readFile(file, "utf8")).toBe("FOO=1\nDATABASE_URL=postgres://x/db\n");
  });
});

describe("detectInjectionTarget", () => {
  it("falls back to .env.local (dotenv) in an empty worktree", async () => {
    const dir = await tmp();

    expect(detectInjectionTarget(dir)).toEqual({ targetFile: ".env.local", format: "dotenv" });
  });

  it("picks .envrc as shell when only it exists", async () => {
    const dir = await tmp();

    await writeFile(join(dir, ".envrc"), "");
    expect(detectInjectionTarget(dir)).toEqual({ targetFile: ".envrc", format: "shell" });
  });

  it("skips a committed .env, falling back to the gitignored .env.local", async () => {
    const dir = await tmp();

    // Plain .env is commonly git-tracked, so it is deliberately NOT a detection
    // target — we must not write the password-bearing URL into a committed file.
    await writeFile(join(dir, ".env"), "");
    expect(detectInjectionTarget(dir)).toEqual({ targetFile: ".env.local", format: "dotenv" });
  });

  it("prefers .env.local over .envrc and .env by precedence", async () => {
    const dir = await tmp();

    await writeFile(join(dir, ".env"), "");
    await writeFile(join(dir, ".envrc"), "");
    await writeFile(join(dir, ".env.local"), "");
    expect(detectInjectionTarget(dir)).toEqual({ targetFile: ".env.local", format: "dotenv" });
  });

  it("prefers .env.development.local at the top of the order", async () => {
    const dir = await tmp();

    await writeFile(join(dir, ".env.local"), "");
    await writeFile(join(dir, ".env.development.local"), "");
    expect(detectInjectionTarget(dir)).toEqual({ targetFile: ".env.development.local", format: "dotenv" });
  });
});

describe("injectConnection", () => {
  it("does only what its mode says, whatever else is filled in", async () => {
    const dir = await tmp();
    const all = { command: "touch ran", key: "DATABASE_URL", targetFile: ".env.local" };

    expect(await injectConnection({ ...all, mode: "display" }, dir, "postgres://x/db")).toEqual({ connectionString: "postgres://x/db" });
    expect(await readdir(dir)).toEqual([]);

    expect(await injectConnection({ ...all, command: "  ", mode: "command" }, dir, "postgres://x/db")).toEqual({
      connectionString: "postgres://x/db",
    });

    expect(await injectConnection({ mode: "command" }, dir, "postgres://x/db")).toEqual({ connectionString: "postgres://x/db" });

    expect(await injectConnection({ ...all, key: undefined, mode: "file" }, dir, "postgres://x/db")).toEqual({
      connectionString: "postgres://x/db",
    });

    expect(await readdir(dir)).toEqual([]);
    await injectConnection({ ...all, mode: "file" }, dir, "postgres://x/db");
    expect(await readdir(dir)).toEqual([".env.local"]);
  });

  it("file mode writes export lines when it is told to", async () => {
    const dir = await tmp();

    await injectConnection({ format: "shell", key: "DATABASE_URL", mode: "file", targetFile: "env.sh" }, dir, "postgres://x/db");
    expect(await readFile(join(dir, "env.sh"), "utf8")).toBe("export DATABASE_URL=postgres://x/db\n");
  });

  it("overwrites an existing value rather than skipping (repair path)", async () => {
    const dir = await tmp();

    // e.g. a copy-files convention propagated the root .env.local pointing at base
    await writeFile(join(dir, ".env.local"), "DATABASE_URL=postgres://x/base\n");
    await injectConnection({ mode: "file", targetFile: ".env.local", key: "DATABASE_URL" }, dir, "postgres://x/branch");
    expect(await readFile(join(dir, ".env.local"), "utf8")).toBe("DATABASE_URL=postgres://x/branch\n");
  });

  it("writes the shadow key alongside when a shadow connection is provided", async () => {
    const dir = await tmp();

    const outcome = await injectConnection(
      { mode: "file", targetFile: ".env.local", key: "DATABASE_URL" },
      dir,
      "postgres://x/db",
      "postgres://x/db_shadow"
    );

    expect(outcome.shadowConnectionString).toBe("postgres://x/db_shadow");
    const content = await readFile(join(dir, ".env.local"), "utf8");

    expect(content).toContain("DATABASE_URL=postgres://x/db");
    expect(content).toContain("SHADOW_DATABASE_URL=postgres://x/db_shadow");
  });

  it("refuses a target that escapes the worktree", async () => {
    const dir = await tmp();

    await expect(
      injectConnection({ mode: "file", targetFile: "../evil.env", key: "DATABASE_URL" }, dir, "postgres://x/db")
    ).rejects.toThrow(/outside the worktree/);

    await expect(
      injectConnection({ mode: "file", targetFile: "/etc/branchkit-evil.env", key: "DATABASE_URL" }, dir, "postgres://x/db")
    ).rejects.toThrow(/outside the worktree/);

    await expect(
      injectConnection({ mode: "file", targetFile: "../evil.env", key: "DATABASE_URL" }, dir, "postgres://x/db")
    ).rejects.toSatisfy(isRefusalError);
  });

  it("auto-detect writes the detected .envrc with export format", async () => {
    const dir = await tmp();

    await writeFile(join(dir, ".envrc"), "");
    const outcome = await injectConnection({ mode: "file", key: "DATABASE_URL", autoDetect: true }, dir, "postgres://x/db");

    expect(outcome.wroteFile).toBe(join(dir, ".envrc"));
    expect(await readFile(join(dir, ".envrc"), "utf8")).toBe("export DATABASE_URL=postgres://x/db\n");
  });

  it("auto-detect creates .env.local (dotenv) when no env file exists", async () => {
    const dir = await tmp();
    const outcome = await injectConnection({ mode: "file", key: "DATABASE_URL", autoDetect: true }, dir, "postgres://x/db");

    expect(outcome.wroteFile).toBe(join(dir, ".env.local"));
    expect(await readFile(join(dir, ".env.local"), "utf8")).toBe("DATABASE_URL=postgres://x/db\n");
  });

  it("explicit settings bypass detection even when other env files exist", async () => {
    const dir = await tmp();

    await writeFile(join(dir, ".envrc"), "");

    const outcome = await injectConnection(
      { mode: "file", key: "DATABASE_URL", targetFile: ".env", format: "dotenv" },
      dir,
      "postgres://x/db"
    );

    expect(outcome.wroteFile).toBe(join(dir, ".env"));
    expect(await readFile(join(dir, ".env"), "utf8")).toBe("DATABASE_URL=postgres://x/db\n");
  });

  it("command mode runs the command with the BRANCHKIT_* env vars", async () => {
    const dir = await tmp();

    const outcome = await injectConnection(
      {
        mode: "command",
        key: "DATABASE_URL",
        command: 'printf "%s|%s|%s" "$BRANCHKIT_DATABASE_URL" "$BRANCHKIT_ENV_KEY" "$BRANCHKIT_SHADOW_DATABASE_URL" > out.txt',
      },
      dir,
      "postgres://x/branch",
      "postgres://x/branch_shadow"
    );

    expect(outcome.ranCommand).toContain("printf");
    expect(await readFile(join(dir, "out.txt"), "utf8")).toBe("postgres://x/branch|DATABASE_URL|postgres://x/branch_shadow");
  });

  it("command mode names the variable it was set up with, else DATABASE_URL, and gives the command no input to wait for", async () => {
    const dir = await tmp();
    const command = 'cat > in.txt; printf "%s" "$BRANCHKIT_ENV_KEY" > out.txt';

    await injectConnection({ command, key: "PG_URL", mode: "command" }, dir, "postgres://x/db");
    expect(await readFile(join(dir, "out.txt"), "utf8")).toBe("PG_URL");
    expect(await readFile(join(dir, "in.txt"), "utf8")).toBe("");
    await injectConnection({ command, mode: "command" }, dir, "postgres://x/db");
    expect(await readFile(join(dir, "out.txt"), "utf8")).toBe("DATABASE_URL");
  });

  it("command mode surfaces a non-zero exit as a throw", async () => {
    await expect(injectConnection({ mode: "command", command: "exit 3" }, "/tmp", "postgres://x/db")).rejects.toThrow(/exited with code 3/);
  });

  it("command mode leaves BRANCHKIT_SHADOW_DATABASE_URL empty when no shadow is provided", async () => {
    const dir = await tmp();

    await injectConnection(
      { mode: "command", command: 'printf "shadow=%s" "$BRANCHKIT_SHADOW_DATABASE_URL" > out.txt' },
      dir,
      "postgres://x/db"
    );

    expect(await readFile(join(dir, "out.txt"), "utf8")).toBe("shadow=");
  });

  it("command mode rejects when the command cannot be spawned", async () => {
    // A worktree path that doesn't exist makes the spawn itself fail (bad cwd),
    // exercising the 'error' path rather than a non-zero exit.
    await expect(
      injectConnection({ mode: "command", command: "echo hi" }, "/nonexistent-branchkit-worktree", "postgres://x/db")
    ).rejects.toThrow(/ENOENT/);
  });

  it("command mode kills the whole process tree on timeout, not just sh", async () => {
    // Killing only `sh` would orphan what it started (here: the backgrounded sleep).
    // The grandchild writes its pid to a file (the command's stdout goes to our stderr).
    const dir = await tmp();
    const pidFile = join(dir, "pid.txt");

    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    let promise: Promise<unknown>;

    try {
      promise = injectConnection({ mode: "command", command: 'sleep 30 & echo "$!" > pid.txt; wait' }, dir, "postgres://x/db");
      promise.catch(() => {});

      while (!existsSync(pidFile) || (await readFile(pidFile, "utf8")).trim() === "") {
        await new Promise((resolveTick) => setImmediate(resolveTick));
      }

      vi.advanceTimersByTime(60_000);
    } finally {
      vi.useRealTimers();
    }

    const pid = Number((await readFile(pidFile, "utf8")).trim());

    await expect(promise).rejects.toThrow(/timed out/);
    await expect.poll(() => isRunning(pid)).toBe(false);
  });

  it("file mode with an empty target file writes nothing", async () => {
    const dir = await tmp();
    const outcome = await injectConnection({ mode: "file", key: "DATABASE_URL", targetFile: "" }, dir, "postgres://x/db");

    expect(outcome).toEqual({ connectionString: "postgres://x/db" });
    expect(await readdir(dir)).toEqual([]);
  });
});

describe("files a connection string must not be written to", () => {
  async function repo(): Promise<string> {
    const dir = await tmp();

    await execFileAsync("git", ["init", "-q", dir]);

    return dir;
  }

  const auto = { autoDetect: true, key: "DATABASE_URL", mode: "file" } as const;
  const fixed = { autoDetect: false, key: "DATABASE_URL", mode: "file", targetFile: ".env" } as const;

  it("passes over a tracked .envrc and writes .env.local instead", async () => {
    const dir = await repo();

    await writeFile(join(dir, ".envrc"), "layout node\n");
    await execFileAsync("git", ["-C", dir, "add", ".envrc"]);

    const outcome = await injectConnection(auto, dir, "postgres://u:pw@localhost/x");

    expect(outcome.wroteFile).toBe(join(dir, ".env.local"));
    expect(await readFile(join(dir, ".envrc"), "utf8")).toBe("layout node\n");
  });

  it("passes over a named pipe, which would never end", async () => {
    const dir = await repo();

    await execFileAsync("mkfifo", [join(dir, ".env.development.local")]);
    expect((await injectConnection(auto, dir, "postgres://x/db")).wroteFile).toBe(join(dir, ".env.local"));
  });

  it("still writes an untracked .envrc", async () => {
    const dir = await repo();

    await writeFile(join(dir, ".envrc"), "layout node\n");
    expect(detectInjectionTarget(dir)).toEqual({ format: "shell", targetFile: ".envrc" });
  });

  it("refuses when the fallback itself is tracked", async () => {
    const dir = await repo();

    await writeFile(join(dir, ".env.local"), "A=1\n");
    await execFileAsync("git", ["-C", dir, "add", ".env.local"]);

    await expect(injectConnection(auto, dir, "postgres://x/db")).rejects.toThrow("tracked by git");
    expect(await readFile(join(dir, ".env.local"), "utf8")).toBe("A=1\n");
  });

  it("writes a tracked file that was chosen explicitly, and one that is not in a repository", async () => {
    const dir = await repo();

    await writeFile(join(dir, ".env"), "A=1\n");
    await execFileAsync("git", ["-C", dir, "add", ".env"]);

    for (const path of [dir, await tmp()]) {
      expect((await injectConnection(fixed, path, "postgres://x/db")).wroteFile).toBe(join(path, ".env"));
    }

    expect(await readFile(join(dir, ".env"), "utf8")).toContain("A=1\nDATABASE_URL=");
  });

  it("never writes through a link to another checkout's file, existing or not", async () => {
    const [main, dir] = [await repo(), await repo()];

    await writeFile(join(main, ".env"), "DATABASE_URL=base\n");
    await symlink(join(main, ".env"), join(dir, ".env"));
    await symlink(join(main, "missing"), join(dir, ".env.local"));

    await expect(injectConnection(fixed, dir, "postgres://x/db")).rejects.toThrow("outside this worktree");
    await expect(injectConnection(auto, dir, "postgres://x/db")).rejects.toThrow("outside this worktree");
    expect(await readFile(join(main, ".env"), "utf8")).toBe("DATABASE_URL=base\n");
  });

  it("sees that git tracks a file with a name that is a pattern to git", async () => {
    const dir = await repo();

    await mkdir(join(dir, ":"));
    await writeFile(join(dir, ":", "t.env"), "A=1\n");
    await execFileAsync("git", ["-C", dir, "add", "-A"]);
    expect(envFileProblem(dir, ":/t.env")).toBe(":/t.env is tracked by git, so the database password would be committed");
  });

  it("refuses when git was ended before it could say anything", async () => {
    const dir = await tmp();

    await writeFile(join(dir, "git"), "#!/bin/sh\nkill -TERM $$\n", { mode: 0o755 });
    vi.stubEnv("PATH", `${dir}:${process.env.PATH}`);

    try {
      expect(() => envFileProblem(dir, ".env.local")).toThrow(/^git was ended before it could say whether .*\.env\.local is tracked/);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("sees that a submodule tracks or ignores a file, and that git tracks one whose folder is gone", async () => {
    const [dir, api] = [await repo(), await repo()];

    await writeFile(join(api, ".env"), "A=1\n");
    await writeFile(join(api, ".gitignore"), ".env.local\n");
    await execFileAsync("git", ["-C", api, "add", ".env", ".gitignore"]);
    await execFileAsync("git", ["-C", api, "-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-qm", "init"]);
    await execFileAsync("git", ["-C", dir, "-c", "protocol.file.allow=always", "submodule", "add", "-q", api, "api"]);
    expect(envFileProblem(dir, "api/.env")).toBe("api/.env is tracked by git, so the database password would be committed");
    expect(envFileProblem(dir, "api/.env.local")).toBeNull();
    expect(isIgnored(dir, "api/.env.local")).toBe(true);
    expect(isIgnored(dir, "api/.env.mine")).toBe(false);
    expect(reposNotIgnoring(dir, "api/.env.mine")).toEqual([{ file: ".env.mine", repo: join(realpathSync(dir), "api") }]);

    await mkdir(join(dir, "web"));
    await writeFile(join(dir, "web", ".env"), "A=1\n");
    await execFileAsync("git", ["-C", dir, "add", "web/.env"]);
    await rm(join(dir, "web"), { recursive: true });
    expect(envFileProblem(dir, "web/.env")).toContain("tracked by git");
  });

  it("still asks the repo around a nested one, and runs nothing that a folder with a git config names", async () => {
    const dir = await repo();

    await mkdir(join(dir, "api"));
    await writeFile(join(dir, "api", ".env"), "A=1\n");
    await execFileAsync("git", ["-C", dir, "add", "api/.env"]);
    await execFileAsync("git", ["init", "-q", join(dir, "api")]);
    expect(envFileProblem(dir, "api/.env")).toContain("tracked by git");

    const planted = join(dir, "planted");

    await execFileAsync("git", ["init", "-q", "--bare", planted]);
    await execFileAsync("git", ["-C", planted, "config", "core.bare", "false"]);
    await execFileAsync("git", ["-C", planted, "config", "core.worktree", planted]);
    const hook = join(dir, "hook.sh");

    await writeFile(hook, `#!/bin/sh\ntouch "${join(dir, "ran")}"\n`);
    await chmod(hook, 0o755);

    for (const config of [join(planted, "config"), join(dir, "api", ".git", "config")]) {
      await execFileAsync("git", ["config", "--file", config, "core.fsmonitor", hook]);
    }

    expect(envFileProblem(dir, "planted/.env")).toBeNull();
    expect(reposNotIgnoring(dir, "planted/.env")).toEqual([{ file: "planted/.env", repo: realpathSync(dir) }]);
    expect(envFileProblem(dir, "api/.env")).toContain("tracked by git");
    expect(isIgnored(dir, "api/.env")).toBe(false);
    // The repo around it tracks a file in there, so it would take a new one along too.
    await writeFile(join(dir, "api", ".gitignore"), "");
    await writeFile(join(dir, "api", ".git", "info", "exclude"), ".env.local\n");
    await writeFile(join(dir, "api", ".env.local"), "");
    await execFileAsync("git", ["-C", dir, "add", "-A", "api"]);
    expect((await execFileAsync("git", ["-C", dir, "ls-files", "api"])).stdout).toContain("api/.env.local");
    await execFileAsync("git", ["-C", dir, "rm", "-q", "--cached", "api/.env.local"]);
    expect(isIgnored(dir, "api/.env.local")).toBe(false);
    expect(reposNotIgnoring(dir, "api/.env.local")).toEqual([{ file: "api/.env.local", repo: realpathSync(dir) }]);
    expect(existsSync(join(dir, "ran"))).toBe(false);
  });

  it("sees that git ignores the file that a link leads to, also a link to its folder", async () => {
    const dir = await repo();

    await writeFile(join(dir, ".gitignore"), "/.env.local\n/conf\n/real/.env\n");
    await mkdir(join(dir, "real"));
    await writeFile(join(dir, "real", ".env"), "");
    await writeFile(join(dir, "shared.txt"), "");
    await symlink("shared.txt", join(dir, ".env.local"));
    await symlink("real", join(dir, "conf"));
    expect(isIgnored(dir, ".env.local")).toBe(false);
    expect(isIgnored(dir, "conf/.env")).toBe(true);
    expect(isIgnored(dir, "conf/.env.local")).toBe(false);
  });

  it("goes by the file that a link leads to: git tracks that one, or only the link", async () => {
    const dir = await repo();

    await writeFile(join(dir, ".env.development"), "A=1\n");
    await symlink(".env.development", join(dir, ".env.local"));
    await execFileAsync("git", ["-C", dir, "add", ".env.development"]);

    expect(envFileProblem(dir, ".env.local")).toBe(
      ".env.local is a link to .env.development, which is tracked by git, so the database password would be committed"
    );

    await expect(injectConnection(auto, dir, "postgres://x/db")).rejects.toThrow("refusing to write the connection string: .env.local is");
    expect(await readFile(join(dir, ".env.development"), "utf8")).toBe("A=1\n");

    await writeFile(join(dir, ".env"), "A=1\n");
    await mkdir(join(dir, "api"));
    await symlink("../.env", join(dir, "api", ".env"));
    await execFileAsync("git", ["-C", dir, "add", "api/.env"]);
    expect(envFileProblem(dir, "api/.env")).toBeNull();
  });

  it("never writes into git's own files, however they are reached", async () => {
    const dir = await tmp();

    execFileSync("git", ["init", "-q", dir]);
    const config = await readFile(join(dir, ".git", "config"), "utf8");

    await symlink(".git/config", join(dir, ".env.local"));
    await symlink(".git/hooks", join(dir, "conf"));

    for (const targetFile of [".git/config", ".GIT/new", ".env.local", "conf/post-merge", "packages/shop/.git"]) {
      expect(envFileProblem(dir, targetFile)).toBe(`${targetFile} is a file of git itself, which would break the repository`);
      const injection = { format: "dotenv", key: "DATABASE_URL", mode: "file", targetFile } as const;

      await expect(injectConnection(injection, dir, "postgres://x/db")).rejects.toSatisfy(isRefusalError);
    }

    expect(await readFile(join(dir, ".git", "config"), "utf8")).toBe(config);
    expect(detectInjectionTarget(dir).targetFile).toBe(".env.local");

    await expect(injectConnection({ autoDetect: true, key: "DATABASE_URL", mode: "file" }, dir, "postgres://x/db")).rejects.toThrow(
      /git itself/
    );

    expect(envFileProblem(dir, ".github/.env")).toBeNull();
  });

  it("refuses a file in a linked directory, and allows one in a directory of its own", async () => {
    const [main, dir] = [await repo(), await repo()];

    await symlink(main, join(dir, "shared"));
    await mkdir(join(dir, "app"));

    await expect(injectConnection({ ...fixed, targetFile: "shared/.env" }, dir, "postgres://x/db")).rejects.toThrow("outside");
    const outcome = await injectConnection({ ...fixed, targetFile: "app/.env" }, dir, "postgres://x/db");

    expect(outcome.wroteFile).toBe(join(dir, "app", ".env"));
  });
});
