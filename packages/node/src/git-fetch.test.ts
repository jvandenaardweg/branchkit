import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { buildFetchEnv, clearGitCaches, fetchOrigin, lastFetchAt } from "./git";

// Unlike git.test.ts (which mocks execFile), these tests run real git against
// throwaway repos: fetchOrigin's value is the end-to-end ref movement.
const execFileAsync = promisify(execFile);

async function git(cwd: string, ...args: string[]): Promise<string> {
  const { stdout } = await execFileAsync("git", ["-C", cwd, ...args], {
    env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" },
  });
  return stdout.trim();
}

async function commit(repo: string, message: string): Promise<void> {
  await writeFile(join(repo, message), message);
  await git(repo, "add", ".");
  await git(repo, "commit", "-m", message);
}

let dir: string;

beforeEach(async () => {
  clearGitCaches();
  dir = await mkdtemp(join(tmpdir(), "branchkit-git-fetch-"));
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe("fetchOrigin", () => {
  it("advances origin/<branch> in the clone and makes lastFetchAt non-null", async () => {
    const origin = join(dir, "origin");
    const clone = join(dir, "clone");
    await git(dir, "init", "-b", "main", origin);
    await commit(origin, "one");
    await git(dir, "clone", origin, clone);
    await commit(origin, "two");
    const originHead = await git(origin, "rev-parse", "HEAD");

    // A fresh clone has never run `git fetch`, so FETCH_HEAD doesn't exist yet.
    expect(await lastFetchAt(clone)).toBeNull();
    expect(await git(clone, "rev-parse", "origin/main")).not.toBe(originHead);

    const result = await fetchOrigin(clone, { nonInteractive: true, timeoutMs: 30_000 });

    expect(await git(clone, "rev-parse", "origin/main")).toBe(originHead);
    // The result carries git's ref-update summary (real git output, so the stderr parse is exercised end-to-end)...
    expect(result.refUpdates).toEqual([expect.stringMatching(/main\s+->\s+origin\/main$/)]);
    // ...and a fetch with nothing new reports no updates.
    expect((await fetchOrigin(clone, { nonInteractive: true, timeoutMs: 30_000 })).refUpdates).toEqual([]);
    // The success path invalidated the cached null from the pre-fetch read.
    expect(await lastFetchAt(clone)).not.toBeNull();
  });

  it("rejects with git's stderr in the message when the repo has no origin remote", async () => {
    const repo = join(dir, "no-origin");
    await git(dir, "init", "-b", "main", repo);

    await expect(fetchOrigin(repo, { nonInteractive: true })).rejects.toThrow(/git fetch origin failed: .*origin/);
  });

  it("coalesces concurrent fetches of the same repoDir onto one promise", async () => {
    const origin = join(dir, "origin");
    const clone = join(dir, "clone");
    await git(dir, "init", "-b", "main", origin);
    await commit(origin, "one");
    await git(dir, "clone", origin, clone);

    const first = fetchOrigin(clone);
    const second = fetchOrigin(clone);
    expect(second).toBe(first);
    await first;

    // After settling, a new call starts a fresh fetch (the in-flight entry was cleared).
    const third = fetchOrigin(clone);
    expect(third).not.toBe(first);
    await third;
  });
});

describe("buildFetchEnv", () => {
  it("suppresses terminal prompts and forces ssh BatchMode when nothing is user-configured", () => {
    const env = buildFetchEnv({ PATH: "/usr/bin" }, false);
    expect(env.GIT_TERMINAL_PROMPT).toBe("0");
    expect(env.GIT_SSH_COMMAND).toBe("ssh -oBatchMode=yes");
    expect(env.PATH).toBe("/usr/bin");
  });

  it("leaves a user-provided GIT_SSH_COMMAND untouched", () => {
    const env = buildFetchEnv({ GIT_SSH_COMMAND: "ssh -i ~/.ssh/work" }, false);
    expect(env.GIT_SSH_COMMAND).toBe("ssh -i ~/.ssh/work");
    expect(env.GIT_TERMINAL_PROMPT).toBe("0");
  });

  it("skips BatchMode when GIT_SSH is set", () => {
    const env = buildFetchEnv({ GIT_SSH: "/usr/local/bin/my-ssh" }, false);
    expect(env.GIT_SSH_COMMAND).toBeUndefined();
  });

  it("skips BatchMode when core.sshCommand is configured in git config", () => {
    const env = buildFetchEnv({}, true);
    expect(env.GIT_SSH_COMMAND).toBeUndefined();
    expect(env.GIT_TERMINAL_PROMPT).toBe("0");
  });
});
