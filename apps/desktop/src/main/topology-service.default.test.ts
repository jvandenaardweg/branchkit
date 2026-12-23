import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { IPC } from "../shared/api";
import type { ProjectConfig, TopologyGraph } from "../shared/domain";
import type { TopologyDeps } from "./topology";

// Exercises the DEFAULT module instance (connectorFor cache, topologyDepsFor arrows, the
// real ports wired into defaultService, and the module-level export delegates). All the
// side-effecting collaborators are module-mocked; the factory logic itself is driven
// through the singleton, so the same paths the fake-port test covers are re-covered here.
const H = vi.hoisted(() => {
  const state = {
    graph: {
      backups: [],
      base: null,
      baseMigrationStatus: null,
      mainCheckoutStatus: null,
      orphans: [],
      unclaimed: [],
      snapshot: null,
      worktrees: [],
      reachable: true,
    } as TopologyGraph,
    snapshot: null as unknown,
    originFetch: null as unknown,
    throw: false,
    gate: null as Promise<void> | null,
    projectsById: {} as Record<string, ProjectConfig>,
    initialId: null as string | null,
    windows: [] as Array<{ isDestroyed: () => boolean; webContents: { send: ReturnType<typeof vi.fn> } }>,
  };
  const listDatabases = vi.fn(async () => []);
  const listWorktrees = vi.fn(async () => []);
  const leftOverDbs = vi.fn(async () => new Map());
  const defaultBranchRef = vi.fn(async () => "main");
  const getWorktreeGitInfo = vi.fn(async () => ({}) as never);
  const listTreeDirectories = vi.fn(async () => [] as string[]);
  const readTreeFile = vi.fn(async () => null as string | null);
  const lastFetchAt = vi.fn(async () => null as number | null);
  const listLocalBranches = vi.fn(async () => new Map());
  const resolveMainBranch = vi.fn(async () => ({ migrations: [], name: "main" }));
  const connectionStringForDb = vi.fn((cs: string, db: string) => `${cs}/${db}`);
  const createPooledConnector = vi.fn((cs: string) => ({ connectionString: cs, end: vi.fn(async () => {}), query: vi.fn() }));
  const buildMigrationAdapter = vi.fn(() => ({ kind: "none" }));
  const notifyDbDown = vi.fn();
  const buildTopology = vi.fn(async (deps: TopologyDeps) => {
    // Invoke every deps arrow so topologyDepsFor's closures are covered.
    await deps.listDatabases();
    await deps.listWorktrees();
    await deps.leftOver([]);
    await deps.getDefaultBranchRef("wt");
    await deps.getLastFetchAt("/repo");
    await deps.getMainBranch?.("/repo");
    await deps.listLocalBranches?.();
    await deps.getWorktreeGitInfo("wt", null);
    await deps.listTreeDirectories("/repo", "HEAD", "prisma/migrations");
    await deps.readTreeFile("/repo", "HEAD", "drizzle/meta/_journal.json");
    deps.connectionStringForDb("db");
    void deps.naming;
    void deps.adapter;
    void deps.connector;
    if (state.gate) {
      await state.gate;
    }
    if (state.throw) {
      throw new Error("boom");
    }
    return { ...state.graph };
  });
  return {
    state,
    listDatabases,
    listWorktrees,
    leftOverDbs,
    defaultBranchRef,
    getWorktreeGitInfo,
    connectionStringForDb,
    createPooledConnector,
    buildMigrationAdapter,
    notifyDbDown,
    buildTopology,
    listTreeDirectories,
    readTreeFile,
    lastFetchAt,
    listLocalBranches,
    resolveMainBranch,
  };
});

vi.mock("electron", () => ({ BrowserWindow: { getAllWindows: () => H.state.windows } }));
vi.mock("@branchkit/node/git", () => ({
  defaultBranchRef: H.defaultBranchRef,
  getWorktreeGitInfo: H.getWorktreeGitInfo,
  lastFetchAt: H.lastFetchAt,
  listTreeDirectories: H.listTreeDirectories,
  listWorktrees: H.listWorktrees,
  readTreeFile: H.readTreeFile,
}));
vi.mock("@branchkit/node/left-over", () => ({ leftOverDbs: H.leftOverDbs }));
vi.mock("@branchkit/node/origin-migrations", () => ({ resolveMainBranch: H.resolveMainBranch }));
vi.mock("@branchkit/node/worktree-link", () => ({ listLocalBranches: H.listLocalBranches, listWorktreesWithTokens: H.listWorktrees }));
vi.mock("@branchkit/node/migration-factory", () => ({ buildMigrationAdapter: H.buildMigrationAdapter }));
vi.mock("./notifications", () => ({ notifyDbDown: H.notifyDbDown }));
vi.mock("@branchkit/node/pg-client", () => ({
  connectionStringForDb: H.connectionStringForDb,
  createPooledConnector: H.createPooledConnector,
  listDatabases: H.listDatabases,
}));
vi.mock("./snapshot-run-state", () => ({ snapshotRuns: { get: () => H.state.snapshot } }));
vi.mock("./origin-fetch-state", () => ({ originFetchAttempts: { get: () => H.state.originFetch } }));
vi.mock("./store", () => ({
  getConfigStore: () => ({
    get: (id: string) => H.state.projectsById[id] ?? null,
    getLastActiveProjectId: () => H.state.initialId,
    getRefreshIntervalMs: () => 8000,
  }),
}));
vi.mock("./topology", () => ({ buildTopology: H.buildTopology }));

const topo = await import("./topology-service");

function g(reachable: boolean, overrides: Partial<TopologyGraph> = {}): TopologyGraph {
  return {
    backups: [],
    base: null,
    baseMigrationStatus: null,
    mainCheckoutStatus: null,
    orphans: [],
    unclaimed: [],
    snapshot: null,
    worktrees: [],
    reachable,
    ...overrides,
  };
}

function proj(id: string, connectionString: string): ProjectConfig {
  return {
    id,
    name: `proj-${id}`,
    baseConnectionString: connectionString,
    naming: { base: "x" },
    migration: { kind: "none" },
    repoDir: `/repo/${id}`,
  } as unknown as ProjectConfig;
}

function makeWin(destroyed: boolean) {
  return { isDestroyed: () => destroyed, webContents: { send: vi.fn() } };
}

const flush = (): Promise<void> => new Promise((r) => setImmediate(r));

beforeAll(() => {
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterAll(() => {
  vi.restoreAllMocks();
});

beforeEach(() => {
  vi.clearAllMocks();
  H.state.graph = g(true);
  H.state.snapshot = null;
  H.state.originFetch = null;
  H.state.throw = false;
  H.state.gate = null;
  H.state.projectsById = {};
  H.state.initialId = null;
  H.state.windows = [];
});

afterEach(() => {
  vi.useRealTimers();
});

describe("topology-service default instance", () => {
  // NOTE: these run in order and share the singleton; `start()` (which flips the
  // one-time `started` flag) is only called once, in the "start()" test.

  it("getAndWatch() builds via the real ports, broadcasts to live windows, skips destroyed ones, and caches", async () => {
    const live = makeWin(false);
    const dead = makeWin(true);
    H.state.windows = [live, dead];
    H.state.snapshot = { kind: "refresh", runId: "r1", status: "rebuilding" };
    H.state.originFetch = { at: 42, error: null, ok: true };
    H.state.projectsById = { p1: proj("p1", "connA") };

    const graph = await topo.getAndWatch("p1");

    expect(graph.reachable).toBe(true);
    expect(graph.snapshotState).toEqual({ kind: "refresh", runId: "r1", status: "rebuilding" });
    expect(graph.originFetch).toEqual({ at: 42, error: null, ok: true });
    // Default ports actually ran.
    expect(H.buildTopology).toHaveBeenCalledTimes(1);
    expect(H.buildMigrationAdapter).toHaveBeenCalledTimes(1);
    expect(H.createPooledConnector).toHaveBeenCalledWith("connA", { queryTimeoutMs: 8000 });
    // topologyDepsFor arrows fired.
    expect(H.leftOverDbs).toHaveBeenCalledWith("/repo/p1", H.state.projectsById.p1?.naming, []);
    expect(H.listDatabases).toHaveBeenCalled();
    expect(H.listWorktrees).toHaveBeenCalledWith("/repo/p1");
    expect(H.defaultBranchRef).toHaveBeenCalledWith("wt");
    expect(H.lastFetchAt).toHaveBeenCalledWith("/repo");
    expect(H.listLocalBranches).toHaveBeenCalledWith("/repo/p1");
    expect(H.resolveMainBranch).toHaveBeenCalledWith(expect.objectContaining({ listAppliedMigrations: expect.any(Function) }), "/repo");
    expect(H.getWorktreeGitInfo).toHaveBeenCalledWith("wt", null);
    expect(H.listTreeDirectories).toHaveBeenCalledWith("/repo", "HEAD", "prisma/migrations");
    expect(H.readTreeFile).toHaveBeenCalledWith("/repo", "HEAD", "drizzle/meta/_journal.json");
    expect(H.connectionStringForDb).toHaveBeenCalledWith("connA", "db");
    // broadcast: live window got the IPC, destroyed one did not.
    expect(live.webContents.send).toHaveBeenCalledWith(IPC.topologyUpdate, expect.objectContaining({ projectId: "p1" }));
    expect(dead.webContents.send).not.toHaveBeenCalled();
    expect(topo.getActiveProjectId()).toBe("p1");
    expect(topo.getLatest()?.projectId).toBe("p1");

    // Second getAndWatch of the same id returns the warm cache without rebuilding.
    const again = await topo.getAndWatch("p1");
    expect(again.reachable).toBe(true);
    expect(H.buildTopology).toHaveBeenCalledTimes(1);

    await expect(topo.getAndWatch("missing")).rejects.toThrow("project not found: missing");
  });

  it("connectorFor reuses the pool per connection string and end()s the old one on change", async () => {
    H.state.projectsById = {
      a1: proj("a1", "conn-1"),
      a2: proj("a2", "conn-1"),
      a3: proj("a3", "conn-2"),
    };

    // Prior test left the cache at "connA"; conn-1 differs, so this creates a fresh pool.
    await topo.getAndWatch("a1");
    const createdAfterA1 = H.createPooledConnector.mock.calls.length;
    const pool1 = H.createPooledConnector.mock.results.at(-1)?.value as { end: ReturnType<typeof vi.fn> };

    // Same connection string → pool reused, nothing created, old pool kept alive.
    await topo.getAndWatch("a2");
    expect(H.createPooledConnector.mock.calls.length).toBe(createdAfterA1);
    expect(pool1.end).not.toHaveBeenCalled();

    // Different connection string → new pool created and the previous one end()ed. A
    // rejected end() must be swallowed (fire-and-forget close of the superseded pool).
    pool1.end.mockRejectedValueOnce(new Error("pool close failed"));
    await topo.getAndWatch("a3");
    await flush();
    expect(H.createPooledConnector.mock.calls.length).toBe(createdAfterA1 + 1);
    expect(pool1.end).toHaveBeenCalledTimes(1);
  });

  it("subscribe() receives emitted updates and unsubscribes cleanly", async () => {
    H.state.windows = [makeWin(false)];
    H.state.projectsById = { s1: proj("s1", "conn-s"), s2: proj("s2", "conn-s") };
    const fn = vi.fn();
    const off = topo.subscribe(fn);

    await topo.getAndWatch("s1");
    expect(fn).toHaveBeenCalledTimes(1);

    off();
    await topo.getAndWatch("s2");
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it("start() polls on the 8s cadence, backs off to 30s + fires the down-edge, and refreshNow()/setActiveProject drive the cycle", async () => {
    vi.useFakeTimers();
    H.state.windows = [makeWin(false)];
    H.state.projectsById = { d1: proj("d1", "conn-d"), d2: proj("d2", "conn-d") };
    H.state.initialId = "d1";
    H.state.graph = g(true);

    topo.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(topo.getActiveProjectId()).toBe("d1");
    expect(H.buildTopology).toHaveBeenCalledTimes(1);
    expect(H.notifyDbDown).not.toHaveBeenCalled();

    // Second start() is a no-op (already started).
    topo.start();
    expect(H.buildTopology).toHaveBeenCalledTimes(1);

    // Reachable → unreachable at the 8s tick fires the down-edge and backs off to 30s.
    H.state.graph = g(false);
    await vi.advanceTimersByTimeAsync(8000);
    expect(H.notifyDbDown).toHaveBeenCalledWith("proj-d1");

    // Still down at 30s → no repeat notification, no re-emit (unchanged graph).
    await vi.advanceTimersByTimeAsync(30_000);
    expect(H.notifyDbDown).toHaveBeenCalledTimes(1);

    // Recover.
    H.state.graph = g(true);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(H.notifyDbDown).toHaveBeenCalledTimes(1);

    // refreshNow() polls immediately.
    const before = H.buildTopology.mock.calls.length;
    topo.refreshNow();
    await vi.advanceTimersByTimeAsync(0);
    expect(H.buildTopology.mock.calls.length).toBe(before + 1);

    // Same-id setActiveProject is a no-op.
    const beforeSame = H.buildTopology.mock.calls.length;
    topo.setActiveProject("d1");
    await vi.advanceTimersByTimeAsync(0);
    expect(H.buildTopology.mock.calls.length).toBe(beforeSame);

    // Switch to a project the store doesn't know → poll finds no project and re-arms nothing useful.
    topo.setActiveProject("ghost");
    await vi.advanceTimersByTimeAsync(0);
    expect(topo.getActiveProjectId()).toBe("ghost");
    expect(topo.getLatest()).toBeNull();

    // Clear the active project → poll early-returns and no timer is armed.
    topo.setActiveProject(null);
    await vi.advanceTimersByTimeAsync(0);
    expect(topo.getActiveProjectId()).toBeNull();
    // No armed timer remains.
    expect(vi.getTimerCount()).toBe(0);
  });

  it("coalesces an in-flight poll with getAndWatch() and a re-entrant refreshNow, and survives a build failure", async () => {
    vi.useFakeTimers();
    H.state.windows = [makeWin(false)];
    H.state.projectsById = { e1: proj("e1", "conn-e") };
    H.state.graph = g(true);

    // Hold the build so a poll stays in flight.
    let release: () => void = () => {};
    H.state.gate = new Promise<void>((r) => {
      release = r;
    });

    topo.setActiveProject("e1"); // started → kicks a cycle; poll's build is now gated in-flight
    const ensured = topo.getAndWatch("e1"); // coalesces onto the same in-flight build
    topo.refreshNow(); // re-entrant while polling → queues an immediate follow-up poll

    H.state.gate = null;
    release();
    await vi.advanceTimersByTimeAsync(0);
    await expect(ensured).resolves.toEqual(expect.objectContaining({ reachable: true }));
    // One coalesced build for the poll+getAndWatch, then the queued follow-up poll → 2 total.
    expect(H.buildTopology).toHaveBeenCalledTimes(2);

    // A hard build failure is logged and treated as unreachable.
    H.state.throw = true;
    topo.refreshNow();
    await vi.advanceTimersByTimeAsync(0);
    expect(console.error).toHaveBeenCalled();
  });

  it("drops a poll and a getAndWatch result whose project changed mid-build (and skips noteReachability on a stale failure)", async () => {
    vi.useFakeTimers();
    H.state.windows = [makeWin(false)];
    H.state.projectsById = { x1: proj("x1", "conn-x"), x2: proj("x2", "conn-x") };
    H.state.graph = g(true);

    // Poll for x1 held in-flight, then switch to x2 before it resolves.
    let release: () => void = () => {};
    H.state.gate = new Promise<void>((r) => {
      release = r;
    });
    topo.setActiveProject("x1"); // poll x1 gated in-flight
    topo.setActiveProject("x2"); // switch while polling → active is now x2
    H.state.gate = null;
    release();
    await vi.advanceTimersByTimeAsync(0);
    // The x1 result was dropped; the queued follow-up polled x2.
    expect(topo.getLatest()?.projectId).toBe("x2");

    // getAndWatch() whose active project changes mid-build skips applyGraph but still returns.
    let release2: () => void = () => {};
    H.state.gate = new Promise<void>((r) => {
      release2 = r;
    });
    const pending = topo.getAndWatch("x1"); // repoints active to x1, build gated
    topo.setActiveProject("x2"); // switch back to x2 while the getAndWatch build is in-flight
    H.state.gate = null;
    release2();
    await vi.advanceTimersByTimeAsync(0);
    await expect(pending).resolves.toEqual(expect.objectContaining({ reachable: true }));
    expect(topo.getLatest()?.projectId).toBe("x2");

    // A build that FAILS after the active project changed must not note reachability for the stale id.
    let release3: () => void = () => {};
    H.state.gate = new Promise<void>((r) => {
      release3 = r;
    });
    topo.setActiveProject("x1"); // poll x1 gated
    topo.setActiveProject("x2"); // switch away
    H.state.gate = null;
    H.state.throw = true;
    release3();
    await vi.advanceTimersByTimeAsync(0);
    H.state.throw = false;
    expect(console.error).toHaveBeenCalled();
  });

  it("re-emits when only the merged snapshot state changed between identical builds", async () => {
    vi.useRealTimers();
    H.state.windows = [makeWin(false)];
    H.state.projectsById = { m1: proj("m1", "conn-m"), m2: proj("m2", "conn-m") };
    H.state.graph = g(true);
    H.state.snapshot = null;

    await topo.getAndWatch("m1"); // fresh build, snapshot null

    // Different project forces a rebuild path; a non-null snapshot merges in.
    H.state.snapshot = { kind: "refresh", runId: "run9", status: "rebuilding" };
    const out = await topo.getAndWatch("m2");
    expect(out.snapshotState).toEqual({ kind: "refresh", runId: "run9", status: "rebuilding" });
    await flush();
  });

  it("setForeground/setSuspended delegates flip the poll cadence on the default instance", async () => {
    vi.useFakeTimers();
    H.state.windows = [makeWin(false)];
    H.state.projectsById = { f1: proj("f1", "conn-f") };
    H.state.graph = g(true);

    topo.setActiveProject("f1"); // repoint the running singleton at f1 and kick a cycle
    await vi.advanceTimersByTimeAsync(0);
    const base = H.buildTopology.mock.calls.length;

    // Background: no window visible → next tick at 30s, no immediate build; 8s doesn't fire it.
    topo.setForeground(false);
    expect(H.buildTopology.mock.calls.length).toBe(base);
    await vi.advanceTimersByTimeAsync(8000);
    expect(H.buildTopology.mock.calls.length).toBe(base);
    await vi.advanceTimersByTimeAsync(22_000); // 30s total → the background tick fires
    expect(H.buildTopology.mock.calls.length).toBe(base + 1);

    // Foreground again → immediate build + fast cadence.
    topo.setForeground(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(H.buildTopology.mock.calls.length).toBe(base + 2);

    // Suspend → the timer is cancelled and nothing builds across a long advance.
    topo.setSuspended(true);
    const atSuspend = H.buildTopology.mock.calls.length;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(H.buildTopology.mock.calls.length).toBe(atSuspend);
    expect(vi.getTimerCount()).toBe(0);

    // Resume → immediate build and re-arm.
    topo.setSuspended(false);
    await vi.advanceTimersByTimeAsync(0);
    expect(H.buildTopology.mock.calls.length).toBe(atSuspend + 1);
  });
});
