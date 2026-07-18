import { beforeEach, describe, expect, it, vi } from "vitest";

// action-service is a pure orchestrator over injected/imported collaborators; mock every
// one so the tests observe only wiring (no real pg/electron/git/tools). snapshotRebuildKind
// is a pure re-export from shared/domain and is intentionally NOT mocked.
const h = vi.hoisted(() => ({
  runAction: vi.fn(),
  getConfigStoreGet: vi.fn(),
  createPollingConnector: vi.fn(),
  connectorEnd: vi.fn(),
  clearAppliedMigrationsCache: vi.fn(),
  serverMajorVersion: vi.fn(),
  connectionStringForDb: vi.fn(),
  createPgToolRunner: vi.fn(),
  buildMigrationAdapter: vi.fn(),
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
vi.mock("@branchkit/node/migration-factory", () => ({ buildMigrationAdapter: h.buildMigrationAdapter }));
vi.mock("./notifications", () => ({ notificationFor: h.notificationFor, showNotification: h.showNotification }));
vi.mock("@branchkit/node/pg-client", () => ({
  createPollingConnector: h.createPollingConnector,
  serverMajorVersion: h.serverMajorVersion,
  connectionStringForDb: h.connectionStringForDb,
}));
vi.mock("./pg-tools", () => ({ createPgToolRunner: h.createPgToolRunner }));
vi.mock("./snapshot-run-state", () => ({ snapshotRuns: { start: h.snapStart, succeed: h.snapSucceed, fail: h.snapFail } }));
vi.mock("./store", () => ({ getConfigStore: () => ({ get: h.getConfigStoreGet }) }));
vi.mock("./topology-service", () => ({ refreshNow: h.refreshNow }));

import type { ActionRequest } from "../shared/domain";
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

// Captured probe query so tests can assert the reachability check ran.
let queryFn: ReturnType<typeof vi.fn>;

function run(args: { projectId?: string; runId?: string; request: ActionRequest; notify?: (r: unknown) => unknown }) {
  const events: { type: string; data: string }[] = [];
  const promise = runProjectAction({
    projectId: args.projectId ?? "p1",
    runId: args.runId ?? "run-1",
    request: args.request,
    onEvent: (e) => events.push(e),
    notify: args.notify as never,
  });
  return { promise, events };
}

beforeEach(() => {
  vi.clearAllMocks();
  h.getConfigStoreGet.mockReturnValue(PROJECT);
  queryFn = vi.fn().mockResolvedValue({ rows: [{ "?column?": 1 }] });
  h.connectorEnd.mockResolvedValue(undefined);
  h.createPollingConnector.mockReturnValue({
    end: h.connectorEnd,
    withClient: vi.fn(async (_db: string, fn: (c: unknown) => unknown) => fn({ query: queryFn })),
  });
  h.serverMajorVersion.mockResolvedValue(16);
  h.connectionStringForDb.mockImplementation((cs: string, db: string) => `${cs}/${db}`);
  h.buildMigrationAdapter.mockReturnValue({});
  h.notificationFor.mockReturnValue(null);
  h.runAction.mockResolvedValue(undefined);
  h.createPgToolRunner.mockReturnValue({ dumpRestore: vi.fn().mockResolvedValue(undefined) });
});

describe("runProjectAction", () => {
  it("returns {code:1} with error/exit events when the project is not found", async () => {
    h.getConfigStoreGet.mockReturnValue(undefined);
    const { promise, events } = run({ projectId: "nope", request: { kind: "create", worktreePath: "/repo/wt" } });

    const result = await promise;

    expect(result).toEqual({ code: 1, error: "project not found: nope" });
    expect(events).toEqual([
      { type: "error", data: "project not found: nope" },
      { type: "exit", data: "1" },
    ]);
    expect(h.runAction).not.toHaveBeenCalled();
    expect(isBusy()).toBe(false);
  });

  it("probes reachability, runs the action, and returns {code:0} on success", async () => {
    h.notificationFor.mockReturnValue({ title: "T", body: "B" });
    const { promise } = run({ request: { kind: "create", worktreePath: "/repo/wt" } });

    const result = await promise;

    expect(result).toEqual({ code: 0 });
    expect(h.createPollingConnector).toHaveBeenCalledWith(BASE_CONN, { idleTimeoutMillis: 5000 });
    // The run-scoped pool is torn down so nothing stays parked between actions,
    // and the poll's applied-migrations cache is dropped on completion.
    expect(h.connectorEnd).toHaveBeenCalledTimes(1);
    expect(h.clearAppliedMigrationsCache).toHaveBeenCalledTimes(1);
    expect(queryFn).toHaveBeenCalledWith("SELECT 1;");
    expect(h.runAction).toHaveBeenCalledTimes(1);
    expect(h.notificationFor).toHaveBeenCalledWith("create", 0);
    expect(h.showNotification).toHaveBeenCalledWith({ title: "T", body: "B" });
    expect(isBusy()).toBe(false);
  });

  it("invalidates the project's data-diff cache at start (pre-abort) and again on completion", async () => {
    const { promise } = run({ request: { kind: "promote", worktreePath: "/repo/wt" } });

    await promise;

    expect(h.invalidateDataDiffCache).toHaveBeenCalledTimes(2);
    expect(h.invalidateDataDiffCache).toHaveBeenNthCalledWith(1, "p1");
    expect(h.invalidateDataDiffCache).toHaveBeenNthCalledWith(2, "p1");
  });

  it("uses a custom notifier when provided and skips the default notificationFor", async () => {
    const notify = vi.fn().mockReturnValue({ title: "Custom", body: "x" });
    const { promise } = run({ request: { kind: "create", worktreePath: "/repo/wt" }, notify });

    await promise;

    expect(notify).toHaveBeenCalledWith({ code: 0 });
    expect(h.notificationFor).not.toHaveBeenCalled();
    expect(h.showNotification).toHaveBeenCalledWith({ title: "Custom", body: "x" });
  });

  it("passes a null spec through to showNotification (silent outcome)", async () => {
    h.notificationFor.mockReturnValue(null);
    const { promise } = run({ request: { kind: "create", worktreePath: "/repo/wt" } });

    await promise;

    expect(h.showNotification).toHaveBeenCalledWith(null);
  });

  it("returns {code:1,error} plus error/exit events and notifies on failure", async () => {
    h.runAction.mockRejectedValue(new Error("boom"));
    h.notificationFor.mockReturnValue({ title: "F", body: "f" });
    const { promise, events } = run({ request: { kind: "create", worktreePath: "/repo/wt" } });

    const result = await promise;

    expect(result).toEqual({ code: 1, error: "boom" });
    expect(events).toContainEqual({ type: "error", data: "boom" });
    expect(events).toContainEqual({ type: "exit", data: "1" });
    expect(h.notificationFor).toHaveBeenCalledWith("create", 1);
    expect(h.showNotification).toHaveBeenCalledWith({ title: "F", body: "f" });
    expect(isBusy()).toBe(false);
  });

  it("falls back to a generic message when the failure is not an Error", async () => {
    h.runAction.mockRejectedValue("just a string");
    const { promise, events } = run({ request: { kind: "create", worktreePath: "/repo/wt" } });

    const result = await promise;

    expect(result).toEqual({ code: 1, error: "action failed" });
    expect(events).toContainEqual({ type: "error", data: "action failed" });
  });

  describe("in-flight registry", () => {
    it("reports busy during a run and idle after it settles; cancel aborts the run", async () => {
      expect(isBusy()).toBe(false);

      let capturedSignal: AbortSignal | undefined;
      let resolveRun: () => void = () => {};
      h.runAction.mockImplementation(
        (_deps: unknown, _req: unknown, _onEvent: unknown, signal: AbortSignal) =>
          new Promise<void>((res) => {
            capturedSignal = signal;
            resolveRun = res;
          })
      );

      const { promise } = run({ runId: "run-cancel", request: { kind: "create", worktreePath: "/repo/wt" } });
      await vi.waitFor(() => expect(h.runAction).toHaveBeenCalled());

      expect(isBusy()).toBe(true);
      expect(capturedSignal?.aborted).toBe(false);

      cancel("run-cancel");
      expect(capturedSignal?.aborted).toBe(true);

      resolveRun();
      await promise;
      expect(isBusy()).toBe(false);
    });

    it("cancel is a no-op for an unknown runId", () => {
      expect(() => cancel("does-not-exist")).not.toThrow();
    });

    it("refuses a second concurrent action on the same project without touching its state", async () => {
      let resolveRun: () => void = () => {};
      h.runAction.mockImplementationOnce(() => new Promise<void>((res) => (resolveRun = res)));

      const first = run({ runId: "run-a", request: { kind: "refresh" } });
      await vi.waitFor(() => expect(h.runAction).toHaveBeenCalled());

      const second = run({ runId: "run-b", request: { kind: "promote", worktreePath: "/repo/wt" } });
      const result = await second.promise;

      expect(result).toEqual({ code: 1, error: "another action (refresh) is already running for this project — wait for it to finish" });
      expect(second.events).toContainEqual({ type: "exit", data: "1" });
      // The refused run never registered, started a snapshot run, or ran the action.
      expect(h.runAction).toHaveBeenCalledTimes(1);
      expect(h.snapStart).toHaveBeenCalledTimes(1);

      resolveRun();
      await first.promise;
      expect(isBusy()).toBe(false);
    });

    it("allows concurrent actions on different projects", async () => {
      let resolveRun: () => void = () => {};
      h.runAction.mockImplementationOnce(() => new Promise<void>((res) => (resolveRun = res)));

      const first = run({ projectId: "p1", runId: "run-a", request: { kind: "refresh" } });
      await vi.waitFor(() => expect(h.runAction).toHaveBeenCalled());

      const second = run({ projectId: "p2", runId: "run-b", request: { kind: "backup" } });
      const result = await second.promise;

      expect(result).toEqual({ code: 0 });
      expect(h.runAction).toHaveBeenCalledTimes(2);

      resolveRun();
      await first.promise;
      expect(isBusy()).toBe(false);
    });
  });

  describe("snapshot-rebuilding kinds", () => {
    it("records the run + refreshes topology on start, and marks it succeeded on success", async () => {
      const { promise } = run({ runId: "run-refresh", request: { kind: "refresh" } });

      const result = await promise;

      expect(h.snapStart).toHaveBeenCalledWith("p1", "refresh", "run-refresh", undefined);
      expect(h.refreshNow).toHaveBeenCalledTimes(2); // once on start, once in finally
      expect(h.snapSucceed).toHaveBeenCalledWith("p1", "run-refresh");
      expect(h.snapFail).not.toHaveBeenCalled();
      expect(result).toEqual({ code: 0 });
    });

    it("carries the promote source worktree path into the recorded run", async () => {
      const { promise } = run({ runId: "run-promote", request: { kind: "promote", worktreePath: "/repo/wt" } });

      await promise;

      expect(h.snapStart).toHaveBeenCalledWith("p1", "promote", "run-promote", "/repo/wt");
    });

    it("marks the rebuild failed when the snapshot mutation had started", async () => {
      h.runAction.mockImplementation((deps: { onSnapshotRebuildStart: () => void }) => {
        deps.onSnapshotRebuildStart();
        return Promise.reject(new Error("mid-rebuild"));
      });
      const { promise } = run({ runId: "run-fail", request: { kind: "refresh" } });

      const result = await promise;

      expect(h.snapFail).toHaveBeenCalledWith("p1", "run-fail", "mid-rebuild");
      expect(h.snapSucceed).not.toHaveBeenCalled();
      expect(result).toEqual({ code: 1, error: "mid-rebuild" });
    });

    it("clears the pending state (succeed) when it fails before touching the snapshot", async () => {
      h.runAction.mockRejectedValue(new Error("early"));
      const { promise } = run({ runId: "run-early", request: { kind: "restoreBackup", dbName: "base_bak_20260101000000" } });

      const result = await promise;

      expect(h.snapStart).toHaveBeenCalledWith("p1", "restoreBackup", "run-early", undefined);
      expect(h.snapSucceed).toHaveBeenCalledWith("p1", "run-early");
      expect(h.snapFail).not.toHaveBeenCalled();
      expect(result).toEqual({ code: 1, error: "early" });
    });
  });

  it("wires the git + connection-string helpers into the deps handed to runAction", async () => {
    h.getMainWorktreeRoot.mockResolvedValue("/repo");
    h.listWorktrees.mockResolvedValue([]);
    h.runAction.mockImplementation(
      async (deps: {
        getMainWorktreeRoot: () => Promise<string>;
        listWorktrees: () => Promise<unknown[]>;
        connectionStringForDb: (db: string) => string;
      }) => {
        await deps.getMainWorktreeRoot();
        await deps.listWorktrees();
        deps.connectionStringForDb("dev_wt_x");
      }
    );

    const { promise } = run({ request: { kind: "create", worktreePath: "/repo/wt" } });
    await promise;

    expect(h.getMainWorktreeRoot).toHaveBeenCalledWith("/repo");
    expect(h.listWorktrees).toHaveBeenCalledWith("/repo");
    expect(h.connectionStringForDb).toHaveBeenCalledWith(BASE_CONN, "dev_wt_x");
  });

  describe("lazy pg tool runner", () => {
    it("probes the server major and builds the runner once, reusing it across dumpRestore calls", async () => {
      const dumpRestore = vi.fn().mockResolvedValue(undefined);
      h.createPgToolRunner.mockReturnValue({ dumpRestore });
      h.serverMajorVersion.mockResolvedValue(16);
      h.runAction.mockImplementation(
        async (deps: { tools: { dumpRestore: (a: string, b: string, e: unknown) => Promise<void> } }, _req: unknown, onEvent: unknown) => {
          await deps.tools.dumpRestore("a", "b", onEvent);
          await deps.tools.dumpRestore("c", "d", onEvent);
        }
      );

      const { promise } = run({ runId: "run-tools", request: { kind: "drop", worktreePath: "/repo/wt" } });
      await promise;

      expect(h.serverMajorVersion).toHaveBeenCalledTimes(1);
      expect(h.createPgToolRunner).toHaveBeenCalledTimes(1);
      expect(h.createPgToolRunner).toHaveBeenCalledWith(BASE_CONN, expect.any(AbortSignal), 16);
      expect(dumpRestore).toHaveBeenCalledTimes(2);
      expect(dumpRestore).toHaveBeenNthCalledWith(1, "a", "b", expect.any(Function));
    });

    it("probes only once even when the first two dumpRestore calls race before the runner exists", async () => {
      const dumpRestore = vi.fn().mockResolvedValue(undefined);
      h.createPgToolRunner.mockReturnValue({ dumpRestore });
      h.serverMajorVersion.mockResolvedValue(16);
      h.runAction.mockImplementation(
        (deps: { tools: { dumpRestore: (a: string, b: string, e: unknown) => Promise<void> } }, _req: unknown, onEvent: unknown) =>
          Promise.all([deps.tools.dumpRestore("a", "b", onEvent), deps.tools.dumpRestore("c", "d", onEvent)])
      );

      const { promise } = run({ runId: "run-race", request: { kind: "drop", worktreePath: "/repo/wt" } });
      await promise;

      // The nullish-assignment guards the probe: concurrent callers share the one promise.
      expect(h.serverMajorVersion).toHaveBeenCalledTimes(1);
      expect(dumpRestore).toHaveBeenCalledTimes(2);
    });
  });
});
