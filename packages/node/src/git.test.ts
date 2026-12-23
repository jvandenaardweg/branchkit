import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// git.ts wraps execFile in promisify at module load. A plain callback-style mock works
// under promisify as long as the callback's success value is the { stdout } object
// (the real execFile's promisify custom would produce the same shape).
const execFileMock = vi.hoisted(() => vi.fn());
vi.mock("node:child_process", () => ({ execFile: execFileMock }));
const statMock = vi.hoisted(() => vi.fn());
vi.mock("node:fs/promises", () => ({ stat: statMock }));

import {
  clearGitCaches,
  defaultBranchRef,
  fetchOrigin,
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
  listWorktrees,
  originRemoteUrl,
  parseGithubOwner,
  pruneWorktrees,
  readTreeFile,
  toExternalGitUrl,
} from "./git";

type GitHandler = (args: string[]) => string;

/** Route every git invocation through `handler`; throwing simulates a git failure. */
function mockGit(handler: GitHandler): void {
  execFileMock.mockImplementation(
    (_cmd: string, args: string[], callback: (err: Error | null, result?: { stdout: string; stderr: string }) => void) => {
      try {
        callback(null, { stdout: handler(args), stderr: "" });
      } catch (error) {
        callback(error as Error);
      }
    }
  );
}

function gitCalls(): string[][] {
  return execFileMock.mock.calls.map((call) => call[1] as string[]);
}

beforeEach(() => {
  execFileMock.mockReset();
  statMock.mockReset();
  clearGitCaches();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("parseGithubOwner", () => {
  it("extracts the owner from every github.com remote form", () => {
    expect(parseGithubOwner("git@github.com:acme/app.git")).toBe("acme");
    expect(parseGithubOwner("https://github.com/acme/app.git")).toBe("acme");
    expect(parseGithubOwner("https://github.com/acme/app")).toBe("acme");
    expect(parseGithubOwner("ssh://git@github.com/acme/app.git")).toBe("acme");
    expect(parseGithubOwner("https://github.com/acme/app/")).toBe("acme");
  });

  it("returns null for non-github or malformed remotes", () => {
    expect(parseGithubOwner("git@gitlab.com:owner/repo.git")).toBeNull();
    expect(parseGithubOwner("https://example.com/foo/bar.git")).toBeNull();
    expect(parseGithubOwner("not a url")).toBeNull();
  });
});

describe("toExternalGitUrl", () => {
  it("rewrites scp and ssh remotes to a browsable https url and strips .git", () => {
    expect(toExternalGitUrl("git@github.com:acme/app.git")).toBe("https://github.com/acme/app");
    expect(toExternalGitUrl("ssh://git@github.com/acme/app.git")).toBe("https://github.com/acme/app");
    expect(toExternalGitUrl("git://gitlab.com/owner/repo.git")).toBe("https://gitlab.com/owner/repo");
  });

  it("normalizes http(s) remotes and leaves anything else untouched", () => {
    expect(toExternalGitUrl("https://github.com/acme/app.git")).toBe("https://github.com/acme/app");
    expect(toExternalGitUrl("https://github.com/acme/app")).toBe("https://github.com/acme/app");
    expect(toExternalGitUrl("/local/path/to/repo")).toBe("/local/path/to/repo");
  });
});

describe("originRemoteUrl / githubOwner", () => {
  it("reads and caches the origin remote url per repo dir", async () => {
    mockGit((args) => {
      if (args.includes("remote") && args.includes("get-url")) {
        return "git@github.com:acme/app.git\n";
      }
      throw new Error(`unexpected git call: ${args.join(" ")}`);
    });

    expect(await originRemoteUrl("/repo")).toBe("git@github.com:acme/app.git");
    expect(await originRemoteUrl("/repo")).toBe("git@github.com:acme/app.git");
    expect(execFileMock).toHaveBeenCalledTimes(1);
    expect(await githubOwner("/repo")).toBe("acme");
  });

  it("caches a missing origin as null (no repeated git calls)", async () => {
    mockGit(() => {
      throw new Error("fatal: No such remote 'origin'");
    });

    expect(await originRemoteUrl("/repo")).toBeNull();
    expect(await githubOwner("/repo")).toBeNull();
    expect(execFileMock).toHaveBeenCalledTimes(1);
  });

  it("treats blank stdout from a successful get-url as no remote", async () => {
    mockGit((args) => {
      if (args.includes("remote") && args.includes("get-url")) {
        return "  \n";
      }
      throw new Error(`unexpected git call: ${args.join(" ")}`);
    });

    expect(await originRemoteUrl("/repo")).toBeNull();
  });
});

describe("defaultBranchRef", () => {
  it("caches the resolved ref per worktree path", async () => {
    mockGit((args) => {
      if (args.includes("symbolic-ref")) {
        return "refs/remotes/origin/develop\n";
      }
      throw new Error(`unexpected git call: ${args.join(" ")}`);
    });

    expect(await defaultBranchRef("/wt")).toBe("origin/develop");
    expect(await defaultBranchRef("/wt")).toBe("origin/develop");
    expect(execFileMock).toHaveBeenCalledTimes(1);

    // A different path is its own cache entry.
    expect(await defaultBranchRef("/other")).toBe("origin/develop");
    expect(execFileMock).toHaveBeenCalledTimes(2);
  });

  it("caches a failed lookup as null (negative caching)", async () => {
    mockGit(() => {
      throw new Error("no origin/HEAD");
    });

    expect(await defaultBranchRef("/wt")).toBeNull();
    expect(await defaultBranchRef("/wt")).toBeNull();
    expect(execFileMock).toHaveBeenCalledTimes(1);
  });

  it("resolves to null when symbolic-ref yields an empty ref", async () => {
    mockGit((args) => {
      if (args.includes("symbolic-ref")) {
        return "refs/remotes/\n";
      }
      throw new Error(`unexpected git call: ${args.join(" ")}`);
    });

    expect(await defaultBranchRef("/wt")).toBeNull();
  });
});

describe("findMainBranch", () => {
  /** A repo with these refs, origin's default branch and `init.defaultBranch`. */
  function repoWith(refs: string[], origin: string | null, configured: string | null, bareHead?: string): void {
    clearGitCaches();
    mockGit((args) => {
      if (args.includes("--is-bare-repository")) {
        return bareHead === undefined ? "false\nmain\n" : `true\n${bareHead}\n`;
      }
      const answer = args.includes("symbolic-ref")
        ? origin
        : args.includes("config")
          ? configured
          : refs.find((ref) => args.some((arg) => arg.startsWith(ref)));
      if (!answer) {
        throw new Error("none");
      }
      return `${answer}\n`;
    });
  }

  it("is origin's default branch, from here when it is there", async () => {
    repoWith(["refs/heads/trunk", "refs/heads/main"], "origin/trunk", "main");
    expect(await findMainBranch("/repo")).toEqual({ name: "trunk", ref: "refs/heads/trunk" });
    repoWith(["refs/heads/main"], "origin/trunk", null);
    expect(await findMainBranch("/repo")).toEqual({ name: "trunk", ref: "origin/trunk" });
  });

  it("without an origin is the configured one, main or master, whichever exists", async () => {
    repoWith(["refs/heads/dev", "refs/heads/main"], null, "dev");
    expect(await findMainBranch("/repo")).toEqual({ name: "dev", ref: "refs/heads/dev" });
    repoWith(["refs/heads/master"], null, "dev");
    expect(await findMainBranch("/repo")).toEqual({ name: "master", ref: "refs/heads/master" });
    repoWith(["refs/heads/other"], null, null);
    expect(await findMainBranch("/repo")).toBeNull();
    // `git clone --bare` gives it no origin/HEAD, but the HEAD of origin itself.
    repoWith(["refs/heads/develop", "refs/heads/main"], null, null, "develop");
    expect(await findMainBranch("/repo")).toEqual({ name: "develop", ref: "refs/heads/develop" });
  });
});

describe("listTreeDirectories", () => {
  it("appends a trailing slash to the tree path and reduces entries to their basename", async () => {
    mockGit((args) => {
      if (args.includes("rev-parse")) {
        return "abc123\n";
      }
      if (args.includes("ls-tree")) {
        return "prisma/migrations/20240101_init\nprisma/migrations/20240202_more\n";
      }
      throw new Error(`unexpected git call: ${args.join(" ")}`);
    });

    const entries = await listTreeDirectories("/repo", "HEAD", "prisma/migrations");

    expect(entries).toEqual(["20240101_init", "20240202_more"]);
    expect(gitCalls()[1]).toEqual(["-C", "/repo", "ls-tree", "--name-only", "-d", "HEAD", "--", "prisma/migrations/"]);
  });

  it("passes a tree path that already ends with a trailing slash through unchanged", async () => {
    mockGit((args) => {
      if (args.includes("rev-parse")) {
        return "abc123\n";
      }
      if (args.includes("ls-tree")) {
        return "";
      }
      throw new Error(`unexpected git call: ${args.join(" ")}`);
    });

    expect(await listTreeDirectories("/repo", "HEAD", "prisma/migrations/")).toEqual([]);
    expect(gitCalls()[1]).toEqual(["-C", "/repo", "ls-tree", "--name-only", "-d", "HEAD", "--", "prisma/migrations/"]);
  });

  it("returns [] for a non-existent path (empty output, zero exit)", async () => {
    mockGit((args) => {
      if (args.includes("rev-parse")) {
        return "abc123\n";
      }
      if (args.includes("ls-tree")) {
        return "\n";
      }
      throw new Error(`unexpected git call: ${args.join(" ")}`);
    });

    expect(await listTreeDirectories("/repo", "HEAD", "no/such/dir")).toEqual([]);
  });

  it("caches entries per resolved commit SHA and re-fetches when the ref moves", async () => {
    let sha = "abc123";
    mockGit((args) => {
      if (args.includes("rev-parse")) {
        return `${sha}\n`;
      }
      if (args.includes("ls-tree")) {
        return `prisma/migrations/20240101_init_${sha}\n`;
      }
      throw new Error(`unexpected git call: ${args.join(" ")}`);
    });

    expect(await listTreeDirectories("/repo", "HEAD", "prisma/migrations")).toEqual(["20240101_init_abc123"]);
    expect(await listTreeDirectories("/repo", "HEAD", "prisma/migrations")).toEqual(["20240101_init_abc123"]);
    // Second call resolved the SHA again but served ls-tree from the cache.
    expect(gitCalls().filter((args) => args.includes("ls-tree"))).toHaveLength(1);

    sha = "def456";
    expect(await listTreeDirectories("/repo", "HEAD", "prisma/migrations")).toEqual(["20240101_init_def456"]);
    expect(gitCalls().filter((args) => args.includes("ls-tree"))).toHaveLength(2);
  });

  it("replaces the cache entry when the ref moves instead of retaining old-SHA entries", async () => {
    let sha = "abc123";
    mockGit((args) => {
      if (args.includes("rev-parse")) {
        return `${sha}\n`;
      }
      if (args.includes("ls-tree")) {
        return `prisma/migrations/20240101_init_${sha}\n`;
      }
      throw new Error(`unexpected git call: ${args.join(" ")}`);
    });

    await listTreeDirectories("/repo", "HEAD", "prisma/migrations");
    sha = "def456";
    await listTreeDirectories("/repo", "HEAD", "prisma/migrations");
    // Moving BACK to the first SHA must re-run ls-tree: the entry was overwritten,
    // not kept alongside — one entry per path, so entries can't pile up per commit.
    sha = "abc123";
    expect(await listTreeDirectories("/repo", "HEAD", "prisma/migrations")).toEqual(["20240101_init_abc123"]);
    expect(gitCalls().filter((args) => args.includes("ls-tree"))).toHaveLength(3);
  });

  it("logs and returns [] on a genuine git failure (bad ref)", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    mockGit(() => {
      throw new Error("fatal: bad revision 'nope'");
    });

    expect(await listTreeDirectories("/repo", "nope", "prisma/migrations")).toEqual([]);
    expect(errorSpy).toHaveBeenCalledWith(
      expect.stringContaining("git ls-tree failed for nope:prisma/migrations:"),
      "fatal: bad revision 'nope'"
    );

    errorSpy.mockRestore();
  });

  it("logs the raw thrown value when the failure isn't an Error instance", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    execFileMock.mockImplementation((_cmd: string, _args: string[], callback: (err: unknown) => void) => {
      callback("not-an-error-instance");
    });

    expect(await listTreeDirectories("/repo", "HEAD", "prisma/migrations")).toEqual([]);
    expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining("git ls-tree failed for"), "not-an-error-instance");

    errorSpy.mockRestore();
  });
});

describe("readTreeFile", () => {
  it("returns the file content at the given ref", async () => {
    mockGit((args) => {
      if (args.includes("rev-parse")) {
        return "abc123\n";
      }
      if (args.includes("show")) {
        return '{"entries":[]}';
      }
      throw new Error(`unexpected git call: ${args.join(" ")}`);
    });

    expect(await readTreeFile("/repo", "HEAD", "drizzle/meta/_journal.json")).toBe('{"entries":[]}');
    expect(gitCalls()[1]).toEqual(["-C", "/repo", "show", "HEAD:drizzle/meta/_journal.json"]);
  });

  it("caches content per resolved commit SHA, including a missing-path null", async () => {
    let showCalls = 0;
    mockGit((args) => {
      if (args.includes("rev-parse")) {
        return "abc123\n";
      }
      if (args.includes("show")) {
        showCalls += 1;
        if (String(args.at(-1)).includes("missing.json")) {
          throw new Error("fatal: path 'missing.json' does not exist in 'HEAD'");
        }
        return '{"entries":[]}';
      }
      throw new Error(`unexpected git call: ${args.join(" ")}`);
    });

    expect(await readTreeFile("/repo", "HEAD", "drizzle/meta/_journal.json")).toBe('{"entries":[]}');
    expect(await readTreeFile("/repo", "HEAD", "drizzle/meta/_journal.json")).toBe('{"entries":[]}');
    expect(await readTreeFile("/repo", "HEAD", "missing.json")).toBeNull();
    expect(await readTreeFile("/repo", "HEAD", "missing.json")).toBeNull();
    expect(showCalls).toBe(2);
  });

  it("returns null without logging when the path is missing on the ref", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    mockGit(() => {
      throw new Error("fatal: path 'drizzle/meta/_journal.json' does not exist in 'HEAD'");
    });

    expect(await readTreeFile("/repo", "HEAD", "drizzle/meta/_journal.json")).toBeNull();
    expect(errorSpy).not.toHaveBeenCalled();

    errorSpy.mockRestore();
  });

  it("returns null for a bad ref", async () => {
    mockGit(() => {
      throw new Error("fatal: bad revision 'nope'");
    });

    expect(await readTreeFile("/repo", "nope", "drizzle/meta/_journal.json")).toBeNull();
  });
});

describe("listStaleWorktrees", () => {
  it("keeps only prunable entries, capturing path, branch, and reason", async () => {
    mockGit((args) => {
      if (args.includes("list")) {
        return [
          "worktree /repo",
          "HEAD abc123",
          "branch refs/heads/main",
          "",
          "worktree /repo/wt-gone",
          "HEAD def456",
          "branch refs/heads/feature/foo",
          "prunable gitdir file points to non-existent location",
          "",
        ].join("\n");
      }
      throw new Error(`unexpected git call: ${args.join(" ")}`);
    });

    const stale = await listStaleWorktrees("/repo");

    // The live main worktree is excluded; only the prunable one is returned.
    expect(stale).toEqual([{ branch: "feature/foo", path: "/repo/wt-gone", reason: "gitdir file points to non-existent location" }]);
    expect(gitCalls()[0]).toEqual(["-C", "/repo", "worktree", "list", "--porcelain"]);
  });

  it("reads a detached prunable worktree and tolerates a reasonless prunable line", async () => {
    mockGit((args) => {
      if (args.includes("list")) {
        return ["worktree /repo/wt-detached", "HEAD 789abc", "detached", "prunable", ""].join("\n");
      }
      throw new Error(`unexpected git call: ${args.join(" ")}`);
    });

    expect(await listStaleWorktrees("/repo")).toEqual([{ branch: null, path: "/repo/wt-detached", reason: "" }]);
  });

  it("returns [] when nothing is prunable", async () => {
    mockGit((args) => {
      if (args.includes("list")) {
        return "worktree /repo\nHEAD abc123\nbranch refs/heads/main\n";
      }
      throw new Error(`unexpected git call: ${args.join(" ")}`);
    });

    expect(await listStaleWorktrees("/repo")).toEqual([]);
  });
});

describe("getWorktreeGitInfo", () => {
  /** Serves last-commit + status; rev-list succeeds only for refs in `working`. */
  function worktreeHandler(working: Set<string>): GitHandler {
    return (args) => {
      if (args.includes("show")) {
        return "1700000000\0subject line\n";
      }
      if (args.includes("status")) {
        return " M file.ts\n";
      }
      if (args.includes("rev-list")) {
        const range = args[args.length - 1];
        const base = range.replace("...HEAD", "");
        if (!working.has(base)) {
          throw new Error(`unknown revision ${base}`);
        }
        return "1\t2\n";
      }
      throw new Error(`unexpected git call: ${args.join(" ")}`);
    };
  }

  it("passes --no-optional-locks BEFORE the status subcommand (git-level flag)", async () => {
    mockGit(worktreeHandler(new Set(["main"])));

    await getWorktreeGitInfo("/wt", null);

    const statusCall = gitCalls().find((args) => args.includes("status"));
    expect(statusCall).toEqual(["-C", "/wt", "--no-optional-locks", "status", "--porcelain"]);
  });

  it("serves dirty count, last commit, AND ahead/behind from the short TTL cache", async () => {
    mockGit(worktreeHandler(new Set(["main"])));

    const first = await getWorktreeGitInfo("/wt", null);
    const second = await getWorktreeGitInfo("/wt", null);
    expect(second).toEqual(first);
    // All three per-worktree signals ran once — nothing repeats inside the TTL.
    expect(gitCalls().filter((args) => args.includes("status"))).toHaveLength(1);
    expect(gitCalls().filter((args) => args.includes("show"))).toHaveLength(1);
    expect(gitCalls().filter((args) => args.includes("rev-list"))).toHaveLength(1);

    clearGitCaches();
    await getWorktreeGitInfo("/wt", null);
    expect(gitCalls().filter((args) => args.includes("status"))).toHaveLength(2);
    expect(gitCalls().filter((args) => args.includes("show"))).toHaveLength(2);
    expect(gitCalls().filter((args) => args.includes("rev-list"))).toHaveLength(2);
  });

  it("caches the winning ahead/behind candidate: post-TTL refresh runs one rev-list, not the candidate walk", async () => {
    vi.useFakeTimers();
    const working = new Set(["master"]);
    mockGit(worktreeHandler(working));

    // First call walks the candidates: main ✗, origin/main ✗, master ✓.
    const first = await getWorktreeGitInfo("/wt", null);
    expect(first).toMatchObject({ ahead: 2, behind: 1, dirtyCount: 1, lastCommitAt: 1_700_000_000, lastCommitSubject: "subject line" });
    expect(gitCalls().filter((args) => args.includes("rev-list"))).toHaveLength(3);

    // Past the counts TTL (but inside the winner's longer TTL): the refresh goes
    // straight to the cached winner — exactly one more rev-list.
    vi.advanceTimersByTime(31_000);
    await getWorktreeGitInfo("/wt", null);
    expect(gitCalls().filter((args) => args.includes("rev-list"))).toHaveLength(4);
  });

  it("falls back to the full candidate loop when the cached winner starts failing", async () => {
    vi.useFakeTimers();
    const working = new Set(["master"]);
    mockGit(worktreeHandler(working));

    await getWorktreeGitInfo("/wt", null); // winner: master

    working.delete("master");
    working.add("main");
    vi.advanceTimersByTime(31_000); // expire the cached counts, keep the winner
    const info = await getWorktreeGitInfo("/wt", null);
    expect(info).toMatchObject({ ahead: 2, behind: 1 }); // recovered via main

    // And the new winner is cached: one more rev-list only on the next refresh.
    vi.advanceTimersByTime(31_000);
    const before = gitCalls().filter((args) => args.includes("rev-list")).length;
    await getWorktreeGitInfo("/wt", null);
    expect(gitCalls().filter((args) => args.includes("rev-list"))).toHaveLength(before + 1);
  });

  it("returns null ahead/behind when no candidate resolves (and does not cache a winner)", async () => {
    vi.useFakeTimers();
    mockGit(worktreeHandler(new Set()));

    const info = await getWorktreeGitInfo("/wt", "origin/develop");
    expect(info).toMatchObject({ ahead: null, behind: null });

    // The null result rides the counts TTL; past it, no winner was cached, so the
    // next refresh walks the candidates again.
    vi.advanceTimersByTime(31_000);
    const before = gitCalls().filter((args) => args.includes("rev-list")).length;
    await getWorktreeGitInfo("/wt", "origin/develop");
    expect(gitCalls().filter((args) => args.includes("rev-list"))).toHaveLength(before * 2);
  });

  it("falls back to null commit info and zero dirty count when git fails for those signals", async () => {
    mockGit((args) => {
      if (args.includes("show")) {
        throw new Error("bad object HEAD");
      }
      if (args.includes("status")) {
        throw new Error("not a git repository");
      }
      if (args.includes("rev-list")) {
        return "0\t0\n";
      }
      throw new Error(`unexpected git call: ${args.join(" ")}`);
    });

    const info = await getWorktreeGitInfo("/wt", "main");
    expect(info).toEqual({ ahead: 0, behind: 0, dirtyCount: 0, lastCommitAt: null, lastCommitSubject: null });
  });

  it("treats an empty commit timestamp and subject as null", async () => {
    mockGit((args) => {
      if (args.includes("show")) {
        return "\0\n";
      }
      if (args.includes("status")) {
        return "\n";
      }
      if (args.includes("rev-list")) {
        return "3\t4\n";
      }
      throw new Error(`unexpected git call: ${args.join(" ")}`);
    });

    const info = await getWorktreeGitInfo("/wt", "main");
    expect(info).toMatchObject({ lastCommitAt: null, lastCommitSubject: null, dirtyCount: 0 });
  });

  it("maps unparseable rev-list output to null ahead/behind counts", async () => {
    mockGit((args) => {
      if (args.includes("show")) {
        return "1700000000\0subject line\n";
      }
      if (args.includes("status")) {
        return "\n";
      }
      if (args.includes("rev-list")) {
        return "left right\n";
      }
      throw new Error(`unexpected git call: ${args.join(" ")}`);
    });

    const info = await getWorktreeGitInfo("/wt", "main");
    expect(info).toMatchObject({ ahead: null, behind: null });
  });
});

describe("getMainWorktreeRoot", () => {
  it("returns the first porcelain worktree path", async () => {
    mockGit((args) => {
      if (args.includes("list")) {
        return ["worktree /repo", "HEAD abc123", "branch refs/heads/main", "", "worktree /repo/wt-a", "HEAD def456", ""].join("\n");
      }
      throw new Error(`unexpected git call: ${args.join(" ")}`);
    });

    expect(await getMainWorktreeRoot("/repo")).toBe("/repo");
    expect(gitCalls()[0]).toEqual(["-C", "/repo", "worktree", "list", "--porcelain"]);
  });

  it("falls back to rev-parse --show-toplevel when the porcelain has no worktree line", async () => {
    mockGit((args) => {
      if (args.includes("list")) {
        return "\n";
      }
      if (args.includes("rev-parse")) {
        return "/repo/top-level\n";
      }
      throw new Error(`unexpected git call: ${args.join(" ")}`);
    });

    expect(await getMainWorktreeRoot("/repo")).toBe("/repo/top-level");
    expect(gitCalls()[1]).toEqual(["-C", "/repo", "rev-parse", "--show-toplevel"]);
  });
});

describe("listWorktrees", () => {
  it("parses porcelain entries, flags the first as main, and drops prunable ones", async () => {
    mockGit((args) => {
      if (args.includes("list")) {
        return [
          "worktree /repo",
          "HEAD abc123",
          "branch refs/heads/main",
          "",
          "worktree /repo/wt-detached",
          "HEAD def456",
          "detached",
          "",
          "worktree /repo/wt-gone",
          "HEAD 789abc",
          "branch refs/heads/feature/foo",
          "prunable gitdir file points to non-existent location",
          "",
        ].join("\n");
      }
      throw new Error(`unexpected git call: ${args.join(" ")}`);
    });

    const worktrees = await listWorktrees("/repo");

    expect(worktrees).toEqual([
      { branch: "main", head: "abc123", isMain: true, path: "/repo" },
      { branch: null, head: "def456", isMain: false, path: "/repo/wt-detached" },
    ]);
  });

  it("flushes a trailing entry that has no terminating blank line", async () => {
    mockGit((args) => {
      if (args.includes("list")) {
        return "worktree /repo\nHEAD abc123\nbranch refs/heads/main";
      }
      throw new Error(`unexpected git call: ${args.join(" ")}`);
    });

    expect(await listWorktrees("/repo")).toEqual([{ branch: "main", head: "abc123", isMain: true, path: "/repo" }]);
  });

  it("ignores leading and repeated blank lines that precede any worktree entry", async () => {
    mockGit((args) => {
      if (args.includes("list")) {
        return ["", "", "worktree /repo", "HEAD abc123", "branch refs/heads/main", "", ""].join("\n");
      }
      throw new Error(`unexpected git call: ${args.join(" ")}`);
    });

    expect(await listWorktrees("/repo")).toEqual([{ branch: "main", head: "abc123", isMain: true, path: "/repo" }]);
  });
});

describe("getBranchForPath", () => {
  it("returns the trimmed abbreviated ref of HEAD", async () => {
    mockGit((args) => {
      if (args.includes("rev-parse")) {
        return "feature/foo\n";
      }
      throw new Error(`unexpected git call: ${args.join(" ")}`);
    });

    expect(await getBranchForPath("/wt")).toBe("feature/foo");
    expect(gitCalls()[0]).toEqual(["-C", "/wt", "rev-parse", "--abbrev-ref", "HEAD"]);
  });

  it("returns null for a detached HEAD", async () => {
    mockGit(() => "HEAD\n");

    expect(await getBranchForPath("/wt")).toBeNull();
  });
});

describe("pruneWorktrees", () => {
  it("returns the non-empty trimmed verbose prune lines", async () => {
    mockGit((args) => {
      if (args.includes("prune")) {
        return "Removing worktrees/wt-a: gitdir file points to non-existent location\n\n  Removing worktrees/wt-b\n";
      }
      throw new Error(`unexpected git call: ${args.join(" ")}`);
    });

    expect(await pruneWorktrees("/repo")).toEqual([
      "Removing worktrees/wt-a: gitdir file points to non-existent location",
      "Removing worktrees/wt-b",
    ]);
    expect(gitCalls()[0]).toEqual(["-C", "/repo", "worktree", "prune", "--verbose"]);
  });
});

describe("fetchOrigin non-interactive env (core.sshCommand gate)", () => {
  // These need the 4-arg execFile signature (cmd, args, options, callback) that the
  // promisified call uses once options are passed — the plain mockGit helper above
  // only models the 3-arg form. End-to-end fetch behavior lives in git-fetch.test.ts;
  // this covers the git-config read that decides whether BatchMode is forced.
  function mockGitCapturing(handler: GitHandler): Array<{ args: string[]; options?: { env?: NodeJS.ProcessEnv; timeout?: number } }> {
    const captured: Array<{ args: string[]; options?: { env?: NodeJS.ProcessEnv; timeout?: number } }> = [];
    execFileMock.mockImplementation((_cmd: string, args: string[], optionsOrCallback: unknown, maybeCallback: unknown) => {
      const callback = (typeof optionsOrCallback === "function" ? optionsOrCallback : maybeCallback) as (
        err: Error | null,
        result?: { stdout: string; stderr: string }
      ) => void;
      captured.push({ args, options: typeof optionsOrCallback === "function" ? undefined : (optionsOrCallback as never) });
      try {
        callback(null, { stdout: handler(args), stderr: "" });
      } catch (error) {
        callback(error as Error);
      }
    });
    return captured;
  }

  it("forces BatchMode + prompt suppression when core.sshCommand is unset", async () => {
    const captured = mockGitCapturing((args) => {
      if (args.includes("config")) {
        throw new Error("exit 1"); // `git config --get` exits non-zero for an unset key
      }
      if (args.includes("fetch")) {
        return "";
      }
      throw new Error(`unexpected git call: ${args.join(" ")}`);
    });

    await fetchOrigin("/repo", { nonInteractive: true, timeoutMs: 5000 });

    expect(captured[0].args).toEqual(["-C", "/repo", "config", "--get", "core.sshCommand"]);
    const fetch = captured.find((call) => call.args.includes("fetch"));
    expect(fetch?.args).toEqual(["-C", "/repo", "-c", "credential.interactive=false", "fetch", "origin"]);
    expect(fetch?.options?.env?.GIT_TERMINAL_PROMPT).toBe("0");
    expect(fetch?.options?.env?.GIT_SSH_COMMAND).toBe("ssh -oBatchMode=yes");
    expect(fetch?.options?.timeout).toBe(5000);
  });

  it("never clobbers a user-configured core.sshCommand with BatchMode", async () => {
    vi.stubEnv("GIT_SSH_COMMAND", "");
    const captured = mockGitCapturing((args) => {
      if (args.includes("config")) {
        return "ssh -i ~/.ssh/work\n";
      }
      if (args.includes("fetch")) {
        return "";
      }
      throw new Error(`unexpected git call: ${args.join(" ")}`);
    });

    await fetchOrigin("/repo", { nonInteractive: true });

    const fetch = captured.find((call) => call.args.includes("fetch"));
    expect(fetch?.options?.env?.GIT_TERMINAL_PROMPT).toBe("0");
    expect(fetch?.options?.env?.GIT_SSH_COMMAND).toBeFalsy();
    vi.unstubAllEnvs();
  });

  it("skips the config probe entirely for an interactive fetch (inherited env, no timeout)", async () => {
    const captured = mockGitCapturing((args) => {
      if (args.includes("fetch")) {
        return "";
      }
      throw new Error(`unexpected git call: ${args.join(" ")}`);
    });

    await fetchOrigin("/repo");

    expect(captured.some((call) => call.args.includes("config"))).toBe(false);
    expect(captured[0].args).toEqual(["-C", "/repo", "fetch", "origin"]);
    expect(captured[0].options).toEqual({});
  });
});

describe("lastFetchAt", () => {
  it("stats FETCH_HEAD in the common gitdir, resolved against the repo dir", async () => {
    mockGit((args) => {
      if (args.includes("--git-common-dir")) {
        return ".git\n";
      }
      throw new Error(`unexpected git call: ${args.join(" ")}`);
    });
    statMock.mockResolvedValue({ mtimeMs: 1_752_800_000_123.7 });

    expect(await lastFetchAt("/repo")).toBe(1_752_800_000_123);
    expect(gitCalls()[0]).toEqual(["-C", "/repo", "rev-parse", "--git-common-dir"]);
    expect(statMock).toHaveBeenCalledWith("/repo/.git/FETCH_HEAD");
  });

  it("returns null when the repo never fetched (no FETCH_HEAD)", async () => {
    mockGit(() => ".git\n");
    statMock.mockRejectedValue(Object.assign(new Error("ENOENT"), { code: "ENOENT" }));

    expect(await lastFetchAt("/repo")).toBeNull();
  });

  it("caches per repo dir (negative results too)", async () => {
    mockGit(() => ".git\n");
    statMock.mockRejectedValue(new Error("ENOENT"));

    await lastFetchAt("/repo");
    await lastFetchAt("/repo");
    expect(execFileMock).toHaveBeenCalledTimes(1);
  });
});

describe("gitCommonDir", () => {
  it("resolves git's relative output against the repo dir", async () => {
    mockGit((args) => {
      if (args.includes("--git-common-dir")) {
        return ".git\n";
      }
      throw new Error(`unexpected git call: ${args.join(" ")}`);
    });

    expect(await gitCommonDir("/repo")).toBe("/repo/.git");
    expect(gitCalls()[0]).toEqual(["-C", "/repo", "rev-parse", "--git-common-dir"]);
  });

  it("passes an absolute output through (a linked worktree names the main repo's gitdir)", async () => {
    mockGit(() => "/repo/.git\n");

    expect(await gitCommonDir("/worktrees/feature")).toBe("/repo/.git");
  });

  it("returns null when repoDir is not a git repo", async () => {
    mockGit(() => {
      throw new Error("fatal: not a git repository");
    });

    expect(await gitCommonDir("/nowhere")).toBeNull();
  });
});

describe("invalidateRepoStateCaches", () => {
  /** Serves every lookup this test primes; `working` gates rev-list like the worktree suite. */
  const handler: GitHandler = (args) => {
    if (args.includes("symbolic-ref")) {
      return "refs/remotes/origin/main\n";
    }
    if (args.includes("show")) {
      return "1700000000\0subject line\n";
    }
    if (args.includes("status")) {
      return " M file.ts\n";
    }
    if (args.includes("rev-list")) {
      return "1\t2\n";
    }
    if (args.includes("--git-common-dir")) {
      return ".git\n";
    }
    if (args.includes("remote") && args.includes("get-url")) {
      return "git@github.com:acme/app.git\n";
    }
    throw new Error(`unexpected git call: ${args.join(" ")}`);
  };

  it("re-fetches repo state after invalidation while sparing config-driven and other-repo caches", async () => {
    mockGit(handler);
    statMock.mockResolvedValue({ mtimeMs: 1_752_800_000_000 });

    await defaultBranchRef("/wt");
    await getWorktreeGitInfo("/wt", "origin/main");
    await lastFetchAt("/repo");
    await lastFetchAt("/other");
    await originRemoteUrl("/repo");
    execFileMock.mockClear();

    invalidateRepoStateCaches("/repo");

    // Repo-state lookups miss their caches and hit git again…
    await defaultBranchRef("/wt");
    await getWorktreeGitInfo("/wt", "origin/main");
    await lastFetchAt("/repo");
    expect(gitCalls().length).toBeGreaterThan(0);
    // …while the other repo's fetch timestamp and the config-driven remote URL stay cached.
    execFileMock.mockClear();
    await lastFetchAt("/other");
    await originRemoteUrl("/repo");
    expect(execFileMock).not.toHaveBeenCalled();
  });
});
