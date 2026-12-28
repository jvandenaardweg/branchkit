import type { OrphanNode, ProvisioningSettings, TopologyGraph, WorktreeNode } from "@shared/domain";
import { describe, expect, it } from "vitest";

import {
  type AttemptState,
  COOLDOWN_MS,
  dropNotification,
  ensureNotification,
  MAX_ATTEMPTS,
  planAutoProvision,
} from "./auto-provision-model";

const SETTINGS: ProvisioningSettings = { autoDrop: true, autoEnsure: true, notifyOnSuccess: true, shadowDb: false };

function worktree(overrides: Partial<WorktreeNode>): WorktreeNode {
  return {
    ahead: null,
    behind: null,
    branch: "feature/foo",
    connectionString: null,
    connections: 0,
    dbExists: false,
    dbName: "app_dev_feature_foo",
    dirtyCount: 0,
    isCurrent: false,
    lastCommitAt: null,
    lastCommitSubject: null,
    meta: {},
    migrationDiffCounts: null,
    migrations: { assessed: false, state: "unknown", ahead: [], behind: [], pending: [] } as unknown as WorktreeNode["migrations"],
    path: "/wt/foo",
    sizeLabel: "",
    slugCollisionBranches: [],
    ...overrides,
  };
}

function orphan(name: string, meta: OrphanNode["meta"] = { clonedFrom: "app_snap", clonedAt: "2026-01-01T00:00:00.000Z" }): OrphanNode {
  return { connectionString: "", connections: 0, meta, name, sizeLabel: "" };
}

function graph(overrides: Partial<TopologyGraph> = {}): TopologyGraph {
  return {
    backups: [],
    base: null,
    baseMigrationStatus: null,
    mainCheckoutStatus: null,
    orphans: [],
    unclaimed: [],
    reachable: true,
    snapshot: {
      collationMismatch: null,
      dataFreshness: null,
      connectionString: "",
      connections: 0,
      drift: null,
      exists: true,
      meta: {},
      name: "app_snap",
      sizeLabel: "",
    },
    worktrees: [],
    ...overrides,
  };
}

const NOW = 1_000_000_000;

describe("planAutoProvision — ensures", () => {
  it("plans a DB-less worktree once and records the attempt", () => {
    const plan = planAutoProvision(graph({ worktrees: [worktree({})] }), SETTINGS, {}, NOW);

    expect(plan.ensures).toEqual(["/wt/foo"]);
    expect(plan.nextState["ensure:/wt/foo"]).toEqual({ attempts: 1, lastAt: NOW });
  });

  it("skips worktrees with a DB, detached HEAD, or slug collisions", () => {
    const g = graph({
      worktrees: [
        worktree({ path: "/wt/has-db", dbExists: true }),
        worktree({ path: "/wt/detached", branch: null }),
        worktree({ path: "/wt/collision", slugCollisionBranches: ["feature/foo", "feature-foo"] }),
      ],
    });

    expect(planAutoProvision(g, SETTINGS, {}, NOW).ensures).toEqual([]);
  });

  it("plans nothing while unreachable, when the snapshot is missing, or when autoEnsure is off", () => {
    const wt = [worktree({})];

    expect(planAutoProvision(graph({ reachable: false, worktrees: wt }), SETTINGS, {}, NOW).ensures).toEqual([]);
    expect(planAutoProvision(graph({ snapshot: null, worktrees: wt }), SETTINGS, {}, NOW).ensures).toEqual([]);
    const snapshotGone = graph({ worktrees: wt });

    if (snapshotGone.snapshot) {
      snapshotGone.snapshot.exists = false;
    }

    expect(planAutoProvision(snapshotGone, SETTINGS, {}, NOW).ensures).toEqual([]);
    expect(planAutoProvision(graph({ worktrees: wt }), { ...SETTINGS, autoEnsure: false }, {}, NOW).ensures).toEqual([]);
  });

  it("cools down between attempts and parks after MAX_ATTEMPTS", () => {
    const g = graph({ worktrees: [worktree({})] });
    // Within cooldown → skipped, record kept.
    const cooling: AttemptState = { "ensure:/wt/foo": { attempts: 1, lastAt: NOW - COOLDOWN_MS + 1 } };
    const skipped = planAutoProvision(g, SETTINGS, cooling, NOW);

    expect(skipped.ensures).toEqual([]);
    expect(skipped.nextState["ensure:/wt/foo"]).toEqual(cooling["ensure:/wt/foo"]);
    // Past cooldown → retried with an incremented count.
    const retried = planAutoProvision(g, SETTINGS, { "ensure:/wt/foo": { attempts: 1, lastAt: NOW - COOLDOWN_MS } }, NOW);

    expect(retried.ensures).toEqual(["/wt/foo"]);
    expect(retried.nextState["ensure:/wt/foo"].attempts).toBe(2);
    // At the cap → parked forever (even past cooldown).
    const parked = planAutoProvision(g, SETTINGS, { "ensure:/wt/foo": { attempts: MAX_ATTEMPTS, lastAt: 0 } }, NOW);

    expect(parked.ensures).toEqual([]);
    expect(parked.nextState["ensure:/wt/foo"].attempts).toBe(MAX_ATTEMPTS);
  });

  it("prunes records once the subject resolves (DB exists / worktree gone)", () => {
    const state: AttemptState = {
      "ensure:/wt/foo": { attempts: 2, lastAt: NOW },
      "ensure:/wt/vanished": { attempts: 1, lastAt: NOW },
    };

    const plan = planAutoProvision(graph({ worktrees: [worktree({ dbExists: true })] }), SETTINGS, state, NOW);

    expect(plan.nextState).toEqual({});
  });
});

describe("planAutoProvision — drops", () => {
  it("drops unpinned orphans with clone provenance, one-shot", () => {
    const g = graph({ orphans: [orphan("app_dev_gone")] });
    const first = planAutoProvision(g, SETTINGS, {}, NOW);

    expect(first.drops).toEqual(["app_dev_gone"]);
    // Still orphaned on the next push (drop failed) → parked, not retried.
    const second = planAutoProvision(g, SETTINGS, first.nextState, NOW + COOLDOWN_MS * 2);

    expect(second.drops).toEqual([]);
  });

  it("respects pins and missing provenance, and honors autoDrop=false", () => {
    const g = graph({
      orphans: [
        orphan("app_dev_pinned", { clonedAt: "x", protectedAt: "2026-01-01T00:00:00.000Z" }),
        orphan("app_dev_foreign", {}), // no clonedAt — we didn't make this
        orphan("app_dev_ours"),
      ],
    });

    expect(planAutoProvision(g, SETTINGS, {}, NOW).drops).toEqual(["app_dev_ours"]);
    expect(planAutoProvision(g, { ...SETTINGS, autoDrop: false }, {}, NOW).drops).toEqual([]);
  });

  it("keeps a database with rows that a merge left only there", () => {
    const g = graph({ orphans: [orphan("app_dev_merged", { clonedAt: "x", leftBehind: "2" }), orphan("app_dev_ours")] });

    expect(planAutoProvision(g, SETTINGS, {}, NOW).drops).toEqual(["app_dev_ours"]);
  });

  it("excludes a shadow whose parent is also being dropped (parent drop takes both)", () => {
    const g = graph({
      orphans: [orphan("app_dev_gone"), orphan("app_dev_gone_shadow", { shadowOf: "app_dev_gone", clonedAt: "x" })],
    });

    expect(planAutoProvision(g, SETTINGS, {}, NOW).drops).toEqual(["app_dev_gone"]);
  });

  it("still drops an orphaned shadow whose parent is not droppable", () => {
    const g = graph({ orphans: [orphan("app_dev_gone_shadow", { shadowOf: "app_dev_gone", clonedAt: "x" })] });

    expect(planAutoProvision(g, SETTINGS, {}, NOW).drops).toEqual(["app_dev_gone_shadow"]);
  });
});

describe("notification copy", () => {
  const FILE_INJECTION = { mode: "file" as const, targetFile: ".env.local", key: "DATABASE_URL" };

  it("ensure success is outcome-neutral, respects notifyOnSuccess, and names the env target", () => {
    const notify = ensureNotification(SETTINGS, FILE_INJECTION, "feature/foo");

    expect(notify({ code: 0 })).toEqual({ title: "Database ready", body: "feature/foo — .env.local updated." });
    expect(notify({ code: 0 })?.body).not.toContain("cloned");
    expect(ensureNotification({ ...SETTINGS, notifyOnSuccess: false }, FILE_INJECTION, "x")({ code: 0 })).toBeNull();
    expect(ensureNotification(SETTINGS, { mode: "display" }, "x")({ code: 0 })?.body).toBe("x.");
  });

  it("ensure failures always notify with the error", () => {
    const spec = ensureNotification({ ...SETTINGS, notifyOnSuccess: false }, FILE_INJECTION, "feature/foo")({ code: 1, error: "boom" });

    expect(spec).toEqual({ title: "Auto-provision failed", body: "feature/foo: boom" });
  });

  it("drop notifies on both outcomes", () => {
    const notify = dropNotification("app_dev_gone");

    expect(notify({ code: 0 })?.title).toBe("Database dropped");
    expect(notify({ code: 1, error: "nope" })).toEqual({ title: "Auto-drop failed", body: "app_dev_gone: nope" });
  });

  it("falls back to 'unknown error' when a failure carries no message", () => {
    expect(ensureNotification(SETTINGS, FILE_INJECTION, "feature/foo")({ code: 1 })).toEqual({
      title: "Auto-provision failed",
      body: "feature/foo: unknown error",
    });

    expect(dropNotification("app_dev_gone")({ code: 1 })).toEqual({
      title: "Auto-drop failed",
      body: "app_dev_gone: unknown error",
    });
  });
});
