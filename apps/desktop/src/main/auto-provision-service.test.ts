import { beforeEach, describe, expect, it, vi } from "vitest";

import type { TopologyUpdate } from "../shared/api";
import type { ProjectConfig, ProvisioningSettings, TopologyGraph } from "../shared/domain";

// Every collaborator of auto-provision-service.ts is a module-level import, so each is mocked here.
const h = vi.hoisted(() => {
  const fn = () => vi.fn();

  return {
    // ./action-service
    isBusy: fn(),
    runProjectAction: fn(),
    // ./auto-provision-model
    planAutoProvision: fn(),
    ensureNotification: fn(),
    dropNotification: fn(),
    // ./store
    getConfigStore: fn(),
    // ./topology-service
    subscribe: fn(),
    refreshNow: fn(),
  };
});

vi.mock("./action-service", () => ({ isBusy: h.isBusy, runProjectAction: h.runProjectAction }));

vi.mock("./auto-provision-model", () => ({
  planAutoProvision: h.planAutoProvision,
  ensureNotification: h.ensureNotification,
  dropNotification: h.dropNotification,
}));

vi.mock("./store", () => ({ getConfigStore: h.getConfigStore }));
vi.mock("./topology-service", () => ({ subscribe: h.subscribe, refreshNow: h.refreshNow }));

import { startAutoProvisionService } from "./auto-provision-service";

type UpdateCallback = (update: TopologyUpdate) => void;

/** Wire the service and hand back the topology callback it registered with subscribe(). */
function subscribeCallback(): UpdateCallback {
  startAutoProvisionService();
  const calls = h.subscribe.mock.calls;

  return calls[calls.length - 1][0] as UpdateCallback;
}

function useProject(project: ProjectConfig | null): void {
  h.getConfigStore.mockReturnValue({ get: () => project });
}

function makeProject(
  provisioning: Partial<ProvisioningSettings> = {},
  injection: ProjectConfig["injection"] = { mode: "display" }
): ProjectConfig {
  return {
    provisioning: { autoDrop: false, autoEnsure: false, notifyOnSuccess: true, shadowDb: false, ...provisioning },
    injection,
  } as unknown as ProjectConfig;
}

function makeGraph(worktrees: Array<{ branch: string | null; path: string }> = []): TopologyGraph {
  return {
    backups: [],
    base: null,
    baseMigrationStatus: null,
    mainCheckoutStatus: null,
    orphans: [],
    unclaimed: [],
    reachable: true,
    snapshot: null,
    worktrees: worktrees as unknown as TopologyGraph["worktrees"],
  };
}

function makeUpdate(graph: TopologyGraph, projectId = "p1"): TopologyUpdate {
  return { builtAt: 1, graph, projectId };
}

/** A macrotask boundary drains every microtask queued by the awaited runProjectAction chain. */
const flush = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

beforeEach(() => {
  vi.clearAllMocks();
  h.isBusy.mockReturnValue(false);
  h.runProjectAction.mockResolvedValue({ code: 0 });
  h.subscribe.mockReturnValue(() => {});
  h.planAutoProvision.mockReturnValue({ ensures: [], drops: [], nextState: {} });
  h.ensureNotification.mockReturnValue(() => null);
  h.dropNotification.mockReturnValue(() => null);
});

describe("startAutoProvisionService", () => {
  it("subscribes to topology updates and returns the unsubscribe", () => {
    const unsub = vi.fn();

    h.subscribe.mockReturnValue(unsub);
    expect(startAutoProvisionService()).toBe(unsub);
    expect(h.subscribe).toHaveBeenCalledTimes(1);
  });
});

describe("handleUpdate no-ops", () => {
  it("does nothing when the project is gone", () => {
    useProject(null);
    subscribeCallback()(makeUpdate(makeGraph()));
    expect(h.planAutoProvision).not.toHaveBeenCalled();
    expect(h.runProjectAction).not.toHaveBeenCalled();
    expect(h.refreshNow).not.toHaveBeenCalled();
  });

  it("does nothing when neither autoEnsure nor autoDrop is enabled", () => {
    useProject(makeProject());
    subscribeCallback()(makeUpdate(makeGraph()));
    expect(h.planAutoProvision).not.toHaveBeenCalled();
    expect(h.runProjectAction).not.toHaveBeenCalled();
  });

  it("does nothing while a user-initiated action is in flight", () => {
    useProject(makeProject({ autoEnsure: true }));
    h.isBusy.mockReturnValue(true);
    subscribeCallback()(makeUpdate(makeGraph()));
    expect(h.planAutoProvision).not.toHaveBeenCalled();
    expect(h.runProjectAction).not.toHaveBeenCalled();
  });

  it("plans but runs nothing (and skips the refresh) when there is neither an ensure nor a drop", () => {
    useProject(makeProject({ autoDrop: true }));
    h.planAutoProvision.mockReturnValue({ ensures: [], drops: [], nextState: {} });
    subscribeCallback()(makeUpdate(makeGraph()));
    expect(h.planAutoProvision).toHaveBeenCalledTimes(1);
    expect(h.runProjectAction).not.toHaveBeenCalled();
    expect(h.refreshNow).not.toHaveBeenCalled();
  });
});

describe("handleUpdate planning", () => {
  it("passes the graph, provisioning, attempt state, and current time to the planner", () => {
    const project = makeProject({ autoEnsure: true });

    useProject(project);
    const graph = makeGraph();

    subscribeCallback()(makeUpdate(graph));
    const [g, settings, state, now] = h.planAutoProvision.mock.calls[0];

    expect(g).toBe(graph);
    expect(settings).toBe(project.provisioning);
    expect(typeof state).toBe("object");
    expect(typeof now).toBe("number");
  });
});

describe("handleUpdate ensures", () => {
  it("runs an ensure per planned worktree, resolving the branch label with a path fallback", async () => {
    const project = makeProject({ autoEnsure: true }, { mode: "file", targetFile: ".env.local", key: "DATABASE_URL" });

    useProject(project);
    h.planAutoProvision.mockReturnValue({ ensures: ["/wt/a", "/wt/missing"], drops: [], nextState: {} });
    h.ensureNotification.mockImplementation((_settings, _injection, label) => `ensure-notify:${label}`);
    const graph = makeGraph([{ branch: "feature/a", path: "/wt/a" }]);

    subscribeCallback()(makeUpdate(graph));
    await flush();

    expect(h.runProjectAction).toHaveBeenCalledTimes(2);

    const first = h.runProjectAction.mock.calls[0][0];

    expect(first.projectId).toBe("p1");
    expect(first.request).toEqual({ kind: "ensure", worktreePath: "/wt/a" });
    expect(first.notify).toBe("ensure-notify:feature/a");
    expect(first.runId).toMatch(/^auto_\d+$/);
    // The progress sink is a real no-op arrow — invoke it so it is exercised.
    expect(first.onEvent()).toBeUndefined();

    const second = h.runProjectAction.mock.calls[1][0];

    expect(second.request).toEqual({ kind: "ensure", worktreePath: "/wt/missing" });
    // No matching worktree in the graph -> branchLabel falls back to the path.
    expect(second.notify).toBe("ensure-notify:/wt/missing");

    expect(h.ensureNotification).toHaveBeenNthCalledWith(1, project.provisioning, project.injection, "feature/a");
    expect(h.ensureNotification).toHaveBeenNthCalledWith(2, project.provisioning, project.injection, "/wt/missing");
    expect(h.refreshNow).toHaveBeenCalledTimes(1);
  });
});

describe("handleUpdate drops", () => {
  it("runs a dropOrphan per planned orphan database and refreshes afterward", async () => {
    useProject(makeProject({ autoDrop: true }));
    h.planAutoProvision.mockReturnValue({ ensures: [], drops: ["app_dev_wt_gone"], nextState: {} });
    h.dropNotification.mockImplementation((db) => `drop-notify:${db}`);

    subscribeCallback()(makeUpdate(makeGraph()));
    await flush();

    expect(h.runProjectAction).toHaveBeenCalledTimes(1);
    const call = h.runProjectAction.mock.calls[0][0];

    expect(call.request).toEqual({ kind: "dropOrphan", dbName: "app_dev_wt_gone", unattended: true });
    expect(call.notify).toBe("drop-notify:app_dev_wt_gone");
    expect(call.runId).toMatch(/^auto_\d+$/);
    expect(call.onEvent()).toBeUndefined();
    expect(h.dropNotification).toHaveBeenCalledWith("app_dev_wt_gone");
    expect(h.refreshNow).toHaveBeenCalledTimes(1);
  });
});

describe("handleUpdate re-entrancy", () => {
  it("ignores overlapping updates while an auto-run is already in flight", async () => {
    useProject(makeProject({ autoEnsure: true }));
    h.planAutoProvision.mockReturnValue({ ensures: ["/wt/a"], drops: [], nextState: {} });

    let resolveRun: (result: { code: 0 | 1 }) => void = () => {};

    h.runProjectAction.mockReturnValue(
      new Promise((resolve) => {
        resolveRun = resolve;
      })
    );

    const graph = makeGraph([{ branch: "feature/a", path: "/wt/a" }]);
    const cb = subscribeCallback();

    cb(makeUpdate(graph)); // starts the run and parks on the pending runProjectAction
    cb(makeUpdate(graph)); // re-entrant: running === true, so it must be a no-op

    expect(h.planAutoProvision).toHaveBeenCalledTimes(1);
    expect(h.runProjectAction).toHaveBeenCalledTimes(1);
    expect(h.refreshNow).not.toHaveBeenCalled();

    resolveRun({ code: 0 });
    await flush();
    expect(h.refreshNow).toHaveBeenCalledTimes(1);
  });
});
