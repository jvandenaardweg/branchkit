import type { WorktreeOpsContext } from "@branchkit/core/worktree-ops";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { ActionRequest, ProjectConfig } from "../shared/domain";
import { type ActionService, type ActionServicePorts, createActionService } from "./action-service";

// action-service is a pure orchestrator: every side-effecting collaborator is an
// injected port, so the tests build the service over vi.fn-backed ports and observe
// only wiring (no real pg/electron/git/tools). snapshotRebuildKind is a pure
// re-export from shared/domain and deliberately runs for real. The default module
// instance's real wiring is covered by action-service.default.test.ts.

const BASE_CONN = "postgres://u:p@localhost:5432/base";

const PROJECT = {
  baseConnectionString: BASE_CONN,
  naming: { baseDbName: "base", snapshotDbName: "snap", devDbPrefix: "dev_wt_", backupInfix: "_bak_" },
  injection: { mode: "display" },
  provisioning: { autoDrop: false, autoEnsure: false, notifyOnSuccess: true, shadowDb: false },
  migration: { kind: "none" },
  repoDir: "/repo",
} as unknown as ProjectConfig;

// Captured probe query so tests can assert the reachability check ran.
let queryFn: ReturnType<typeof vi.fn>;
let connectorEnd: ReturnType<typeof vi.fn>;
let opsCtx: WorktreeOpsContext;

type Ports = { [K in keyof ActionServicePorts]: ActionServicePorts[K] };

function makePorts(overrides: Partial<Ports> = {}): {
  [K in keyof ActionServicePorts]: ActionServicePorts[K] extends (...args: never[]) => unknown
    ? ReturnType<typeof vi.fn> & ActionServicePorts[K]
    : ActionServicePorts[K];
} {
  queryFn = vi.fn().mockResolvedValue({ rows: [{ "?column?": 1 }] });
  connectorEnd = vi.fn().mockResolvedValue(undefined);
  const connector = {
    end: connectorEnd,
    withClient: vi.fn(async (_db: string, fn: (c: unknown) => unknown) => fn({ query: queryFn })),
  };
  opsCtx = {
    connector,
    tools: { dumpRestore: vi.fn().mockResolvedValue(undefined) },
    naming: PROJECT.naming,
    migrations: { adapter: true },
    onEvent: () => {},
  } as never;
  return {
    clearAppliedMigrationsCache: vi.fn(),
    connectionStringForDb: vi.fn((cs: string, db: string) => `${cs}/${db}`),
    createOpsContext: vi.fn((opts) => {
      opsCtx = { ...opsCtx, onEvent: opts.onEvent, onSnapshotRebuildStart: opts.onSnapshotRebuildStart };
      return { connector, ctx: opsCtx };
    }),
    fetchOriginForProject: vi.fn().mockResolvedValue({ refUpdates: [] }),
    getBranchForPath: vi.fn().mockResolvedValue("wt"),
    getMainWorktreeRoot: vi.fn().mockResolvedValue("/repo"),
    getProject: vi.fn(() => PROJECT),
    invalidateDataDiffCache: vi.fn(),
    listWorktrees: vi.fn().mockResolvedValue([]),
    notificationFor: vi.fn().mockReturnValue(null),
    pgRootDir: vi.fn(() => "/pg/root"),
    refreshTopology: vi.fn(),
    runAction: vi.fn().mockResolvedValue(undefined),
    showNotification: vi.fn(),
    snapshotRuns: { fail: vi.fn(), start: vi.fn(), succeed: vi.fn() },
    ...overrides,
  } as never;
}

let ports: ReturnType<typeof makePorts>;
let service: ActionService;

function run(args: { projectId?: string; runId?: string; request: ActionRequest; notify?: (r: unknown) => unknown }) {
  const events: { type: string; data: string }[] = [];
  const promise = service.runProjectAction({
    projectId: args.projectId ?? "p1",
    runId: args.runId ?? "run-1",
    request: args.request,
    onEvent: (e) => events.push(e),
    notify: args.notify as never,
  });
  return { promise, events };
}

beforeEach(() => {
  ports = makePorts();
  service = createActionService(ports);
});

describe("runProjectAction", () => {
  it("returns {code:1} with error/exit events when the project is not found", async () => {
    ports.getProject.mockReturnValue(null);
    const { promise, events } = run({ projectId: "nope", request: { kind: "create", worktreePath: "/repo/wt" } });

    const result = await promise;

    expect(result).toEqual({ code: 1, error: "project not found: nope" });
    expect(events).toEqual([
      { type: "error", data: "project not found: nope" },
      { type: "exit", data: "1" },
    ]);
    expect(ports.runAction).not.toHaveBeenCalled();
    expect(service.isBusy()).toBe(false);
  });

  it("probes reachability, runs the action, and returns {code:0} on success", async () => {
    ports.notificationFor.mockReturnValue({ title: "T", body: "B" });
    const { promise } = run({ request: { kind: "create", worktreePath: "/repo/wt" } });

    const result = await promise;

    expect(result).toEqual({ code: 0 });
    // The ops context is assembled through the shared factory with the app's pool
    // tuning, pg root, and this run's abort signal.
    expect(ports.createOpsContext).toHaveBeenCalledWith({
      connectionString: BASE_CONN,
      migration: PROJECT.migration,
      naming: PROJECT.naming,
      onEvent: expect.any(Function),
      onSnapshotRebuildStart: expect.any(Function),
      pool: { idleTimeoutMillis: 5000 },
      tools: { pgRootDir: "/pg/root", signal: expect.any(AbortSignal) },
    });
    // The run-scoped pool is torn down so nothing stays parked between actions,
    // and the poll's applied-migrations cache is dropped on completion.
    expect(connectorEnd).toHaveBeenCalledTimes(1);
    expect(ports.clearAppliedMigrationsCache).toHaveBeenCalledTimes(1);
    expect(queryFn).toHaveBeenCalledWith("SELECT 1;");
    expect(ports.runAction).toHaveBeenCalledTimes(1);
    expect(ports.notificationFor).toHaveBeenCalledWith("create", 0);
    expect(ports.showNotification).toHaveBeenCalledWith({ title: "T", body: "B" });
    expect(service.isBusy()).toBe(false);
  });

  it("skips the reachability probe for fetchOrigin (git-only, must work with Postgres down)", async () => {
    const { promise } = run({ request: { kind: "fetchOrigin" } });

    const result = await promise;

    expect(result).toEqual({ code: 0 });
    expect(queryFn).not.toHaveBeenCalled();
    expect(ports.runAction).toHaveBeenCalledTimes(1);
  });

  it("wires the fetchOrigin dep to fetchOriginForProject with the project's id + repoDir", async () => {
    const { promise } = run({ request: { kind: "fetchOrigin" } });
    await promise;

    const deps = ports.runAction.mock.calls[0][0];
    await deps.fetchOrigin();
    expect(ports.fetchOriginForProject).toHaveBeenCalledWith(PROJECT.id, "/repo");
  });

  it("hands the factory's tools + adapter to runAction (no second assembly path)", async () => {
    const { promise } = run({ request: { kind: "create", worktreePath: "/repo/wt" } });
    await promise;

    const deps = ports.runAction.mock.calls[0][0];
    expect(deps.ctx.tools).toBe(opsCtx.tools);
    expect(deps.ctx.migrations).toBe(opsCtx.migrations);
    expect(ports.runAction).toHaveBeenCalledWith(expect.anything(), expect.anything(), expect.any(Function), expect.any(AbortSignal));
  });

  it("invalidates the project's data-diff cache at start (pre-abort) and again on completion", async () => {
    const { promise } = run({ request: { kind: "promote", worktreePath: "/repo/wt" } });

    await promise;

    expect(ports.invalidateDataDiffCache).toHaveBeenCalledTimes(2);
    expect(ports.invalidateDataDiffCache).toHaveBeenNthCalledWith(1, "p1");
    expect(ports.invalidateDataDiffCache).toHaveBeenNthCalledWith(2, "p1");
  });

  it("uses a custom notifier when provided and skips the default notificationFor", async () => {
    const notify = vi.fn().mockReturnValue({ title: "Custom", body: "x" });
    const { promise } = run({ request: { kind: "create", worktreePath: "/repo/wt" }, notify });

    await promise;

    expect(notify).toHaveBeenCalledWith({ code: 0 });
    expect(ports.notificationFor).not.toHaveBeenCalled();
    expect(ports.showNotification).toHaveBeenCalledWith({ title: "Custom", body: "x" });
  });

  it("passes a null spec through to showNotification (silent outcome)", async () => {
    ports.notificationFor.mockReturnValue(null);
    const { promise } = run({ request: { kind: "create", worktreePath: "/repo/wt" } });

    await promise;

    expect(ports.showNotification).toHaveBeenCalledWith(null);
  });

  it("returns {code:1,error} plus error/exit events and notifies on failure", async () => {
    ports.runAction.mockRejectedValue(new Error("boom"));
    ports.notificationFor.mockReturnValue({ title: "F", body: "f" });
    const { promise, events } = run({ request: { kind: "create", worktreePath: "/repo/wt" } });

    const result = await promise;

    expect(result).toEqual({ code: 1, error: "boom" });
    expect(events).toContainEqual({ type: "error", data: "boom" });
    expect(events).toContainEqual({ type: "exit", data: "1" });
    expect(ports.notificationFor).toHaveBeenCalledWith("create", 1);
    expect(ports.showNotification).toHaveBeenCalledWith({ title: "F", body: "f" });
    expect(service.isBusy()).toBe(false);
  });

  it("falls back to a generic message when the failure is not an Error", async () => {
    ports.runAction.mockRejectedValue("just a string");
    const { promise, events } = run({ request: { kind: "create", worktreePath: "/repo/wt" } });

    const result = await promise;

    expect(result).toEqual({ code: 1, error: "action failed" });
    expect(events).toContainEqual({ type: "error", data: "action failed" });
  });

  describe("in-flight registry", () => {
    it("reports busy during a run and idle after it settles; cancel aborts the run", async () => {
      expect(service.isBusy()).toBe(false);

      let capturedSignal: AbortSignal | undefined;
      let resolveRun: () => void = () => {};
      ports.runAction.mockImplementation(
        (_deps: unknown, _req: unknown, _onEvent: unknown, signal: AbortSignal) =>
          new Promise<void>((res) => {
            capturedSignal = signal;
            resolveRun = res;
          })
      );

      const { promise } = run({ runId: "run-cancel", request: { kind: "create", worktreePath: "/repo/wt" } });
      await vi.waitFor(() => expect(ports.runAction).toHaveBeenCalled());

      expect(service.isBusy()).toBe(true);
      expect(capturedSignal?.aborted).toBe(false);

      service.cancel("run-cancel");
      expect(capturedSignal?.aborted).toBe(true);

      resolveRun();
      await promise;
      expect(service.isBusy()).toBe(false);
    });

    it("cancel is a no-op for an unknown runId", () => {
      expect(() => service.cancel("does-not-exist")).not.toThrow();
    });

    it("refuses a second concurrent action on the same project without touching its state", async () => {
      let resolveRun: () => void = () => {};
      ports.runAction.mockImplementationOnce(() => new Promise<void>((res) => (resolveRun = res)));

      const first = run({ runId: "run-a", request: { kind: "refresh" } });
      await vi.waitFor(() => expect(ports.runAction).toHaveBeenCalled());

      const second = run({ runId: "run-b", request: { kind: "promote", worktreePath: "/repo/wt" } });
      const result = await second.promise;

      expect(result).toEqual({ code: 1, error: "another action (refresh) is already running for this project — wait for it to finish" });
      expect(second.events).toContainEqual({ type: "exit", data: "1" });
      // The refused run never registered, started a snapshot run, or ran the action.
      expect(ports.runAction).toHaveBeenCalledTimes(1);
      expect(ports.snapshotRuns.start).toHaveBeenCalledTimes(1);

      resolveRun();
      await first.promise;
      expect(service.isBusy()).toBe(false);
    });

    it("exempts fetchOrigin from the per-project mutex in both directions, and it never counts as busy", async () => {
      // A long-running fetch (up to 120s) is git-only: it must not block DB actions,
      // be blocked by them, disable tray items, or pause the auto-provision backstop.
      let resolveFetch: () => void = () => {};
      ports.runAction.mockImplementationOnce(() => new Promise<void>((res) => (resolveFetch = res)));

      const fetch = run({ runId: "run-fetch", request: { kind: "fetchOrigin" } });
      await vi.waitFor(() => expect(ports.runAction).toHaveBeenCalled());
      expect(service.isBusy()).toBe(false);

      // A DB action on the same project proceeds while the fetch is in flight…
      const refresh = run({ runId: "run-refresh", request: { kind: "refresh" } });
      await expect(refresh.promise).resolves.toEqual({ code: 0 });

      // …and a fetch proceeds while a DB action is in flight.
      let resolveAction: () => void = () => {};
      ports.runAction.mockImplementationOnce(() => new Promise<void>((res) => (resolveAction = res)));
      const backup = run({ runId: "run-backup", request: { kind: "backup" } });
      await vi.waitFor(() => expect(ports.runAction).toHaveBeenCalledTimes(3));
      expect(service.isBusy()).toBe(true);

      const secondFetch = run({ runId: "run-fetch-2", request: { kind: "fetchOrigin" } });
      await expect(secondFetch.promise).resolves.toEqual({ code: 0 });

      resolveAction();
      await backup.promise;
      resolveFetch();
      await fetch.promise;
      expect(service.isBusy()).toBe(false);
    });

    it("allows concurrent actions on different projects", async () => {
      let resolveRun: () => void = () => {};
      ports.runAction.mockImplementationOnce(() => new Promise<void>((res) => (resolveRun = res)));

      const first = run({ projectId: "p1", runId: "run-a", request: { kind: "refresh" } });
      await vi.waitFor(() => expect(ports.runAction).toHaveBeenCalled());

      const second = run({ projectId: "p2", runId: "run-b", request: { kind: "backup" } });
      const result = await second.promise;

      expect(result).toEqual({ code: 0 });
      expect(ports.runAction).toHaveBeenCalledTimes(2);

      resolveRun();
      await first.promise;
      expect(service.isBusy()).toBe(false);
    });
  });

  describe("snapshot-rebuilding kinds", () => {
    it("records the run + refreshes topology on start, and marks it succeeded on success", async () => {
      const { promise } = run({ runId: "run-refresh", request: { kind: "refresh" } });

      const result = await promise;

      expect(ports.snapshotRuns.start).toHaveBeenCalledWith("p1", "refresh", "run-refresh", undefined);
      expect(ports.refreshTopology).toHaveBeenCalledTimes(2); // once on start, once in finally
      expect(ports.snapshotRuns.succeed).toHaveBeenCalledWith("p1", "run-refresh");
      expect(ports.snapshotRuns.fail).not.toHaveBeenCalled();
      expect(result).toEqual({ code: 0 });
    });

    it("carries the promote source worktree path into the recorded run", async () => {
      const { promise } = run({ runId: "run-promote", request: { kind: "promote", worktreePath: "/repo/wt" } });

      await promise;

      expect(ports.snapshotRuns.start).toHaveBeenCalledWith("p1", "promote", "run-promote", "/repo/wt");
    });

    it("marks the rebuild failed when the snapshot mutation had started", async () => {
      ports.runAction.mockImplementation((deps: { ctx: { onSnapshotRebuildStart: () => void } }) => {
        deps.ctx.onSnapshotRebuildStart();
        return Promise.reject(new Error("mid-rebuild"));
      });
      const { promise } = run({ runId: "run-fail", request: { kind: "refresh" } });

      const result = await promise;

      expect(ports.snapshotRuns.fail).toHaveBeenCalledWith("p1", "run-fail", "mid-rebuild");
      expect(ports.snapshotRuns.succeed).not.toHaveBeenCalled();
      expect(result).toEqual({ code: 1, error: "mid-rebuild" });
    });

    it("clears the pending state (succeed) when it fails before touching the snapshot", async () => {
      ports.runAction.mockRejectedValue(new Error("early"));
      const { promise } = run({ runId: "run-early", request: { kind: "restoreBackup", dbName: "base_bak_20260101000000" } });

      const result = await promise;

      expect(ports.snapshotRuns.start).toHaveBeenCalledWith("p1", "restoreBackup", "run-early", undefined);
      expect(ports.snapshotRuns.succeed).toHaveBeenCalledWith("p1", "run-early");
      expect(ports.snapshotRuns.fail).not.toHaveBeenCalled();
      expect(result).toEqual({ code: 1, error: "early" });
    });
  });

  it("wires the git + connection-string helpers into the deps handed to runAction", async () => {
    ports.runAction.mockImplementation(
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

    expect(ports.getMainWorktreeRoot).toHaveBeenCalledWith("/repo");
    expect(ports.listWorktrees).toHaveBeenCalledWith("/repo");
    expect(ports.connectionStringForDb).toHaveBeenCalledWith(BASE_CONN, "dev_wt_x");
  });
});
