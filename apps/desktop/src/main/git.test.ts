import { beforeEach, describe, expect, it, vi } from "vitest";

// git.ts wraps execFile in promisify at module load. A plain callback-style mock works
// under promisify as long as the callback's success value is the { stdout } object
// (the real execFile's promisify custom would produce the same shape).
const execFileMock = vi.hoisted(() => vi.fn());
vi.mock("node:child_process", () => ({ execFile: execFileMock }));

import { clearGitCaches, defaultBranchRef, getWorktreeGitInfo, listStaleWorktrees } from "./git";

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
});
