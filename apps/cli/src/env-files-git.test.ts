/**
 * Random repos with an env file somewhere in them, asked of git itself: after a write, does `git add -A` pick up the connection
 * string? What Branchkit says before the write has to be the same, for a password that isn't expected in a commit, and for a
 * warning that is about nothing.
 */
import { execFileSync } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { envFileProblem, isIgnored, setEnvKey } from "@branchkit/core/env-injection";
import { createRandom, type Random } from "@branchkit/node/testing/merge-random-work";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const SECRET = "postgres://me:hunter2@localhost/shop_dev_add_cart";
const SEEDS = 40;

/** The folders of a repo, with what is a repo of its own. A bracket is a pattern to git. */
const FOLDERS = [".", "apps/[id]", "nested", "nested/apps", "module"];
const FILES = [".env", ".env.local", ".envrc"];

/** What can be in an ignore file. */
const RULES = [".env*", ".env.local", "!.env", "/.env", "nested/", "*.local", "apps/**/.env", ".env"];

let tmp = "";

beforeAll(() => {
  tmp = realpathSync(mkdtempSync(join(tmpdir(), "branchkit-env-git-")));
  vi.stubEnv("GIT_CONFIG_GLOBAL", join(tmp, "gitconfig"));
  writeFileSync(join(tmp, "gitconfig"), '[user]\nname = t\nemail = t@example.com\n[protocol "file"]\nallow = always\n');
});

afterAll(() => {
  vi.unstubAllEnvs();
  rmSync(tmp, { force: true, recursive: true });
});

const git = (dir: string, ...args: string[]): string =>
  execFileSync("git", ["-C", dir, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });

/** Also for a link that leads nowhere. */
const isThere = (path: string): boolean => lstatSync(path, { throwIfNoEntry: false }) !== undefined;

const commit = (dir: string): string => git(dir, "commit", "-q", "--allow-empty", "-m", "work");

/** A new repo with a submodule and another repo in it. Returns the folder to work in, which can be a linked worktree. */
function makeRepo(random: Random, root: string): { repos: string[]; worktree: string } {
  const [repo, library] = [join(root, "repo"), join(root, "library")];
  let worktree = repo;

  for (const dir of [repo, library]) {
    git(root, "init", "-q", dir);
    commit(dir);
  }

  if (random.chance(0.3)) {
    worktree = join(root, "worktree");
    git(repo, "worktree", "add", "-q", worktree);
  }

  git(worktree, "submodule", "--quiet", "add", library, "module");
  mkdirSync(join(worktree, "apps/[id]"), { recursive: true });
  mkdirSync(join(worktree, "nested/apps"), { recursive: true });

  // The repo around it can have files in that folder from before it was one.
  if (random.chance(0.4)) {
    writeFileSync(join(worktree, "nested/readme.md"), "");
    git(worktree, "add", "-A");
  }

  if (random.chance(0.7)) {
    git(worktree, "init", "-q", "nested");
    commit(join(worktree, "nested"));
  }

  return { repos: [worktree, join(worktree, "module"), join(worktree, "nested")].filter((dir) => existsSync(join(dir, ".git"))), worktree };
}

/** Env files, some of them committed, or a link to another one, and rules that came before or after that. */
function fill(random: Random, worktree: string, repos: string[]): void {
  for (let i = 0; i < 8; i++) {
    const path = join(worktree, random.pick(FOLDERS), random.pick(FILES));

    random.pick<() => void>([
      () => writeFileSync(join(dirname(path), ".gitignore"), `${random.pick(RULES)}\n${random.pick(RULES)}\n`),
      () => isThere(path) || writeFileSync(path, "NAME=1\n"),
      () => isThere(path) || symlinkSync(join(worktree, random.pick(FOLDERS), ".env"), path),
      () => {
        const repo = random.pick(repos);

        git(repo, "add", "-A");
        commit(repo);
      },
    ])();
  }
}

/** Whether a commit of everything would have the string, in any of the repos. */
function wouldCommit(repos: string[]): boolean {
  return repos.some((repo) => {
    git(repo, "add", "-A");

    return git(repo, "diff", "--cached", "--no-ext-diff").includes(SECRET);
  });
}

describe("an env file in a random repo", () => {
  it.each(Array.from({ length: SEEDS }, (_, seed) => seed))("is what git makes of it, seed %i", (seed) => {
    const random = createRandom(seed);
    const root = join(tmp, String(seed));

    mkdirSync(root);
    const { repos, worktree } = makeRepo(random, root);

    fill(random, worktree, repos);
    const file = join(random.pick(FOLDERS), random.pick(FILES));
    const problem = envFileProblem(worktree, file);
    const written = existsSync(join(worktree, file)) ? realpathSync(join(worktree, file)) : null;

    const tracked = repos.flatMap((repo) =>
      git(repo, "ls-files", "-z")
        .split("\0")
        .map((name) => join(repo, name))
    );

    // `init` and `new` go on with a file that git only doesn't ignore yet, after a warning.
    expect(problem?.includes("tracked by git") ?? false, file).toBe(tracked.includes(String(written)));
    const ignored = isIgnored(worktree, file);

    // One in a git folder, a loop of links or a folder that is not there can't be written.
    try {
      setEnvKey(join(worktree, file), "DATABASE_URL", SECRET);
    } catch {
      expect(problem).not.toBeNull();

      return;
    }

    const status = git(worktree, "status", "--short", "--ignored");

    expect({ file, isSafe: problem === null && ignored, status }).toEqual({ file, isSafe: !wouldCommit(repos), status });
  });
});
