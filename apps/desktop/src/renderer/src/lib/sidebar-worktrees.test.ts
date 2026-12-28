import type { TopologyGraph, WorktreeNode } from "@shared/domain";
import { describe, expect, it } from "vitest";

import { sidebarWorktreeItems, worktreeGitStatsLabel } from "./sidebar-worktrees";

function wt(overrides: Partial<WorktreeNode>): WorktreeNode {
  return {
    ahead: 0,
    behind: 0,
    branch: "main",
    connectionString: null,
    connections: 0,
    dbExists: true,
    dbName: "app_dev_main",
    dirtyCount: 0,
    isCurrent: false,
    lastCommitAt: 100,
    lastCommitSubject: null,
    meta: {},
    migrationDiffCounts: null,
    migrations: {
      ahead: [],
      aheadMergedUpstream: [],
      behind: [],
      behindOrigin: [],
      guarded: true,
      pending: [],
      promotable: true,
      state: "in_sync",
    },
    path: "/w/main",
    sizeLabel: "10 MB",
    slugCollisionBranches: [],
    ...overrides,
  } as WorktreeNode;
}

function graph(overrides: Partial<TopologyGraph>): TopologyGraph {
  return {
    backups: [],
    base: null,
    baseMigrationStatus: null,
    mainCheckoutStatus: null,
    orphans: [],
    unclaimed: [],
    reachable: true,
    snapshot: null,
    worktrees: [],
    ...overrides,
  } as TopologyGraph;
}

describe("worktreeGitStatsLabel", () => {
  it("shows nonzero halves plus the uncommitted count, muted", () => {
    expect(worktreeGitStatsLabel({ ahead: 2, behind: 1, dirtyCount: 3 })).toEqual({ label: "↑2 ↓1 · 3 changed", tone: "muted" });
  });

  it("omits zero halves", () => {
    expect(worktreeGitStatsLabel({ ahead: 1, behind: 0, dirtyCount: 0 })).toEqual({ label: "↑1", tone: "muted" });
    expect(worktreeGitStatsLabel({ ahead: 0, behind: 2, dirtyCount: 1 })).toEqual({ label: "↓2 · 1 changed", tone: "muted" });
  });

  it("shows only the uncommitted count when drift is quiet or unknown", () => {
    expect(worktreeGitStatsLabel({ ahead: 0, behind: 0, dirtyCount: 4 })).toEqual({ label: "4 changed", tone: "muted" });
    expect(worktreeGitStatsLabel({ ahead: null, behind: null, dirtyCount: 4 })).toEqual({ label: "4 changed", tone: "muted" });
  });

  it("collapses all-quiet to a faint label: 'in sync' when drift is known, 'clean' when not", () => {
    expect(worktreeGitStatsLabel({ ahead: 0, behind: 0, dirtyCount: 0 })).toEqual({ label: "in sync", tone: "faint" });
    expect(worktreeGitStatsLabel({ ahead: null, behind: null, dirtyCount: 0 })).toEqual({ label: "clean", tone: "faint" });
  });
});

describe("sidebarWorktreeItems", () => {
  it("orders by recency and numbers shortcuts per platform", () => {
    const g = graph({
      worktrees: [wt({ branch: "old", lastCommitAt: 100, path: "/w/old" }), wt({ branch: "new", lastCommitAt: 200, path: "/w/new" })],
    });

    const mac = sidebarWorktreeItems(g, { isMac: true });

    expect(mac.map((item) => item.title)).toEqual(["new", "old"]);
    expect(mac.map((item) => item.shortcutHint)).toEqual(["⌘1", "⌘2"]);
    const other = sidebarWorktreeItems(g, { isMac: false });

    expect(other.map((item) => item.shortcutHint)).toEqual(["Ctrl+1", "Ctrl+2"]);
  });

  it("drops the shortcut hint after the ninth row", () => {
    const g = graph({
      worktrees: Array.from({ length: 11 }, (_, i) => wt({ branch: `b${i}`, lastCommitAt: 1000 - i, path: `/w/b${i}` })),
    });

    const items = sidebarWorktreeItems(g, { isMac: true });

    expect(items[8]?.shortcutHint).toBe("⌘9");
    expect(items[9]?.shortcutHint).toBeNull();
    expect(items[10]?.shortcutHint).toBeNull();
  });

  it("derives the dot from core's verdict: green in sync, red blocked, muted without a DB", () => {
    const g = graph({
      worktrees: [
        wt({ branch: "healthy", lastCommitAt: 300, path: "/w/healthy" }),
        wt({
          branch: "blocked",
          lastCommitAt: 200,
          migrations: {
            ahead: ["m1"],
            aheadMergedUpstream: [],
            behind: [],
            behindOrigin: [],
            guarded: true,
            pending: [],
            promotable: false,
            state: "ahead",
          },
          path: "/w/blocked",
        }),
        wt({ branch: "no-db", dbExists: false, lastCommitAt: 100, path: "/w/no-db" }),
      ],
    });

    const tones = sidebarWorktreeItems(g, { isMac: true }).map((item) => item.dot.tone);

    expect(tones).toEqual(["green", "red", "muted"]);
  });

  it("mutes every dot when Postgres is unreachable and titles detached rows", () => {
    const g = graph({
      reachable: false,
      worktrees: [wt({ branch: null, lastCommitAt: 100, path: "/w/detached" })],
    });

    const [item] = sidebarWorktreeItems(g, { isMac: true });

    expect(item?.dot.tone).toBe("muted");
    expect(item?.dot.title).toBe("Postgres unreachable");
    expect(item?.title).toBe("(detached)");
  });
});
