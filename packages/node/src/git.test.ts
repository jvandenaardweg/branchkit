import type * as ChildProcess from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { promisify } from "node:util";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/** What was asked of git, without the `-C <dir>`. It is the real git that answers: a made-up answer only tests what we think it says. */
const asked = vi.hoisted((): string[][] => []);

vi.mock("node:child_process", async (importOriginal) => {
  const actual = await importOriginal<typeof ChildProcess>();

  const run = (file: string, args: string[], ...rest: object[]): unknown => {
    asked.push(args.slice(2));

    return (promisify(actual.execFile) as (...all: unknown[]) => unknown)(file, args, ...rest);
  };

  return { ...actual, execFile: Object.assign(() => undefined, { [promisify.custom]: run }) };
});

const { execFileSync } = await vi.importActual<typeof ChildProcess>("node:child_process");

import {
  askGit,
  buildFetchEnv,
  clearGitCaches,
  defaultBranchRef,
  fetchOrigin,
  fetchOutcomeLabel,
  findMainBranch,
  getBranchForPath,
  getMainWorktreeRoot,
  getWorktreeGitInfo,
  gitCommonDir,
  githubOwner,
  invalidateRepoStateCaches,
  lastFetchAt,
  listStaleWorktrees,
  listTreeDirectories,
  listTreeEntries,
  listTreeFiles,
  listWorktrees,
  originRemoteUrl,
  parseGithubOwner,
  parsePorcelainWorktrees,
  pruneWorktrees,
  readTreeFile,
  toExternalGitUrl,
} from "./git";

let dir: string;
/** On `main`, with one commit. */
let repo: string;

const git = (cwd: string, ...args: string[]): string => execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8" }).trim();

function commit(cwd: string, message: string, files: Record<string, string> = {}): string {
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(join(cwd, path, ".."), { recursive: true });
    writeFileSync(join(cwd, path), content);
  }

  git(cwd, "add", ".");
  git(cwd, "commit", "-q", "--allow-empty", "--allow-empty-message", "-m", message);

  return git(cwd, "rev-parse", "HEAD");
}

function makeRepo(name: string, branch = "main"): string {
  const path = join(dir, name);

  git(dir, "init", "-q", "-b", branch, path);

  return path;
}

/** How often git was asked for `subcommand` since the last time. */
function timesAsked(subcommand: string): number {
  const times = asked.filter((args) => args.includes(subcommand)).length;

  asked.length = 0;

  return times;
}

/** Only the clock: git itself needs the timers. */
function stopClock(): void {
  vi.useFakeTimers({ toFake: ["Date"] });
}

const pass = (ms: number): void => void vi.setSystemTime(Date.now() + ms);
const SECOND = 1000;
const MINUTE = 60 * SECOND;

beforeEach(() => {
  // Not what this machine has configured.
  vi.stubEnv("GIT_CONFIG_GLOBAL", "/dev/null");
  vi.stubEnv("GIT_CONFIG_NOSYSTEM", "1");

  for (const who of ["AUTHOR", "COMMITTER"]) {
    vi.stubEnv(`GIT_${who}_NAME`, "t");
    vi.stubEnv(`GIT_${who}_EMAIL`, "t@t");
    vi.stubEnv(`GIT_${who}_DATE`, "1700000000 +0000");
  }

  clearGitCaches();
  dir = realpathSync(mkdtempSync(join(tmpdir(), "bk-git-")));
  repo = makeRepo("repo");
  commit(repo, "one");
  asked.length = 0;
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  rmSync(dir, { force: true, recursive: true });
});

describe("parseGithubOwner", () => {
  it("extracts the owner from every github.com remote form", () => {
    for (const url of [
      "git@github.com:acme/app.git",
      "https://github.com/acme/app.git",
      "https://github.com/acme/app",
      "ssh://git@github.com/acme/app.git",
      "https://github.com/acme/app/",
      " https://GitHub.com/acme/app\n",
    ]) {
      expect(parseGithubOwner(url), url).toBe("acme");
    }

    expect(parseGithubOwner("git@github.com:a/app.git")).toBe("a");
    expect(parseGithubOwner("git@github.com:a-1/app.git")).toBe("a-1");
  });

  it("returns null for non-github or malformed remotes", () => {
    for (const url of [
      "git@gitlab.com:owner/repo.git",
      "https://example.com/foo/bar.git",
      "not a url",
      "https://github.com/acme/app/issues",
      "https://github.com/-acme/app",
      "https://github.com/acme-/app",
      "https://github.com/ac?me/app",
    ]) {
      expect(parseGithubOwner(url), url).toBeNull();
    }
  });
});

describe("toExternalGitUrl", () => {
  it("rewrites scp and ssh remotes to a browsable https url and strips .git", () => {
    expect(toExternalGitUrl("git@github.com:acme/app.git")).toBe("https://github.com/acme/app");
    expect(toExternalGitUrl(" git@github.com:acme/app.github.git\n")).toBe("https://github.com/acme/app.github");
    expect(toExternalGitUrl("ssh://git@github.com/acme/app.git")).toBe("https://github.com/acme/app");
    expect(toExternalGitUrl("ssh://github.com/acme/app.github")).toBe("https://github.com/acme/app.github");
    expect(toExternalGitUrl("git://gitlab.com/owner/repo.git")).toBe("https://gitlab.com/owner/repo");
  });

  it("normalizes http(s) remotes and leaves anything else untouched", () => {
    expect(toExternalGitUrl("https://github.com/acme/app.git")).toBe("https://github.com/acme/app");
    expect(toExternalGitUrl("HTTP://github.com/acme/app.github")).toBe("HTTP://github.com/acme/app.github");

    for (const other of ["/local/path/to/repo.git", "/local/https://x.git", "file:///ssh://a/b.git", "/a b@c:d.git"]) {
      expect(toExternalGitUrl(other)).toBe(other);
    }
  });
});

describe("askGit", () => {
  it("has what git prints, and null for what it can't answer", async () => {
    expect(await askGit(repo, "rev-parse", "--abbrev-ref", "HEAD")).toBe("main");
    expect(await askGit(repo, "config", "--get", "no.such")).toBeNull();
    expect(await askGit(join(dir, "nowhere"), "status")).toBeNull();
  });
});

describe("originRemoteUrl / githubOwner", () => {
  it("reads the origin remote, once in five minutes", async () => {
    stopClock();
    git(repo, "remote", "add", "origin", "git@github.com:acme/app.git");
    expect(await originRemoteUrl(repo)).toBe("git@github.com:acme/app.git");
    expect(await githubOwner(repo)).toBe("acme");
    git(repo, "remote", "set-url", "origin", "git@github.com:other/app.git");
    pass(5 * MINUTE - 1);
    expect(await githubOwner(repo)).toBe("acme");
    expect(timesAsked("get-url")).toBe(1);
    pass(1);
    expect(await githubOwner(repo)).toBe("other");
  });

  it("remembers that there is none too", async () => {
    expect(await originRemoteUrl(repo)).toBeNull();
    expect(await githubOwner(repo)).toBeNull();
    expect(timesAsked("get-url")).toBe(1);
  });
});

/** A clone of a repo whose default branch is `branch`. */
function cloneOf(branch: string): { clone: string; origin: string } {
  const origin = makeRepo("origin", branch);

  commit(origin, "one");
  const clone = join(dir, "clone");

  git(dir, "clone", "-q", origin, clone);

  return { clone, origin };
}

describe("defaultBranchRef", () => {
  it("is what origin's HEAD was when it was cloned, remembered per path", async () => {
    const { clone } = cloneOf("release/next");

    expect(await defaultBranchRef(clone)).toBe("origin/release/next");
    expect(await defaultBranchRef(clone)).toBe("origin/release/next");
    expect(timesAsked("symbolic-ref")).toBe(1);
  });

  it("is null without an origin, which is remembered too", async () => {
    expect(await defaultBranchRef(repo)).toBeNull();
    expect(await defaultBranchRef(repo)).toBeNull();
    expect(timesAsked("symbolic-ref")).toBe(1);
  });
});

describe("findMainBranch", () => {
  it("is origin's default branch, from here when it is there", async () => {
    const { clone } = cloneOf("trunk");

    git(clone, "switch", "-q", "-c", "main");
    expect(await findMainBranch(clone)).toEqual({ name: "trunk", ref: "refs/heads/trunk" });
    git(clone, "branch", "-q", "-D", "trunk");
    expect(await findMainBranch(clone)).toEqual({ name: "trunk", ref: "origin/trunk" });
  });

  it("takes only the name of the remote off", async () => {
    const { clone } = cloneOf("x/origin/y");

    expect(await findMainBranch(clone)).toEqual({ name: "x/origin/y", ref: "refs/heads/x/origin/y" });
  });

  it("without an origin is the configured one, main or master, whichever exists", async () => {
    git(repo, "branch", "dev");
    git(repo, "branch", "master");
    git(repo, "config", "init.defaultBranch", "dev");
    git(repo, "switch", "-q", "-c", "feature");
    expect(await findMainBranch(repo)).toEqual({ name: "dev", ref: "refs/heads/dev" });
    git(repo, "branch", "-D", "dev");
    expect(await findMainBranch(repo)).toEqual({ name: "main", ref: "refs/heads/main" });
    git(repo, "branch", "-D", "main");
    expect(await findMainBranch(repo)).toEqual({ name: "master", ref: "refs/heads/master" });
    git(repo, "branch", "-D", "master");
    expect(await findMainBranch(repo)).toBeNull();
    expect(await findMainBranch(dir)).toBeNull();
  });

  it("of a bare repository is its HEAD, since `git clone --bare` gives it no origin/HEAD, also when a tag has its name", async () => {
    const { origin } = cloneOf("develop");

    git(origin, "branch", "main");
    git(origin, "tag", "develop");
    const bare = join(dir, "bare.git");

    git(dir, "clone", "-q", "--bare", origin, bare);
    expect(await findMainBranch(bare)).toEqual({ name: "develop", ref: "refs/heads/develop" });
  });
});

describe("listTreeDirectories", () => {
  const MIGRATIONS = "prisma/migrations";

  it("has the names of the directories on a branch that is not checked out, also with other letters than ASCII", async () => {
    commit(repo, "migrations", {
      [`${MIGRATIONS}/20240101_init/migration.sql`]: "",
      [`${MIGRATIONS}/20240202_año "x"/migration.sql`]: "",
      [`${MIGRATIONS}/migration_lock.toml`]: "",
    });

    git(repo, "switch", "-q", "-c", "other", "HEAD~1");

    for (const path of [MIGRATIONS, `${MIGRATIONS}/`]) {
      expect(await listTreeDirectories(repo, "main", path)).toEqual(["20240101_init", '20240202_año "x"']);
    }

    expect(await listTreeDirectories(repo, "other", MIGRATIONS)).toEqual([]);
    // The same path, with its files: one list is not taken for the other.
    expect(await listTreeEntries(repo, "main", MIGRATIONS)).toEqual(["20240101_init", '20240202_año "x"', "migration_lock.toml"]);
    expect(await listTreeDirectories(repo, "main", MIGRATIONS)).toEqual(["20240101_init", '20240202_año "x"']);

    for (const path of [".", MIGRATIONS]) {
      expect(await listTreeFiles(repo, "main", path)).toContain(`${MIGRATIONS}/20240202_año "x"/migration.sql`);
    }
  });

  it("lists them again only when the branch has moved, and keeps no more than one answer", async () => {
    const first = commit(repo, "first", { [`${MIGRATIONS}/1/migration.sql`]: "" });

    expect(await listTreeDirectories(repo, "main", MIGRATIONS)).toEqual(["1"]);
    expect(await listTreeDirectories(repo, "main", MIGRATIONS)).toEqual(["1"]);
    expect(timesAsked("ls-tree")).toBe(1);
    commit(repo, "second", { [`${MIGRATIONS}/2/migration.sql`]: "" });
    expect(await listTreeDirectories(repo, "main", MIGRATIONS)).toEqual(["1", "2"]);
    git(repo, "reset", "-q", "--hard", first);
    expect(await listTreeDirectories(repo, "main", MIGRATIONS)).toEqual(["1"]);
    expect(timesAsked("ls-tree")).toBe(2);
  });

  it("says so when git can't, and does not take that for an answer", async () => {
    const error = vi.spyOn(console, "error").mockReturnValue();

    expect(await listTreeDirectories(repo, "nope", MIGRATIONS)).toEqual([]);
    expect(error).toHaveBeenCalledExactlyOnceWith(`git ls-tree failed for nope:${MIGRATIONS}:`, expect.stringContaining("nope"));

    // A repository that lost a file.
    commit(repo, "first", { [`${MIGRATIONS}/1/migration.sql`]: "" });
    const tree = git(repo, "rev-parse", "HEAD^{tree}");
    const object = join(repo, ".git/objects", tree.slice(0, 2), tree.slice(2));
    const content = readFileSync(object);

    rmSync(object, { force: true });
    expect(await listTreeDirectories(repo, "main", MIGRATIONS)).toEqual([]);
    expect(error).toHaveBeenCalledTimes(2);
    writeFileSync(object, content);
    expect(await listTreeDirectories(repo, "main", MIGRATIONS)).toEqual(["1"]);
  });
});

describe("readTreeFile", () => {
  const JOURNAL = "drizzle/meta/_journal.json";

  it("has the file as it is on a branch that is not checked out, byte for byte", async () => {
    commit(repo, "journal", { [JOURNAL]: '{"entries":[]}\n\n' });
    git(repo, "switch", "-q", "-c", "other", "HEAD~1");
    expect(await readTreeFile(repo, "main", JOURNAL)).toBe('{"entries":[]}\n\n');
    expect(await readTreeFile(repo, "other", JOURNAL)).toBeNull();
    expect(await readTreeFile(repo, "nope", JOURNAL)).toBeNull();
  });

  it("reads it again only when the branch has moved, also when it was not there", async () => {
    const error = vi.spyOn(console, "error").mockReturnValue();

    expect(await readTreeFile(repo, "main", JOURNAL)).toBeNull();
    expect(await readTreeFile(repo, "main", JOURNAL)).toBeNull();
    expect(timesAsked("show")).toBe(1);
    commit(repo, "journal", { [JOURNAL]: "1" });
    expect(await readTreeFile(repo, "main", JOURNAL)).toBe("1");
    expect(await readTreeFile(repo, "main", JOURNAL)).toBe("1");
    expect(timesAsked("show")).toBe(1);
    // It is no failure that a branch doesn't have it.
    expect(error).not.toHaveBeenCalled();
  });
});

describe("the worktrees of a repository", () => {
  it("are the primary one first, then the linked ones, without those whose folder is gone", async () => {
    const [detached, feature, gone, goneToo] = ["wt detached", "wt-feature", "wt-gone", "wt-gone-too"].map((name) => join(dir, name));

    git(repo, "worktree", "add", "-q", "--detach", detached);
    git(repo, "worktree", "add", "-q", "-b", "feature/refs/heads/x", feature);
    git(repo, "worktree", "add", "-q", "-b", "feature/foo", gone);
    git(repo, "worktree", "add", "-q", "--detach", goneToo);
    rmSync(gone, { recursive: true });
    rmSync(goneToo, { recursive: true });
    const head = git(repo, "rev-parse", "HEAD");

    for (const from of [repo, feature]) {
      expect(await listWorktrees(from)).toEqual([
        { branch: "main", head, isMain: true, path: repo },
        { branch: null, head, isMain: false, path: detached },
        { branch: "feature/refs/heads/x", head, isMain: false, path: feature },
      ]);

      expect(await getMainWorktreeRoot(from)).toBe(repo);
    }

    const reason = expect.stringContaining("gitdir file points to non-existent location");

    expect(await listStaleWorktrees(repo)).toEqual([
      { branch: "feature/foo", path: gone, reason },
      { branch: null, path: goneToo, reason },
    ]);

    // What git said it would remove is what goes, and what it says that it removed.
    expect(await pruneWorktrees(repo)).toEqual([
      expect.stringMatching(/^Removing worktrees\/wt-gone(-too)?: \S/),
      expect.stringMatching(/^Removing worktrees\/wt-gone(-too)?: \S/),
    ]);

    expect(await listStaleWorktrees(repo)).toEqual([]);
    expect(await pruneWorktrees(repo)).toEqual([]);
    expect(await listWorktrees(repo)).toHaveLength(3);
  });

  it("has the folder of a submodule, and no folder for a bare repository", async () => {
    git(repo, "-c", "protocol.file.allow=always", "submodule", "--quiet", "add", repo, "sub");
    expect(await getMainWorktreeRoot(join(repo, "sub"))).toBe(join(repo, "sub"));
    const bare = join(dir, "bare.git");

    git(dir, "clone", "-q", "--bare", repo, bare);
    expect(await getMainWorktreeRoot(bare)).toBe(bare);
  });

  it("can't be told outside a repository", async () => {
    await expect(getMainWorktreeRoot(dir)).rejects.toThrow("not a git repository");
    await expect(listWorktrees(dir)).rejects.toThrow("not a git repository");
  });
});

describe("parsePorcelainWorktrees", () => {
  it("reads the lines of each record, whatever follows it", () => {
    const main = { branch: "main", head: "a1", path: "/repo", prunable: false, reason: "" };
    const text = "worktree /repo\nHEAD a1\nbranch refs/heads/main";

    for (const output of [text, `${text}\n`, `${text}\n\n\n`, `\n\n${text}\n\n`, `HEAD b2\nbranch refs/heads/x\nprunable\n\n${text}`]) {
      expect(parsePorcelainWorktrees(output)).toEqual([main]);
    }

    expect(parsePorcelainWorktrees("")).toEqual([]);
    // Older versions of git give no reason, and newer ones have lines that this doesn't know.
    const locked = "worktree /wt\nHEAD a1\ndetached\nlocked in use\nprunable";

    expect(parsePorcelainWorktrees(`${text}\n\n${locked}\n`)).toEqual([
      main,
      { branch: null, head: "a1", path: "/wt", prunable: true, reason: "" },
    ]);
  });
});

describe("getBranchForPath", () => {
  it("is the branch, also without commits or with a tag of the same name, and null when it is detached", async () => {
    git(repo, "switch", "-q", "-c", "feature/foo");
    expect(await getBranchForPath(repo)).toBe("feature/foo");
    git(repo, "tag", "feature/foo");
    expect(await getBranchForPath(repo)).toBe("feature/foo");
    git(repo, "switch", "-q", "--detach");
    expect(await getBranchForPath(repo)).toBeNull();
    expect(await getBranchForPath(makeRepo("new", "first"))).toBe("first");
    await expect(getBranchForPath(dir)).rejects.toThrow("not a git repository");
  });
});

describe("getWorktreeGitInfo", () => {
  const COUNTS_TTL = 30 * SECOND;

  /** `repo` on `feature`, two commits ahead of `base` and one behind it. */
  function diverged(base: string): void {
    git(repo, "branch", "-m", "main", base);
    git(repo, "switch", "-q", "-c", "feature");
    commit(repo, "two");
    commit(repo, "three: a, b");
    git(repo, "switch", "-q", base);
    commit(repo, "other");
    git(repo, "switch", "-q", "feature");
    asked.length = 0;
  }

  it("has the last commit, what is not committed, and how far it is from the default branch", async () => {
    diverged("trunk");
    writeFileSync(join(repo, "new file"), "");
    writeFileSync(join(repo, "other"), "");
    git(repo, "add", "other");

    expect(await getWorktreeGitInfo(repo, "trunk")).toEqual({
      ahead: 2,
      behind: 1,
      dirtyCount: 2,
      lastCommitAt: 1_700_000_000,
      lastCommitSubject: "three: a, b",
    });
  });

  it("does not write to the index, which would get in the way of the user's own git", async () => {
    commit(repo, "file", { file: "1" });
    // Only its time differs: `git status` would store that it is the same.
    writeFileSync(join(repo, "file"), "1");
    const before = readFileSync(join(repo, ".git/index"));

    expect((await getWorktreeGitInfo(repo)).dirtyCount).toBe(0);
    expect(readFileSync(join(repo, ".git/index")).equals(before)).toBe(true);
    expect(asked).toContainEqual(["--no-optional-locks", "status", "--porcelain"]);
  });

  it("says that it doesn't know where there is nothing to compare with, no message, or no commit", async () => {
    git(repo, "branch", "-m", "main", "trunk");
    commit(repo, "");

    expect(await getWorktreeGitInfo(repo, "origin/develop")).toEqual({
      ahead: null,
      behind: null,
      dirtyCount: 0,
      lastCommitAt: 1_700_000_000,
      lastCommitSubject: null,
    });

    const nothing = { ahead: null, behind: null, dirtyCount: 0, lastCommitAt: null, lastCommitSubject: null };

    expect(await getWorktreeGitInfo(makeRepo("new"))).toEqual(nothing);
    expect(await getWorktreeGitInfo(dir)).toEqual(nothing);
  });

  it("asks git once in thirty seconds, per worktree and default branch", async () => {
    stopClock();
    diverged("main");
    const first = await getWorktreeGitInfo(repo);

    expect([timesAsked("status"), first.ahead]).toEqual([1, 2]);
    commit(repo, "four");
    writeFileSync(join(repo, "new file"), "");
    pass(COUNTS_TTL - 1);
    expect(await getWorktreeGitInfo(repo)).toEqual(first);
    expect(asked).toEqual([]);
    pass(1);
    expect(await getWorktreeGitInfo(repo)).toMatchObject({ ahead: 3, dirtyCount: 1, lastCommitSubject: "four" });
    expect(["status", "show", "rev-list"].map((subcommand) => asked.filter((args) => args.includes(subcommand)).length)).toEqual([1, 1, 1]);
    // Another default branch is another question, and only that one.
    asked.length = 0;
    expect(await getWorktreeGitInfo(repo, "feature")).toMatchObject({ ahead: 0, behind: 0 });
    expect(asked).toEqual([["rev-list", "--left-right", "--count", "feature...HEAD"]]);
  });

  it("remembers longer which branch there was to compare with, until that is gone", async () => {
    stopClock();
    diverged("master");
    // There is no main and no origin/main.
    expect(await getWorktreeGitInfo(repo)).toMatchObject({ ahead: 2, behind: 1 });
    expect(timesAsked("rev-list")).toBe(3);
    pass(COUNTS_TTL);
    expect(await getWorktreeGitInfo(repo)).toMatchObject({ ahead: 2, behind: 1 });
    expect(timesAsked("rev-list")).toBe(1);

    git(repo, "branch", "-m", "master", "main");
    pass(COUNTS_TTL);
    expect(await getWorktreeGitInfo(repo)).toMatchObject({ ahead: 2, behind: 1 });
    expect(timesAsked("rev-list")).toBe(2);
    pass(COUNTS_TTL);
    await getWorktreeGitInfo(repo);
    expect(timesAsked("rev-list")).toBe(1);

    // Gone, with nothing in its place: that is not remembered as one.
    git(repo, "branch", "-m", "main", "trunk");
    pass(COUNTS_TTL);
    expect(await getWorktreeGitInfo(repo)).toMatchObject({ ahead: null, behind: null });
    expect(timesAsked("rev-list")).toBe(5);
    pass(COUNTS_TTL);
    await getWorktreeGitInfo(repo);
    expect(timesAsked("rev-list")).toBe(4);
  });
});

describe("gitCommonDir", () => {
  it("is the git dir that all worktrees share, or null outside a repository", async () => {
    const linked = join(dir, "wt");

    git(repo, "worktree", "add", "-q", linked);
    mkdirSync(join(repo, "sub"));

    for (const path of [repo, join(repo, "sub"), linked]) {
      expect(await gitCommonDir(path)).toBe(join(repo, ".git"));
    }

    expect(await gitCommonDir(dir)).toBeNull();
  });
});

/** A program in the place of ssh: it writes down how it was called, then does `then`. */
function fakeSsh(name: string, then = "exit 1"): { called: () => string } {
  const path = join(dir, name);
  const log = `${path}.log`;

  writeFileSync(path, `#!/bin/sh\necho "$0 $* prompt=$GIT_TERMINAL_PROMPT" > "${log}"\n${then}\n`);
  chmodSync(path, 0o755);

  return { called: () => readFileSync(log, "utf8") };
}

describe("fetchOrigin", () => {
  it("gets what is new in origin, from a linked worktree too, and says which refs moved", async () => {
    const { clone, origin } = cloneOf("main");
    const linked = join(dir, "wt");

    git(clone, "worktree", "add", "-q", linked);
    // A fresh clone never fetched, and that is remembered as well.
    expect(await lastFetchAt(linked)).toBeNull();
    expect(await getWorktreeGitInfo(linked, "origin/main")).toMatchObject({ behind: 0 });
    const head = commit(origin, "two");

    git(origin, "branch", "new");

    const { refUpdates } = await fetchOrigin(linked, { nonInteractive: true, timeoutMs: 30_000 });

    expect(git(clone, "rev-parse", "origin/main")).toBe(head);

    expect(refUpdates).toEqual([
      expect.stringMatching(/^\S.*main\s+-> origin\/main$/),
      expect.stringMatching(/^\* \[new branch\]\s+new\s+-> origin\/new$/),
    ]);

    expect(Math.abs(((await lastFetchAt(linked)) ?? 0) - Date.now())).toBeLessThan(MINUTE);
    expect(await getWorktreeGitInfo(linked, "origin/main")).toMatchObject({ behind: 1 });
    expect((await fetchOrigin(linked)).refUpdates).toEqual([]);
  });

  it("forgets what the default branch was, which can be known only now", async () => {
    const { origin } = cloneOf("main");

    git(repo, "remote", "add", "origin", origin);
    expect(await defaultBranchRef(repo)).toBeNull();
    await fetchOrigin(repo);
    git(repo, "remote", "set-head", "origin", "main");
    expect(await defaultBranchRef(repo)).toBe("origin/main");
  });

  it("fails with what git says, and with why it was ended when that is nothing", async () => {
    await expect(fetchOrigin(repo, { nonInteractive: true })).rejects.toThrow(
      /^git fetch origin failed: fatal: 'origin' does not appear to be/
    );

    fakeSsh("ssh", "exec sleep 20");
    git(repo, "remote", "add", "origin", "ssh://host/app.git");
    git(repo, "config", "core.sshCommand", join(dir, "ssh"));
    const failure = await fetchOrigin(repo, { nonInteractive: true, timeoutMs: 300 }).catch((error: unknown) => error);

    expect(failure).toMatchObject({
      cause: { killed: true },
      message: expect.stringMatching(/^git fetch origin failed: Command failed: git /),
    });
  });

  it("is one fetch for everybody who asks meanwhile, and a new one after that", async () => {
    const { clone } = cloneOf("main");
    const first = fetchOrigin(clone);

    expect(fetchOrigin(clone)).toBe(first);
    await first;
    expect(timesAsked("fetch")).toBe(1);
    const failing = fetchOrigin(repo);

    await expect(failing).rejects.toThrow("git fetch origin failed");
    expect(fetchOrigin(repo)).not.toBe(failing);
    await expect(fetchOrigin(repo)).rejects.toThrow("git fetch origin failed");
  });

  it("has ssh and git ask nothing when nobody is there to answer", async () => {
    vi.stubEnv("GIT_SSH_COMMAND", undefined);
    vi.stubEnv("GIT_SSH", undefined);
    vi.stubEnv("GIT_TERMINAL_PROMPT", undefined);
    git(repo, "remote", "add", "origin", "ssh://host/app.git");
    vi.stubEnv("PATH", `${dir}${delimiter}${process.env.PATH}`);
    const { called } = fakeSsh("ssh");

    await expect(fetchOrigin(repo, { nonInteractive: true })).rejects.toThrow("Could not read from remote repository");
    expect(called()).toMatch(/^\S*ssh -oBatchMode=yes .*host/);
    expect(called()).toContain(" prompt=0\n");
    expect(asked.at(-1)).toEqual(["-c", "credential.interactive=false", "fetch", "origin"]);

    // The user is there.
    await expect(fetchOrigin(repo)).rejects.toThrow("Could not read from remote repository");
    expect(called()).not.toContain("BatchMode");
    expect(called()).toContain(" prompt=\n");
    expect(asked.at(-1)).toEqual(["fetch", "origin"]);
  });

  it("leaves the ssh command that the user configured as it is", async () => {
    vi.stubEnv("GIT_SSH_COMMAND", undefined);
    vi.stubEnv("GIT_SSH", undefined);
    git(repo, "remote", "add", "origin", "ssh://host/app.git");
    const { called } = fakeSsh("own-ssh");

    git(repo, "config", "core.sshCommand", `${join(dir, "own-ssh")} -i key`);
    await expect(fetchOrigin(repo, { nonInteractive: true })).rejects.toThrow("Could not read from remote repository");
    expect(called()).toMatch(/own-ssh -i key /);
    expect(called()).not.toContain("BatchMode");
  });
});

describe("buildFetchEnv", () => {
  it("adds BatchMode only when no ssh command is configured anywhere", () => {
    const quiet = { GIT_TERMINAL_PROMPT: "0", HOME: "/h" };

    expect(buildFetchEnv({ HOME: "/h" }, false)).toEqual({ ...quiet, GIT_SSH_COMMAND: "ssh -oBatchMode=yes" });
    expect(buildFetchEnv({ HOME: "/h" }, true)).toEqual(quiet);
    expect(buildFetchEnv({ GIT_SSH_COMMAND: "mine", HOME: "/h" }, false)).toEqual({ ...quiet, GIT_SSH_COMMAND: "mine" });
    expect(buildFetchEnv({ GIT_SSH: "/mine", HOME: "/h" }, false)).toEqual({ ...quiet, GIT_SSH: "/mine" });
  });
});

describe("fetchOutcomeLabel", () => {
  it.each([
    [[], "origin fetched — already up to date"],
    [["a"], "origin fetched — 1 ref updated"],
    [["a", "b"], "origin fetched — 2 refs updated"],
  ])("%j", (refUpdates, label) => {
    expect(fetchOutcomeLabel({ refUpdates })).toBe(label);
  });
});

describe("lastFetchAt", () => {
  it("is remembered for thirty seconds, also that there was none", async () => {
    stopClock();
    const { clone } = cloneOf("main");

    expect(await lastFetchAt(clone)).toBeNull();
    git(clone, "fetch", "-q");
    pass(30 * SECOND - 1);
    expect(await lastFetchAt(clone)).toBeNull();
    pass(1);
    expect(Number.isInteger(await lastFetchAt(clone))).toBe(true);
    expect(timesAsked("--git-common-dir")).toBe(2);
    expect(await lastFetchAt(dir)).toBeNull();
  });

  it("is the last one of all worktrees, which each have a FETCH_HEAD", async () => {
    const { clone } = cloneOf("main");
    const linked = join(dir, "wt");

    git(clone, "worktree", "add", "-q", linked);
    git(linked, "fetch", "-q");
    git(clone, "fetch", "-q");
    const heads = [join(clone, ".git/FETCH_HEAD"), join(clone, ".git/worktrees/wt/FETCH_HEAD")];

    for (const [newer, older] of [heads, heads.toReversed()]) {
      utimesSync(older, 1000, 1000);
      utimesSync(newer, 2000, 2000.5);

      for (const path of [clone, linked]) {
        clearGitCaches();
        expect(await lastFetchAt(path)).toBe(2_000_500);
      }
    }
  });
});

describe("invalidateRepoStateCaches", () => {
  it("has git asked again for all that another git command can have changed, but not for the rest", async () => {
    const { clone } = cloneOf("main");
    const other = join(dir, "other");

    git(dir, "clone", "-q", clone, other);

    const read = async (path: string) => {
      asked.length = 0;
      await defaultBranchRef(path);
      await getWorktreeGitInfo(path, "origin/main");
      await lastFetchAt(path);
      await originRemoteUrl(path);

      return asked.map(([first, second]) => (first.startsWith("--") ? second : first)).toSorted();
    };

    expect(await read(clone)).toHaveLength(6);
    await lastFetchAt(other);
    expect(await read(clone)).toEqual([]);

    invalidateRepoStateCaches(clone);

    // Not `remote get-url`: that is in the config.
    expect(await read(clone)).toEqual(["rev-list", "rev-parse", "show", "status", "symbolic-ref"]);
    // Another repository did not change, and what is kept per folder can't be told apart by repository.
    asked.length = 0;
    await lastFetchAt(other);
    expect(asked).toEqual([]);
  });

  it("forgets which branch there was to compare with too", async () => {
    git(repo, "branch", "-m", "main", "master");
    await getWorktreeGitInfo(repo);
    git(repo, "branch", "main");
    commit(repo, "two");
    invalidateRepoStateCaches(repo);
    expect(await getWorktreeGitInfo(repo)).toMatchObject({ ahead: 1 });
  });
});
