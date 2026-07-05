import { beforeEach, describe, expect, it, vi } from "vitest";

// git.ts wraps execFile in promisify at module load. A plain callback-style mock works
// under promisify as long as the callback's success value is the { stdout } object
// (the real execFile's promisify custom would produce the same shape).
const execFileMock = vi.hoisted(() => vi.fn());
vi.mock("node:child_process", () => ({ execFile: execFileMock }));

import {
  clearGitCaches,
  defaultBranchRef,
  getBranchForPath,
  getMainWorktreeRoot,
  getWorktreeGitInfo,
  githubOwner,
  listStaleWorktrees,
  listWorktrees,
  originRemoteUrl,
  parseGithubOwner,
  pruneWorktrees,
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
  clearGitCaches();
});

describe("parseGithubOwner", () => {
  it("extracts the owner from every github.com remote form", () => {
    expect(parseGithubOwner("git@github.com:acme-com/app.git")).toBe("acme-com");
    expect(parseGithubOwner("https://github.com/acme-com/app.git")).toBe("acme-com");
    expect(parseGithubOwner("https://github.com/acme-com/app")).toBe("acme-com");
    expect(parseGithubOwner("ssh://git@github.com/acme-com/app.git")).toBe("acme-com");
    expect(parseGithubOwner("https://github.com/acme-com/app/")).toBe("acme-com");
  });

  it("returns null for non-github or malformed remotes", () => {
    expect(parseGithubOwner("git@gitlab.com:owner/repo.git")).toBeNull();
    expect(parseGithubOwner("https://example.com/foo/bar.git")).toBeNull();
    expect(parseGithubOwner("not a url")).toBeNull();
  });
});

describe("toExternalGitUrl", () => {
  it("rewrites scp and ssh remotes to a browsable https url and strips .git", () => {
    expect(toExternalGitUrl("git@github.com:acme-com/app.git")).toBe("https://github.com/acme-com/app");
    expect(toExternalGitUrl("ssh://git@github.com/acme-com/app.git")).toBe("https://github.com/acme-com/app");
    expect(toExternalGitUrl("git://gitlab.com/owner/repo.git")).toBe("https://gitlab.com/owner/repo");
  });

  it("normalizes http(s) remotes and leaves anything else untouched", () => {
    expect(toExternalGitUrl("https://github.com/acme-com/app.git")).toBe("https://github.com/acme-com/app");
    expect(toExternalGitUrl("https://github.com/acme-com/app")).toBe("https://github.com/acme-com/app");
    expect(toExternalGitUrl("/local/path/to/repo")).toBe("/local/path/to/repo");
  });
});

describe("originRemoteUrl / githubOwner", () => {
  it("reads and caches the origin remote url per repo dir", async () => {
    mockGit((args) => {
      if (args.includes("remote") && args.includes("get-url")) {
        return "git@github.com:acme-com/app.git\n";
      }
      throw new Error(`unexpected git call: ${args.join(" ")}`);
    });

    expect(await originRemoteUrl("/repo")).toBe("git@github.com:acme-com/app.git");
    expect(await originRemoteUrl("/repo")).toBe("git@github.com:acme-com/app.git");
    expect(execFileMock).toHaveBeenCalledTimes(1);
    expect(await githubOwner("/repo")).toBe("acme-com");
  });

  it("caches a missing origin as null (no repeated git calls)", async () => {
    mockGit(() => {
      throw new Error("fatal: No such remote 'origin'");
    });

    expect(await originRemoteUrl("/repo")).toBeNull();
    expect(await githubOwner("/repo")).toBeNull();
    expect(execFileMock).toHaveBeenCalledTimes(1);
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

  it("caches the winning ahead/behind candidate but re-runs its rev-list every call", async () => {
    const working = new Set(["master"]);
    mockGit(worktreeHandler(working));

    // First call walks the candidates: main ✗, origin/main ✗, master ✓.
    const first = await getWorktreeGitInfo("/wt", null);
    expect(first).toMatchObject({ ahead: 2, behind: 1, dirtyCount: 1, lastCommitAt: 1_700_000_000, lastCommitSubject: "subject line" });
    const revListCallsAfterFirst = gitCalls().filter((args) => args.includes("rev-list")).length;
    expect(revListCallsAfterFirst).toBe(3);

    // Second call goes straight to the cached winner — exactly one more rev-list.
    await getWorktreeGitInfo("/wt", null);
    expect(gitCalls().filter((args) => args.includes("rev-list")).length).toBe(4);
  });

  it("falls back to the full candidate loop when the cached winner starts failing", async () => {
    const working = new Set(["master"]);
    mockGit(worktreeHandler(working));

    await getWorktreeGitInfo("/wt", null); // winner: master

    working.delete("master");
    working.add("main");
    const info = await getWorktreeGitInfo("/wt", null);
    expect(info).toMatchObject({ ahead: 2, behind: 1 }); // recovered via main

    // And the new winner is cached: one more rev-list only.
    const before = gitCalls().filter((args) => args.includes("rev-list")).length;
    await getWorktreeGitInfo("/wt", null);
    expect(gitCalls().filter((args) => args.includes("rev-list")).length).toBe(before + 1);
  });

  it("returns null ahead/behind when no candidate resolves (and does not cache a winner)", async () => {
    mockGit(worktreeHandler(new Set()));

    const info = await getWorktreeGitInfo("/wt", "origin/develop");
    expect(info).toMatchObject({ ahead: null, behind: null });

    // No winner cached — the next call walks the candidates again.
    const before = gitCalls().filter((args) => args.includes("rev-list")).length;
    await getWorktreeGitInfo("/wt", "origin/develop");
    expect(gitCalls().filter((args) => args.includes("rev-list")).length).toBe(before * 2);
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
