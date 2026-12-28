import { beforeEach, describe, expect, it, vi } from "vitest";

// Exercises the DEFAULT module instance: the real ports wired into defaultService
// (store lookup, shared ops-context factory, topology refresh arrow) and the
// module-level export delegates. Collaborators are module-mocked once; the factory
// logic itself is covered port-by-port in action-service.test.ts.
const h = vi.hoisted(() => ({
  runAction: vi.fn(),
  getConfigStoreGet: vi.fn(),
  createWorktreeOpsContext: vi.fn(),
  connectorEnd: vi.fn(),
  clearAppliedMigrationsCache: vi.fn(),
  connectionStringForDb: vi.fn(),
  pgRootDir: vi.fn(),
  notificationFor: vi.fn(),
  showNotification: vi.fn(),
  refreshNow: vi.fn(),
  snapStart: vi.fn(),
  snapSucceed: vi.fn(),
  snapFail: vi.fn(),
  getBranchForPath: vi.fn(),
  getMainWorktreeRoot: vi.fn(),
  listWorktrees: vi.fn(),
  invalidateDataDiffCache: vi.fn(),
}));

vi.mock("./actions", () => ({ runAction: h.runAction }));
vi.mock("./applied-migrations-cache", () => ({ clearAppliedMigrationsCache: h.clearAppliedMigrationsCache }));
vi.mock("./data-diff", () => ({ invalidateDataDiffCache: h.invalidateDataDiffCache }));

vi.mock("@branchkit/node/git", () => ({
  getBranchForPath: h.getBranchForPath,
  getMainWorktreeRoot: h.getMainWorktreeRoot,
  listWorktrees: h.listWorktrees,
}));

vi.mock("@branchkit/node/pg-client", () => ({ connectionStringForDb: h.connectionStringForDb }));
vi.mock("@branchkit/node/worktree-ops-factory", () => ({ createWorktreeOpsContext: h.createWorktreeOpsContext }));
vi.mock("./notifications", () => ({ notificationFor: h.notificationFor, showNotification: h.showNotification }));
vi.mock("./pg-tools", () => ({ pgRootDir: h.pgRootDir }));
vi.mock("./snapshot-run-state", () => ({ snapshotRuns: { start: h.snapStart, succeed: h.snapSucceed, fail: h.snapFail } }));
vi.mock("./store", () => ({ getConfigStore: () => ({ get: h.getConfigStoreGet }) }));
vi.mock("./topology-service", () => ({ refreshNow: h.refreshNow }));

import { cancel, isBusy, runProjectAction } from "./action-service";

const BASE_CONN = "postgres://u:p@localhost:5432/base";

const PROJECT = {
  baseConnectionString: BASE_CONN,
  naming: { baseDbName: "base", snapshotDbName: "snap", devDbPrefix: "dev_wt_", backupInfix: "_bak_" },
  injection: { mode: "display" },
  provisioning: { autoDrop: false, autoEnsure: false, notifyOnSuccess: true, shadowDb: false },
  migration: { kind: "none" },
  repoDir: "/repo",
};

beforeEach(() => {
  vi.clearAllMocks();
  h.getConfigStoreGet.mockReturnValue(PROJECT);
  h.connectorEnd.mockResolvedValue(undefined);

  h.createWorktreeOpsContext.mockImplementation((opts: { onEvent: unknown; onSnapshotRebuildStart?: unknown }) => ({
    connector: {
      end: h.connectorEnd,
      withClient: vi.fn(async (_db: string, fn: (c: unknown) => unknown) => fn({ query: vi.fn().mockResolvedValue({}) })),
    },
    ctx: {
      tools: { dumpRestore: vi.fn() },
      migrations: { adapter: true },
      onEvent: opts.onEvent,
      onSnapshotRebuildStart: opts.onSnapshotRebuildStart,
    },
  }));

  h.connectionStringForDb.mockImplementation((cs: string, db: string) => `${cs}/${db}`);
  h.notificationFor.mockReturnValue(null);
  h.runAction.mockResolvedValue(undefined);
  h.pgRootDir.mockReturnValue("/pg/root");
});

describe("default action-service instance", () => {
  it("runs a snapshot-rebuilding action through the real collaborators end to end", async () => {
    // Drive the RunActionDeps arrows so the default wiring's closures are covered.
    h.getMainWorktreeRoot.mockResolvedValue("/repo");
    h.listWorktrees.mockResolvedValue([]);
    h.getBranchForPath.mockResolvedValue("main");

    h.runAction.mockImplementation(
      async (deps: {
        connectionStringForDb: (db: string) => string;
        getBranchForPath: (p: string) => Promise<string>;
        getMainWorktreeRoot: () => Promise<string>;
        listWorktrees: () => Promise<unknown[]>;
      }) => {
        await deps.getBranchForPath("/repo/wt");
        await deps.getMainWorktreeRoot();
        await deps.listWorktrees();
        deps.connectionStringForDb("dev_wt_x");
      }
    );

    const result = await runProjectAction({ projectId: "p1", runId: "run-1", request: { kind: "refresh" }, onEvent: () => {} });

    expect(result).toEqual({ code: 0 });
    expect(h.getConfigStoreGet).toHaveBeenCalledWith("p1");

    expect(h.createWorktreeOpsContext).toHaveBeenCalledWith(
      expect.objectContaining({
        connectionString: BASE_CONN,
        pool: { idleTimeoutMillis: 5000 },
        tools: expect.objectContaining({ pgRootDir: "/pg/root" }),
      })
    );

    expect(h.getBranchForPath).toHaveBeenCalledWith("/repo/wt");
    expect(h.getMainWorktreeRoot).toHaveBeenCalledWith("/repo");
    expect(h.listWorktrees).toHaveBeenCalledWith("/repo");
    expect(h.connectionStringForDb).toHaveBeenCalledWith(BASE_CONN, "dev_wt_x");
    expect(h.snapStart).toHaveBeenCalledWith("p1", "refresh", "run-1", undefined);
    expect(h.snapSucceed).toHaveBeenCalledWith("p1", "run-1");
    expect(h.refreshNow).toHaveBeenCalledTimes(2);
    expect(h.showNotification).toHaveBeenCalledWith(null);
    expect(h.connectorEnd).toHaveBeenCalledTimes(1);
    expect(h.clearAppliedMigrationsCache).toHaveBeenCalledTimes(1);
    expect(h.invalidateDataDiffCache).toHaveBeenCalledTimes(2);
    expect(isBusy()).toBe(false);
  });

  it("delegates cancel to the default registry (no-op for unknown ids)", () => {
    expect(() => cancel("nope")).not.toThrow();
    expect(isBusy()).toBe(false);
  });
});
