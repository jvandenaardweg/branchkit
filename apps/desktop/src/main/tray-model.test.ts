import type { MigrationStatus } from "@branchkit/core/promote-presentation";
import { describe, expect, it } from "vitest";

import type { BaseLikeNode, ProjectSummary, TopologyGraph, WorktreeNode } from "../shared/domain";
import { buildTrayModel, relativeTime } from "./tray-model";

function migrations(overrides: Partial<MigrationStatus> = {}): MigrationStatus {
  return {
    ahead: [],
    aheadMergedUpstream: [],
    behind: [],
    behindOrigin: [],
    pending: [],
    promotable: true,
    state: "in_sync",
    guarded: true,
    ...overrides,
  };
}

function worktree(overrides: Partial<WorktreeNode> = {}): WorktreeNode {
  return {
    ahead: null,
    behind: null,
    branch: "feature/x",
    connectionString: null,
    connections: 0,
    dbExists: true,
    dbName: "app_dev_feature_x",
    dirtyCount: 0,
    isCurrent: false,
    lastCommitAt: null,
    lastCommitSubject: null,
    meta: {},
    migrationDiffCounts: null,
    migrations: migrations(),
    path: "/repo/wt-x",
    sizeLabel: "0 B",
    slugCollisionBranches: [],
    ...overrides,
  };
}

function graph(overrides: Partial<TopologyGraph> = {}): TopologyGraph {
  return {
    backups: [],
    base: null,
    baseMigrationStatus: null,
    mainCheckoutStatus: null,
    orphans: [],
    unclaimed: [],
    snapshot: null,
    worktrees: [],
    reachable: true,
    ...overrides,
  };
}

function snapshotNode(drift: BaseLikeNode["drift"]): BaseLikeNode {
  return {
    collationMismatch: null,
    dataFreshness: null,
    connectionString: "",
    connections: 0,
    drift,
    exists: true,
    meta: {},
    name: "app_snap",
    sizeLabel: "1 MB",
  };
}

const PROJECT: ProjectSummary = {
  id: "p1",
  name: "App",
  repoDir: "/repo",
  naming: { baseDbName: "app_dev", snapshotDbName: "app_snap", devDbPrefix: "app_dev_", backupInfix: "_bak_" },
  migration: { type: "prisma" },
  injection: { mode: "display" },
  provisioning: { autoDrop: false, autoEnsure: false, notifyOnSuccess: true, shadowDb: false },
  autoFetchIntervalMinutes: 0,
  hasConnection: true,
};

describe("buildTrayModel", () => {
  it("is a calm 'no project' model when none is active", () => {
    expect(buildTrayModel(null, null, null)).toMatchObject({
      reachable: false,
      headerLabel: "No project configured",
      attention: { alert: false, count: 0 },
    });
  });

  it("alerts (red) with count 0 when Postgres is unreachable", () => {
    const model = buildTrayModel(graph({ reachable: false, error: "down" }), PROJECT, null);
    expect(model.reachable).toBe(false);
    expect(model.attention).toEqual({ alert: true, count: 0 });
    expect(model.headerLabel).toMatch(/unreachable/);
  });

  it("does NOT alert on amber/muted states (pending, no database)", () => {
    const model = buildTrayModel(
      graph({
        worktrees: [
          worktree({ branch: "a", migrations: migrations({ state: "pending", pending: ["m1"] }) }),
          worktree({ branch: "b", dbExists: false, migrations: migrations({ state: "unknown" }) }),
        ],
      }),
      PROJECT,
      null
    );
    expect(model.attention).toEqual({ alert: false, count: 0 });
    expect(model.worktrees.map((w) => w.pill)).toEqual(["⚠ 1 pending", "no database"]);
  });

  it("alerts and counts ONLY red (ahead/missing) worktrees", () => {
    const model = buildTrayModel(
      graph({
        worktrees: [
          worktree({ branch: "a", migrations: migrations({ state: "ahead", ahead: ["m2"] }) }),
          worktree({ branch: "b", migrations: migrations({ state: "behind", behind: ["m3"] }) }),
          worktree({ branch: "c", migrations: migrations() }),
        ],
      }),
      PROJECT,
      null
    );
    expect(model.attention).toEqual({ alert: true, count: 2 });
    expect(model.worktrees[2].promote.safe).toBe(true);
  });

  it("carries the worktree path (for actions) and dbName through", () => {
    const model = buildTrayModel(graph({ worktrees: [worktree({ path: "/repo/wt-x", dbName: "app_dev_feature_x" })] }), PROJECT, null);
    expect(model.worktrees[0]).toMatchObject({ path: "/repo/wt-x", dbName: "app_dev_feature_x" });
  });

  it("labels a detached-HEAD worktree as (detached)", () => {
    const model = buildTrayModel(graph({ worktrees: [worktree({ branch: null })] }), PROJECT, null);
    expect(model.worktrees[0].branch).toBe("(detached)");
  });

  it("surfaces the snapshot drift short-label + tone from core", () => {
    const model = buildTrayModel(graph({ snapshot: snapshotNode({ ahead: 2, behind: 0 }) }), PROJECT, null);
    expect(model.snapshot).toEqual({ label: "2 ahead · stale", tone: "amber" });
  });

  it("says when base has newer data than an in-sync snapshot", () => {
    const snapshot = {
      ...snapshotNode({ ahead: 0, behind: 0 }),
      dataFreshness: { changedRows: 7, snapshotAt: null, state: "stale" as const },
    };
    expect(buildTrayModel(graph({ snapshot }), PROJECT, null).snapshot).toEqual({ label: "base has newer data", tone: "amber" });
  });

  it("shows a muted 'refreshing…' snapshot while a rebuild runs, even when the DB is mid-drop (snapshot null)", () => {
    const snapshotState = { kind: "refresh" as const, runId: "run1", status: "rebuilding" as const };
    const withDb = buildTrayModel(graph({ snapshot: snapshotNode(null), snapshotState }), PROJECT, null);
    const midDrop = buildTrayModel(graph({ snapshot: null, snapshotState }), PROJECT, null);
    expect(withDb.snapshot).toEqual({ label: "refreshing…", tone: "muted" });
    expect(midDrop.snapshot).toEqual({ label: "refreshing…", tone: "muted" });
    // muted never tints the icon
    expect(midDrop.overallTone).toBe("muted");
  });

  it("shows a red 'refresh failed' snapshot after a failed rebuild", () => {
    const model = buildTrayModel(
      graph({ snapshot: null, snapshotState: { error: "boom", kind: "refresh", status: "failed" } }),
      PROJECT,
      null
    );
    expect(model.snapshot).toEqual({ label: "refresh failed", tone: "red" });
  });

  it("names the failed op for a non-refresh rebuild (restore, not 'refresh')", () => {
    const model = buildTrayModel(
      graph({ snapshot: null, snapshotState: { error: "boom", kind: "restoreBackup", status: "failed" } }),
      PROJECT,
      null
    );
    expect(model.snapshot).toEqual({ label: "restore failed", tone: "red" });
  });

  it("falls back to the drift status when no rebuild state is present", () => {
    const model = buildTrayModel(graph({ snapshot: snapshotNode({ ahead: 0, behind: 0 }), snapshotState: null }), PROJECT, null);
    expect(model.snapshot).toEqual({ label: "in sync", tone: "green" });
  });

  it("counts orphans and how many are sweepable (unprotected)", () => {
    const orphan = (name: string, protectedAt?: string) => ({
      connectionString: "",
      connections: 0,
      meta: protectedAt ? { protectedAt } : {},
      name,
      sizeLabel: "1 MB",
    });
    const model = buildTrayModel(graph({ orphans: [orphan("app_dev_a"), orphan("app_dev_b", "2026-01-01T00:00:00.000Z")] }), PROJECT, null);
    expect(model.orphans).toEqual({ count: 2, sweepable: 1 });
  });

  it("never lets orphans affect the tone or attention state", () => {
    const orphans = Array.from({ length: 5 }, (_, i) => ({
      connectionString: "",
      connections: 2,
      meta: {},
      name: `app_dev_gone_${i}`,
      sizeLabel: "1 GB",
    }));
    const clean = buildTrayModel(graph({ worktrees: [worktree()] }), PROJECT, null);
    const withOrphans = buildTrayModel(graph({ worktrees: [worktree()], orphans }), PROJECT, null);
    expect(withOrphans.overallTone).toBe(clean.overallTone);
    expect(withOrphans.overallTone).toBe("green");
    expect(withOrphans.attention).toEqual({ alert: false, count: 0 });
  });

  it("orders worktrees by last commit date, most recent first (matches the app)", () => {
    const model = buildTrayModel(
      graph({
        worktrees: [
          worktree({ branch: "old", lastCommitAt: 100 }),
          worktree({ branch: "new", lastCommitAt: 300 }),
          worktree({ branch: "mid", lastCommitAt: 200 }),
        ],
      }),
      PROJECT,
      null
    );
    expect(model.worktrees.map((w) => w.branch)).toEqual(["new", "mid", "old"]);
  });

  it("computes overallTone worst-of: red > amber > green > muted", () => {
    const red = buildTrayModel(
      graph({ worktrees: [worktree({ migrations: migrations({ state: "ahead", ahead: ["m"] }) }), worktree()] }),
      PROJECT,
      null
    );
    const amber = buildTrayModel(
      graph({ worktrees: [worktree({ migrations: migrations({ state: "pending", pending: ["m"] }) }), worktree()] }),
      PROJECT,
      null
    );
    const green = buildTrayModel(graph({ worktrees: [worktree(), worktree()] }), PROJECT, null);
    const none = buildTrayModel(graph({ worktrees: [] }), PROJECT, null);
    expect(red.overallTone).toBe("red");
    expect(amber.overallTone).toBe("amber");
    expect(green.overallTone).toBe("green");
    expect(none.overallTone).toBe("muted");
  });

  it("an amber snapshot raises overallTone to amber even when worktrees are green", () => {
    const model = buildTrayModel(graph({ worktrees: [worktree()], snapshot: snapshotNode({ ahead: 2, behind: 0 }) }), PROJECT, null);
    expect(model.overallTone).toBe("amber");
  });

  it("base pending migrations raise overallTone to amber and surface a base row", () => {
    const model = buildTrayModel(
      graph({
        worktrees: [worktree()],
        baseMigrationStatus: { canMigrate: true, defaultBranchWorktreePath: "/repo", pending: ["m1", "m2"] },
      }),
      PROJECT,
      null
    );
    expect(model.overallTone).toBe("amber");
    expect(model.base).toEqual({ canMigrate: true, defaultBranchWorktreePath: "/repo", pending: 2 });
  });

  it("a stale main checkout surfaces a pull-main line with fetch age and raises overallTone to amber", () => {
    const builtAt = Date.parse("2026-07-18T12:00:00.000Z");
    const model = buildTrayModel(
      graph({
        worktrees: [worktree()],
        mainCheckoutStatus: {
          defaultBranch: "origin/main",
          drift: { localOnly: [], originOnly: ["m2"] },
          lastFetchedAt: builtAt - 2 * 3_600_000,
        },
      }),
      PROJECT,
      builtAt
    );
    expect(model.mainCheckout).toEqual({ label: "main checkout 1 migration behind origin — pull main (last fetch 2h ago)", tone: "amber" });
    expect(model.overallTone).toBe("amber");
  });

  it("stays quiet on in-sync or local-only main-checkout drift", () => {
    const inSync = buildTrayModel(
      graph({
        worktrees: [worktree()],
        mainCheckoutStatus: { defaultBranch: "origin/main", drift: { localOnly: [], originOnly: [] }, lastFetchedAt: null },
      }),
      PROJECT,
      null
    );
    expect(inSync.mainCheckout).toBeNull();
    expect(inSync.overallTone).toBe("green");

    const localOnly = buildTrayModel(
      graph({
        worktrees: [worktree()],
        mainCheckoutStatus: { defaultBranch: "origin/main", drift: { localOnly: ["l1"], originOnly: [] }, lastFetchedAt: null },
      }),
      PROJECT,
      null
    );
    expect(localOnly.mainCheckout).toBeNull();
  });

  it("a red worktree still beats base-pending amber", () => {
    const model = buildTrayModel(
      graph({
        worktrees: [worktree({ migrations: migrations({ state: "ahead", ahead: ["m"] }) })],
        baseMigrationStatus: { canMigrate: true, defaultBranchWorktreePath: "/repo", pending: ["m1"] },
      }),
      PROJECT,
      null
    );
    expect(model.overallTone).toBe("red");
  });

  it("is red overall when Postgres is unreachable and muted with no project", () => {
    expect(buildTrayModel(graph({ reachable: false }), PROJECT, null).overallTone).toBe("red");
    expect(buildTrayModel(null, null, null).overallTone).toBe("muted");
  });

  it("passes builtAt through for the freshness footer, but never for a missing graph", () => {
    expect(buildTrayModel(graph(), PROJECT, 12_345).builtAt).toBe(12_345);
    expect(buildTrayModel(graph({ reachable: false }), PROJECT, 12_345).builtAt).toBe(12_345);
    // No graph → any builtAt would describe another project's build; report "never".
    expect(buildTrayModel(null, PROJECT, 12_345).builtAt).toBeNull();
  });
});

describe("relativeTime", () => {
  const now = Date.parse("2026-07-01T12:00:00.000Z");

  it("formats null as never and picks the right unit", () => {
    expect(relativeTime(null, now)).toBe("never");
    expect(relativeTime(Date.parse("2026-07-01T11:59:30.000Z"), now)).toBe("30s ago");
    expect(relativeTime(Date.parse("2026-07-01T11:55:00.000Z"), now)).toBe("5m ago");
    expect(relativeTime(Date.parse("2026-07-01T09:00:00.000Z"), now)).toBe("3h ago");
  });

  it("never shows negative time for a slightly-future stamp", () => {
    expect(relativeTime(now + 1000, now)).toBe("0s ago");
  });
});
