import type { MigrationStatus } from "@branchkit/core/promote-presentation";
import { withPlatform } from "@branchkit/node/testing/with-platform";
import type { MenuItemConstructorOptions } from "electron";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { IPC, type TopologyUpdate } from "../shared/api";
import type { OrphanNode, TopologyGraph, WorktreeNode } from "../shared/domain";

// --- Electron: capture the Tray instance + nativeTheme handlers, and record the last
// menu template passed to Menu.buildFromTemplate (which we identity-return so we can read it).
const electronMock = vi.hoisted(() => {
  const trayInstances: FakeTrayLike[] = [];
  const nativeThemeHandlers: Record<string, () => void> = {};
  const nativeTheme = { shouldUseDarkColors: false, on: vi.fn((event: string, cb: () => void) => (nativeThemeHandlers[event] = cb)) };
  const trayState = { throwOnConstruct: false };
  class FakeTray {
    handlers: Record<string, () => void> = {};
    setToolTip = vi.fn();
    setImage = vi.fn();
    setTitle = vi.fn();
    setContextMenu = vi.fn();
    on = vi.fn((event: string, cb: () => void) => (this.handlers[event] = cb));
    image: unknown;
    constructor(image: unknown) {
      if (trayState.throwOnConstruct) {
        throw new Error("no status area");
      }
      this.image = image;
      trayInstances.push(this as unknown as FakeTrayLike);
    }
  }
  return {
    trayState,
    trayInstances,
    nativeThemeHandlers,
    Tray: FakeTray,
    Menu: { buildFromTemplate: vi.fn((template: MenuItemConstructorOptions[]) => template) },
    nativeTheme,
    dialog: { showMessageBoxSync: vi.fn(() => 0) },
    clipboard: { writeText: vi.fn() },
    shell: { openPath: vi.fn(() => Promise.resolve("")) },
    BrowserWindow: { getAllWindows: vi.fn((): unknown[] => []) },
  };
});

interface FakeTrayLike {
  handlers: Record<string, () => void>;
  on: ReturnType<typeof vi.fn>;
  setContextMenu: ReturnType<typeof vi.fn>;
  setImage: ReturnType<typeof vi.fn>;
  setTitle: ReturnType<typeof vi.fn>;
  setToolTip: ReturnType<typeof vi.fn>;
}

const fsMock = vi.hoisted(() => ({ isDirectory: true }));
vi.mock("node:fs", async (importOriginal) => ({
  ...(await importOriginal<typeof import("node:fs")>()),
  existsSync: vi.fn(() => true),
  statSync: vi.fn(() => ({ isDirectory: () => fsMock.isDirectory })),
}));

vi.mock("electron", () => ({
  Tray: electronMock.Tray,
  Menu: electronMock.Menu,
  nativeTheme: electronMock.nativeTheme,
  dialog: electronMock.dialog,
  clipboard: electronMock.clipboard,
  shell: electronMock.shell,
  BrowserWindow: electronMock.BrowserWindow,
}));

const topoMock = vi.hoisted(() => {
  const state: { subscribeCb: ((u: TopologyUpdate) => void) | null; latest: TopologyUpdate | null; activeId: string | null } = {
    subscribeCb: null,
    latest: null,
    activeId: null,
  };
  return {
    state,
    subscribe: vi.fn((fn: (u: TopologyUpdate) => void) => {
      state.subscribeCb = fn;
      return () => {};
    }),
    getLatest: vi.fn(() => state.latest),
    getActiveProjectId: vi.fn(() => state.activeId),
    refreshNow: vi.fn(),
    setActiveProject: vi.fn(),
  };
});

vi.mock("./topology-service", () => ({
  subscribe: topoMock.subscribe,
  getLatest: topoMock.getLatest,
  getActiveProjectId: topoMock.getActiveProjectId,
  refreshNow: topoMock.refreshNow,
  setActiveProject: topoMock.setActiveProject,
}));

const actionMock = vi.hoisted(() => {
  const state = { busy: false, runImpl: (_args: unknown) => Promise.resolve({}) as Promise<unknown> };
  return {
    state,
    isBusy: vi.fn(() => state.busy),
    runProjectAction: vi.fn((args: unknown) => state.runImpl(args)),
  };
});

vi.mock("./action-service", () => ({ isBusy: actionMock.isBusy, runProjectAction: actionMock.runProjectAction }));

vi.mock("@branchkit/node/pg-client", () => ({ connectionStringForDb: vi.fn((conn: string, db: string) => `${conn}/${db}`) }));

const storeMock = vi.hoisted(() => {
  const setLastActiveProjectId = vi.fn();
  const state: { projects: Record<string, unknown>[] } = { projects: [] };
  const configStore = {
    list: () => state.projects,
    get: (id: string) => state.projects.find((p) => p.id === id) ?? null,
    setLastActiveProjectId,
  };
  return { state, setLastActiveProjectId, getConfigStore: vi.fn(() => configStore) };
});

vi.mock("./store", () => ({ getConfigStore: storeMock.getConfigStore }));

vi.mock("./tray-icons", () => ({ trayStatusIcon: vi.fn((tone: string, dark: boolean) => ({ tone, dark })) }));

// Capture the tray's updater-status subscription so tests can push statuses into the menu.
const updaterMock = vi.hoisted(() => {
  const state: { statusCb: ((status: unknown) => void) | null; installResult: { ok: boolean; reason?: "busy" } } = {
    statusCb: null,
    installResult: { ok: true },
  };
  return {
    state,
    onUpdaterStatus: vi.fn((cb: (status: unknown) => void) => {
      state.statusCb = cb;
      return () => {};
    }),
    installDownloadedUpdate: vi.fn(() => Promise.resolve(state.installResult)),
  };
});

vi.mock("./updater", () => ({
  onUpdaterStatus: updaterMock.onUpdaterStatus,
  installDownloadedUpdate: updaterMock.installDownloadedUpdate,
}));

const { initTray } = await import("./tray");

// --- fixtures -------------------------------------------------------------------------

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

function orphan(overrides: Partial<OrphanNode> = {}): OrphanNode {
  return { connectionString: "", connections: 0, meta: {}, name: "app_dev_gone", sizeLabel: "0 B", ...overrides };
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

function snapshotNode(drift: { ahead: number; behind: number } | null) {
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

function project(id: string, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return { id, name: `Project ${id}`, baseConnectionString: "postgres://localhost/base", ...extra };
}

function makeUpdate(g: TopologyGraph, projectId = "p1", builtAt = 1000): TopologyUpdate {
  return { graph: g, projectId, builtAt };
}

// --- helpers --------------------------------------------------------------------------

function currentTray(): FakeTrayLike {
  return electronMock.trayInstances.at(-1) as FakeTrayLike;
}

function lastTemplate(): MenuItemConstructorOptions[] {
  return electronMock.Menu.buildFromTemplate.mock.lastCall?.[0] as MenuItemConstructorOptions[];
}

function flatten(items: MenuItemConstructorOptions[]): MenuItemConstructorOptions[] {
  const out: MenuItemConstructorOptions[] = [];
  for (const item of items) {
    out.push(item);
    if (Array.isArray(item.submenu)) {
      out.push(...flatten(item.submenu as MenuItemConstructorOptions[]));
    }
  }
  return out;
}

function findItem(label: string, items = lastTemplate()): MenuItemConstructorOptions | undefined {
  return flatten(items).find((i) => i.label === label);
}

function findByPrefix(prefix: string, items = lastTemplate()): MenuItemConstructorOptions | undefined {
  return flatten(items).find((i) => typeof i.label === "string" && i.label.startsWith(prefix));
}

function deferred<T>(): { promise: Promise<T>; resolve: (v: T) => void } {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => (resolve = r));
  return { promise, resolve };
}

async function flush(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
  await new Promise((r) => setTimeout(r, 0));
}

const showMainWindow = vi.fn();

beforeEach(() => {
  vi.clearAllMocks();
  electronMock.trayState.throwOnConstruct = false;
  electronMock.trayInstances.length = 0;
  topoMock.state.subscribeCb = null;
  topoMock.state.latest = null;
  topoMock.state.activeId = null;
  actionMock.state.busy = false;
  actionMock.state.runImpl = () => Promise.resolve({});
  updaterMock.state.statusCb = null;
  updaterMock.state.installResult = { ok: true };
  storeMock.state.projects = [];
  electronMock.nativeTheme.shouldUseDarkColors = false;
  electronMock.BrowserWindow.getAllWindows.mockReturnValue([]);
});

// --------------------------------------------------------------------------------------

describe("initTray", () => {
  it("creates the tray, wires listeners, and renders a 'no project' menu initially", () => {
    initTray({ showMainWindow });
    expect(currentTray().setToolTip).toHaveBeenCalledWith("Branchkit");
    expect(topoMock.subscribe).toHaveBeenCalledTimes(1);
    expect(electronMock.nativeTheme.on).toHaveBeenCalledWith("updated", expect.any(Function));
    // Initial render (no active project).
    expect(findItem("No project configured")).toBeDefined();
    expect(findItem("Open Branchkit")).toBeDefined();
    expect(findByPrefix("Updated ")).toBeDefined();
    expect(flatten(lastTemplate()).some((i) => i.role === "quit")).toBe(true);
    // Muted icon, no attention count in the tooltip (setTitle is mac-only).
    expect(currentTray().setToolTip).toHaveBeenLastCalledWith("Branchkit");
  });

  it("degrades to window-only (no crash, no subscriptions) when Tray creation throws", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    electronMock.trayState.throwOnConstruct = true;
    expect(() => initTray({ showMainWindow })).not.toThrow();
    expect(electronMock.trayInstances).toHaveLength(0);
    expect(topoMock.subscribe).not.toHaveBeenCalled();
    expect(console.error).toHaveBeenCalled();
  });
});

describe("rendering from a topology update", () => {
  beforeEach(() => {
    storeMock.state.projects = [project("p1"), project("p2")];
    initTray({ showMainWindow });
  });

  it("renders worktree rows, snapshot, orphans, switcher, and attention count", () => {
    const g = graph({
      worktrees: [
        worktree({ branch: "green-wt", dbExists: true, path: "/repo/green", dbName: "db_green", lastCommitAt: 200 }),
        worktree({ branch: "red-wt", dbExists: true, path: "/repo/red", migrations: migrations({ ahead: ["m1"] }), lastCommitAt: 100 }),
        worktree({ branch: "no-db", dbExists: false, path: "/repo/nodb", lastCommitAt: 50 }),
      ],
      snapshot: snapshotNode({ ahead: 0, behind: 0 }),
      orphans: [orphan({ name: "o1" }), orphan({ name: "o2", meta: { protectedAt: "2026-01-01" } })],
    });
    withPlatform("darwin", () => topoMock.state.subscribeCb?.(makeUpdate(g)));

    expect(findByPrefix("green-wt")).toBeDefined();
    // dbExists worktree submenu has re-clone / drop / promote / copy.
    expect(findItem("Copy connection URL")).toBeDefined();
    expect(findItem("Re-clone from snapshot…")).toBeDefined();
    expect(findItem("Drop database…")).toBeDefined();
    expect(findItem("Promote to base…")).toBeDefined();
    // missing-db worktree offers Create database.
    expect(findItem("Create database")).toBeDefined();
    // snapshot + refresh.
    expect(findByPrefix("Snapshot: ")).toBeDefined();
    expect(findItem("Refresh snapshot")).toBeDefined();
    // orphans: 2 total (plural), 1 sweepable.
    expect(findByPrefix("2 orphaned databases")).toBeDefined();
    expect(findItem("Sweep orphaned databases…")).toBeDefined();
    // switcher present (>1 project).
    expect(findItem("Project")).toBeDefined();
    // one red worktree → attention count in the tooltip on every platform…
    expect(currentTray().setToolTip).toHaveBeenLastCalledWith("Branchkit — 1 needs attention");
    // …and mirrored into the title (setTitle is a mac-only API; render was platform-pinned above).
    expect(currentTray().setTitle).toHaveBeenLastCalledWith("1", { fontType: "monospacedDigit" });
    // red overall tone → icon rebuilt.
    expect(currentTray().setImage).toHaveBeenCalled();
  });

  it("pluralises the attention tooltip and skips setTitle off-mac", () => {
    const g = graph({
      worktrees: [
        worktree({ path: "/repo/a", migrations: migrations({ ahead: ["m1"] }) }),
        worktree({ path: "/repo/b", branch: "b", dbName: "db_b", migrations: migrations({ ahead: ["m2"] }) }),
      ],
    });
    currentTray().setTitle.mockClear(); // drop the initTray render (host platform)
    withPlatform("linux", () => topoMock.state.subscribeCb?.(makeUpdate(g)));
    expect(currentTray().setToolTip).toHaveBeenLastCalledWith("Branchkit — 2 need attention");
    expect(currentTray().setTitle).not.toHaveBeenCalled();
  });

  it("clears the mac title when nothing needs attention", () => {
    withPlatform("darwin", () => topoMock.state.subscribeCb?.(makeUpdate(graph({ worktrees: [worktree()] }))));
    expect(currentTray().setTitle).toHaveBeenLastCalledWith("", { fontType: "monospacedDigit" });
    expect(currentTray().setToolTip).toHaveBeenLastCalledWith("Branchkit");
  });

  it("shows 'No worktrees' when reachable with none, and omits snapshot/switcher branches", () => {
    storeMock.state.projects = [project("p1")]; // single project → no switcher
    topoMock.state.subscribeCb?.(makeUpdate(graph({ worktrees: [], snapshot: null })));
    expect(findItem("No worktrees")).toBeDefined();
    expect(findByPrefix("Snapshot: ")).toBeUndefined();
    expect(findItem("Project")).toBeUndefined();
  });

  it("pluralises the sweep confirmation when multiple orphans are sweepable", async () => {
    electronMock.dialog.showMessageBoxSync.mockReturnValueOnce(1);
    topoMock.state.activeId = "p1";
    const g = graph({ orphans: [orphan({ name: "o1" }), orphan({ name: "o2" })] });
    topoMock.state.latest = makeUpdate(g);
    topoMock.state.subscribeCb?.(makeUpdate(g));
    findItem("Sweep orphaned databases…")?.click?.(undefined as never, undefined as never, undefined as never);
    expect(electronMock.dialog.showMessageBoxSync).toHaveBeenLastCalledWith(
      expect.objectContaining({ message: expect.stringContaining("Drop 2 orphaned databases") })
    );
    await flush();
  });

  it("renders 'No project configured' when the active id has no matching project in the store", () => {
    topoMock.state.activeId = "p1";
    storeMock.state.projects = []; // list().find → undefined → ?? null
    topoMock.state.latest = makeUpdate(graph({ worktrees: [worktree()] }), "p1", Date.now());
    electronMock.nativeThemeHandlers.updated?.();
    expect(findItem("No project configured")).toBeDefined();
  });

  it("renders a singular orphan row and no sweep item when all orphans are protected", () => {
    topoMock.state.subscribeCb?.(makeUpdate(graph({ orphans: [orphan({ meta: { protectedAt: "2026-01-01" } })] })));
    expect(findByPrefix("1 orphaned database")).toBeDefined();
    // exact singular (no trailing 's'): ensure the plural label is absent.
    expect(flatten(lastTemplate()).some((i) => i.label === "1 orphaned databases")).toBe(false);
    expect(findItem("Sweep orphaned databases…")).toBeUndefined();
  });

  it("falls back to an empty model when the update's project is unknown", () => {
    storeMock.state.projects = []; // list().find → undefined
    topoMock.state.subscribeCb?.(makeUpdate(graph({ worktrees: [worktree()] }), "ghost"));
    expect(findItem("No project configured")).toBeDefined();
  });
});

describe("worktree submenu actions", () => {
  let g: TopologyGraph;
  beforeEach(() => {
    storeMock.state.projects = [project("p1")];
    initTray({ showMainWindow });
    g = graph({
      worktrees: [
        worktree({ branch: "wt", dbExists: true, path: "/repo/wt", dbName: "db_wt" }),
        worktree({ branch: "nodb", dbExists: false, path: "/repo/nodb", dbName: "db_nodb" }),
      ],
      snapshot: snapshotNode({ ahead: 2, behind: 0 }),
      orphans: [orphan()],
    });
    topoMock.state.subscribeCb?.(makeUpdate(g));
    // Keep the cached model available for the post-action re-render (renderFromLatest).
    topoMock.state.activeId = "p1";
    topoMock.state.latest = makeUpdate(g);
  });

  it("Reveal folder opens the worktree path", () => {
    fsMock.isDirectory = true;
    findItem("Reveal folder")?.click?.(undefined as never, undefined as never, undefined as never);
    expect(electronMock.shell.openPath).toHaveBeenCalledWith("/repo/wt");
  });

  it("Reveal folder never opens a path that is not a directory", () => {
    fsMock.isDirectory = false;
    electronMock.shell.openPath.mockClear();
    findItem("Reveal folder")?.click?.(undefined as never, undefined as never, undefined as never);
    expect(electronMock.shell.openPath).not.toHaveBeenCalled();
    fsMock.isDirectory = true;
  });

  it("Copy connection URL writes the derived URL, and no-ops without a base connection string", () => {
    findItem("Copy connection URL")?.click?.(undefined as never, undefined as never, undefined as never);
    expect(electronMock.clipboard.writeText).toHaveBeenCalledWith("postgres://localhost/base/db_wt");

    // project without a base connection string → no-op.
    electronMock.clipboard.writeText.mockClear();
    storeMock.state.projects = [project("p1", { baseConnectionString: undefined })];
    findItem("Copy connection URL")?.click?.(undefined as never, undefined as never, undefined as never);
    expect(electronMock.clipboard.writeText).not.toHaveBeenCalled();

    // project no longer in the store (get → null) → no-op via optional chaining.
    storeMock.state.projects = [];
    findItem("Copy connection URL")?.click?.(undefined as never, undefined as never, undefined as never);
    expect(electronMock.clipboard.writeText).not.toHaveBeenCalled();
  });

  it("Create database runs an ensure action directly (no confirm)", async () => {
    // The action receives a no-op onEvent; invoke it to exercise that callback.
    actionMock.state.runImpl = (args) => {
      (args as { onEvent: () => void }).onEvent();
      return Promise.resolve({});
    };
    findItem("Create database")?.click?.(undefined as never, undefined as never, undefined as never);
    await flush();
    expect(actionMock.runProjectAction).toHaveBeenCalledTimes(1);
    expect(actionMock.runProjectAction.mock.calls[0][0]).toMatchObject({
      projectId: "p1",
      request: { kind: "ensure", worktreePath: "/repo/nodb" },
    });
  });

  it("Drop database confirms then runs when confirmed", async () => {
    electronMock.dialog.showMessageBoxSync.mockReturnValueOnce(1);
    findItem("Drop database…")?.click?.(undefined as never, undefined as never, undefined as never);
    await flush();
    expect(actionMock.runProjectAction.mock.calls[0][0]).toMatchObject({ request: { kind: "drop", worktreePath: "/repo/wt" } });
  });

  it("Re-clone cancels (dialog returns 0) → no action", async () => {
    electronMock.dialog.showMessageBoxSync.mockReturnValueOnce(0);
    findItem("Re-clone from snapshot…")?.click?.(undefined as never, undefined as never, undefined as never);
    await flush();
    expect(actionMock.runProjectAction).not.toHaveBeenCalled();
  });

  it("Promote confirms then runs", async () => {
    electronMock.dialog.showMessageBoxSync.mockReturnValueOnce(1);
    findItem("Promote to base…")?.click?.(undefined as never, undefined as never, undefined as never);
    await flush();
    expect(actionMock.runProjectAction.mock.calls[0][0]).toMatchObject({ request: { kind: "promote", worktreePath: "/repo/wt" } });
  });

  it("Refresh snapshot runs a refresh action after confirm-less click", async () => {
    findItem("Refresh snapshot")?.click?.(undefined as never, undefined as never, undefined as never);
    await flush();
    expect(actionMock.runProjectAction.mock.calls[0][0]).toMatchObject({ request: { kind: "refresh" } });
  });

  it("Sweep orphaned databases confirms then runs", async () => {
    electronMock.dialog.showMessageBoxSync.mockReturnValueOnce(1);
    findItem("Sweep orphaned databases…")?.click?.(undefined as never, undefined as never, undefined as never);
    await flush();
    expect(actionMock.runProjectAction.mock.calls[0][0]).toMatchObject({ request: { kind: "sweepOrphans" } });
  });
});

describe("runTrayAction lifecycle and guards", () => {
  let g: TopologyGraph;
  beforeEach(() => {
    storeMock.state.projects = [project("p1")];
    initTray({ showMainWindow });
    g = graph({
      worktrees: [
        worktree({ branch: "wt", dbExists: false, path: "/repo/wt" }),
        worktree({ branch: "wt2", dbExists: false, path: "/repo/wt2" }),
      ],
      snapshot: snapshotNode({ ahead: 0, behind: 0 }),
    });
    topoMock.state.activeId = "p1";
    topoMock.state.latest = makeUpdate(g);
    topoMock.state.subscribeCb?.(makeUpdate(g));
  });

  it("shows a 'Running …' row while in-flight and blocks a second concurrent action", async () => {
    const d = deferred<unknown>();
    actionMock.state.runImpl = () => d.promise;

    findItem("Create database")?.click?.(undefined as never, undefined as never, undefined as never);
    // Synchronous re-render inside runTrayAction should surface the running row.
    expect(findByPrefix("Running ensure")).toBeDefined();
    expect(actionMock.runProjectAction).toHaveBeenCalledTimes(1);

    // A second click while runningKind is set is refused by the guard.
    findItem("Refresh snapshot")?.click?.(undefined as never, undefined as never, undefined as never);
    expect(actionMock.runProjectAction).toHaveBeenCalledTimes(1);

    d.resolve({});
    await flush();
    // Cleared, and a refresh was requested to reflect the result.
    expect(topoMock.refreshNow).toHaveBeenCalled();
    expect(findByPrefix("Running")).toBeUndefined();
  });

  it("refuses to run while the action service reports busy", async () => {
    actionMock.state.busy = true;
    findItem("Create database")?.click?.(undefined as never, undefined as never, undefined as never);
    await flush();
    expect(actionMock.runProjectAction).not.toHaveBeenCalled();
  });
});

describe("base pending migrations", () => {
  beforeEach(() => {
    storeMock.state.projects = [project("p1")];
    initTray({ showMainWindow });
  });

  it("renders the pending row and runs migrateBase behind a confirm", async () => {
    electronMock.dialog.showMessageBoxSync.mockReturnValueOnce(1);
    const g = graph({ baseMigrationStatus: { canMigrate: true, defaultBranchWorktreePath: "/repo/main", pending: ["m1", "m2"] } });
    topoMock.state.activeId = "p1";
    topoMock.state.latest = makeUpdate(g);
    topoMock.state.subscribeCb?.(makeUpdate(g));

    expect(findItem("Base: 2 pending migrations")).toBeDefined();
    findItem("Run base migrations…")?.click?.(undefined as never, undefined as never, undefined as never);
    await flush();

    expect(electronMock.dialog.showMessageBoxSync).toHaveBeenLastCalledWith(
      expect.objectContaining({ message: expect.stringContaining("Apply 2 pending migrations") })
    );
    expect(actionMock.runProjectAction.mock.calls[0][0]).toMatchObject({
      projectId: "p1",
      request: { kind: "migrateBase", worktreePath: "/repo/main" },
    });
  });

  it("singularises the row and omits the run item when no default-branch worktree exists", () => {
    const g = graph({ baseMigrationStatus: { canMigrate: true, defaultBranchWorktreePath: null, pending: ["m1"] } });
    topoMock.state.subscribeCb?.(makeUpdate(g));

    expect(findItem("Base: 1 pending migration")).toBeDefined();
    expect(findItem("Run base migrations…")).toBeUndefined();
  });
});

describe("updater status row", () => {
  beforeEach(() => {
    storeMock.state.projects = [project("p1")];
    initTray({ showMainWindow });
    topoMock.state.activeId = "p1";
    topoMock.state.latest = makeUpdate(graph());
  });

  it("shows a non-clickable hint while an update is only available", () => {
    updaterMock.state.statusCb?.({ state: "available", version: "9.9.9", releaseNotes: null });

    const row = findItem("Update available: v9.9.9");
    expect(row).toBeDefined();
    expect(row?.enabled).toBe(false);
    expect(row?.click).toBeUndefined();
  });

  it("a downloaded update renders a clickable row that installs", async () => {
    updaterMock.state.statusCb?.({ state: "downloaded", version: "9.9.9", releaseNotes: null });

    findItem("Restart to update to v9.9.9")?.click?.(undefined as never, undefined as never, undefined as never);
    await flush();

    expect(updaterMock.installDownloadedUpdate).toHaveBeenCalledTimes(1);
    expect(electronMock.dialog.showMessageBoxSync).not.toHaveBeenCalled();
  });

  it("tells the user when the install is deferred behind a running action", async () => {
    updaterMock.state.installResult = { ok: false, reason: "busy" };
    updaterMock.state.statusCb?.({ state: "downloaded", version: "9.9.9", releaseNotes: null });

    findItem("Restart to update to v9.9.9")?.click?.(undefined as never, undefined as never, undefined as never);
    await flush();

    expect(electronMock.dialog.showMessageBoxSync).toHaveBeenCalledWith(
      expect.objectContaining({ message: expect.stringContaining("after the running action") })
    );
  });
});

describe("project switcher", () => {
  beforeEach(() => {
    storeMock.state.projects = [project("p1"), project("p2")];
    initTray({ showMainWindow });
    topoMock.state.subscribeCb?.(makeUpdate(graph({ worktrees: [worktree()] })));
  });

  it("switches active project, persists it, and broadcasts to live windows only", () => {
    const liveSend = vi.fn();
    const deadSend = vi.fn();
    electronMock.BrowserWindow.getAllWindows.mockReturnValue([
      { isDestroyed: () => false, webContents: { send: liveSend } },
      { isDestroyed: () => true, webContents: { send: deadSend } },
    ]);
    const switcher = findItem("Project");
    const p2 = (switcher?.submenu as MenuItemConstructorOptions[] | undefined)?.find((i) => i.label === "Project p2");
    p2?.click?.(undefined as never, undefined as never, undefined as never);

    expect(storeMock.setLastActiveProjectId).toHaveBeenCalledWith("p2");
    expect(topoMock.setActiveProject).toHaveBeenCalledWith("p2");
    expect(liveSend).toHaveBeenCalledWith(IPC.activeProjectChanged, "p2");
    expect(deadSend).not.toHaveBeenCalled();
  });

  it("marks the active project as checked in the radio group", () => {
    topoMock.state.activeId = "p2";
    topoMock.state.latest = makeUpdate(graph({ worktrees: [worktree()] }));
    electronMock.nativeThemeHandlers.updated?.();
    const switcher = findItem("Project");
    const items = switcher?.submenu as MenuItemConstructorOptions[];
    expect(items.find((i) => i.label === "Project p2")?.checked).toBe(true);
    expect(items.find((i) => i.label === "Project p1")?.checked).toBe(false);
  });
});

describe("Open Branchkit", () => {
  it("invokes the injected showMainWindow", () => {
    storeMock.state.projects = [project("p1")];
    initTray({ showMainWindow });
    findItem("Open Branchkit")?.click?.(undefined as never, undefined as never, undefined as never);
    expect(showMainWindow).toHaveBeenCalled();
  });
});

describe("hover + appearance refresh", () => {
  beforeEach(() => {
    storeMock.state.projects = [project("p1")];
    initTray({ showMainWindow });
  });

  it("mouse-enter re-renders and kicks a real poll when the cache is stale or missing", () => {
    // No latest → stale.
    currentTray().handlers["mouse-enter"]?.();
    expect(topoMock.refreshNow).toHaveBeenCalledTimes(1);

    // Explicitly stale timestamp.
    topoMock.state.latest = makeUpdate(graph(), "p1", Date.now() - 10_000);
    topoMock.refreshNow.mockClear();
    currentTray().handlers["mouse-enter"]?.();
    expect(topoMock.refreshNow).toHaveBeenCalledTimes(1);
  });

  it("mouse-enter re-renders but does NOT poll when the cache is fresh", () => {
    topoMock.state.activeId = "p1";
    topoMock.state.latest = makeUpdate(graph(), "p1", Date.now());
    currentTray().handlers["mouse-enter"]?.();
    expect(topoMock.refreshNow).not.toHaveBeenCalled();
    expect(electronMock.Menu.buildFromTemplate).toHaveBeenCalled();
  });

  it("nativeTheme 'updated' re-renders from the latest cache", () => {
    electronMock.nativeTheme.shouldUseDarkColors = true;
    electronMock.Menu.buildFromTemplate.mockClear();
    electronMock.nativeThemeHandlers.updated?.();
    expect(electronMock.Menu.buildFromTemplate).toHaveBeenCalledTimes(1);
  });

  it("renders a 'loading…' model when the cached graph belongs to a different project", () => {
    topoMock.state.activeId = "p1";
    topoMock.state.latest = makeUpdate(graph({ worktrees: [worktree()] }), "other", Date.now());
    electronMock.nativeThemeHandlers.updated?.();
    expect(findByPrefix("Project p1: loading…")).toBeDefined();
  });
});
