import type { WorktreeNode } from "@shared/domain";
import { describe, expect, it } from "vitest";

import { orderWorktreesByRecency } from "./worktree-order";

function wt(overrides: Partial<WorktreeNode>): WorktreeNode {
  return {
    ahead: 0,
    behind: 0,
    branch: "main",
    connectionString: null,
    connections: 0,
    dbExists: false,
    dbName: "app_dev_main",
    dirtyCount: 0,
    isCurrent: false,
    lastCommitAt: null,
    lastCommitSubject: null,
    meta: {},
    migrationDiffCounts: null,
    migrations: {
      ahead: [],
      aheadMergedUpstream: [],
      behind: [],
      behindOrigin: [],
      guarded: false,
      pending: [],
      promotable: true,
      state: "unknown",
    },
    path: "/w/main",
    sizeLabel: "—",
    slugCollisionBranches: [],
    ...overrides,
  } as WorktreeNode;
}

describe("orderWorktreesByRecency", () => {
  it("orders most recent commit first", () => {
    const rows = orderWorktreesByRecency([
      wt({ branch: "old", lastCommitAt: 100, path: "/w/old" }),
      wt({ branch: "new", lastCommitAt: 300, path: "/w/new" }),
      wt({ branch: "mid", lastCommitAt: 200, path: "/w/mid" }),
    ]);

    expect(rows.map((row) => row.branch)).toEqual(["new", "mid", "old"]);
  });

  it("sorts null and zero commit dates last, together", () => {
    const rows = orderWorktreesByRecency([
      wt({ branch: "none", lastCommitAt: null, path: "/w/none" }),
      wt({ branch: "real", lastCommitAt: 50, path: "/w/real" }),
      wt({ branch: "zero", lastCommitAt: 0, path: "/w/zero" }),
    ]);

    expect(rows[0]?.branch).toBe("real");
    // null and 0 are the same bucket; the tiebreak (branch name) orders them.
    expect(rows.slice(1).map((row) => row.branch)).toEqual(["none", "zero"]);
  });

  it("breaks timestamp ties by branch, falling back to path when detached", () => {
    const rows = orderWorktreesByRecency([
      wt({ branch: "beta", lastCommitAt: 100, path: "/w/beta" }),
      wt({ branch: null, lastCommitAt: 100, path: "/w/aaa-detached" }),
      wt({ branch: "alpha", lastCommitAt: 100, path: "/w/alpha" }),
    ]);

    expect(rows.map((row) => row.path)).toEqual(["/w/aaa-detached", "/w/alpha", "/w/beta"]);
  });

  it("breaks identical branch names (slug collisions) by path, so the order is total", () => {
    const rows = orderWorktreesByRecency([
      wt({ branch: "same", lastCommitAt: 100, path: "/w/two" }),
      wt({ branch: "same", lastCommitAt: 100, path: "/w/one" }),
    ]);

    expect(rows.map((row) => row.path)).toEqual(["/w/one", "/w/two"]);
  });

  it("does not mutate the input", () => {
    const input = [wt({ branch: "b", lastCommitAt: 1, path: "/w/b" }), wt({ branch: "a", lastCommitAt: 2, path: "/w/a" })];

    orderWorktreesByRecency(input);
    expect(input.map((row) => row.branch)).toEqual(["b", "a"]);
  });
});
