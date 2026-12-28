import { beforeEach, describe, expect, it, vi } from "vitest";

// All collaborators of ipc.ts are module-level imports, so every one is mocked here.
const h = vi.hoisted(() => {
  const fn = () => vi.fn();

  return {
    // electron
    ipcHandle: fn(),
    ipcOn: fn(),
    fromWebContents: fn(),
    showOpenDialog: fn(),
    clipboardWrite: fn(),
    clipboardRead: fn(),
    openPath: fn(),
    // node:fs
    existsSync: fn(),
    statSync: fn(),
    // core
    isBackupDbName: fn(),
    backupBehindMain: fn(),
    listManagedDbs: fn(),
    setWorktreeDbProtected: fn(),
    detectInjectionTarget: fn(),
    // ./store
    getConfigStore: fn(),
    // ./app-url-policy
    appUrlPolicy: fn(),
    isAppRendererUrl: fn(),
    // ./cli-config
    syncCliProjectsFile: fn(),
    // ./cli-install
    getCliInstallStatus: fn(),
    installCliShim: fn(),
    uninstallCliShim: fn(),
    // ./git
    getMainWorktreeRoot: fn(),
    listStaleWorktrees: fn(),
    listWorktrees: fn(),
    pruneWorktrees: fn(),
    // ./integrations
    applyIntegration: fn(),
    assertIntegrationTool: fn(),
    getIntegrationsStatus: fn(),
    previewIntegration: fn(),
    // ./login-items
    getLoginItemState: fn(),
    setOpenAtLogin: fn(),
    // ./migration-diff
    worktreeMigrationDiff: fn(),
    // ./migration-factory
    buildMigrationAdapter: fn(),
    // ./pg-client
    createConnector: fn(),
    testConnection: fn(),
    // ./pg-tools
    availablePgMajors: fn(),
    // ./repo-inspect
    inspectRepoDir: fn(),
    // ./action-service
    runProjectAction: fn(),
    cancel: fn(),
    // ./fetch-service
    fetchRunNow: fn(),
    // ./git-watcher-service
    watcherRearm: fn(),
    // ./topology-service
    getAndWatch: fn(),
    refreshNow: fn(),
    setActiveProject: fn(),
  };
});

vi.mock("electron", () => ({
  ipcMain: { handle: h.ipcHandle, on: h.ipcOn },
  BrowserWindow: { fromWebContents: h.fromWebContents },
  clipboard: { writeText: h.clipboardWrite, readText: h.clipboardRead },
  dialog: { showOpenDialog: h.showOpenDialog },
  shell: { openPath: h.openPath },
}));

vi.mock("node:fs", () => ({ existsSync: h.existsSync, statSync: h.statSync }));

// Partial: only isBackupDbName is scripted — the unmocked ./data-diff module needs the
// real devDbNameForBranch/assertSafeIdentifier (and core's data-diff engine runs for real).
vi.mock("@branchkit/core/worktree-naming", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@branchkit/core/worktree-naming")>()),
  isBackupDbName: h.isBackupDbName,
}));

vi.mock("@branchkit/core/env-injection", () => ({ detectInjectionTarget: h.detectInjectionTarget }));

vi.mock("@branchkit/core/worktree-ops", () => ({
  backupBehindMain: h.backupBehindMain,
  listManagedDbs: h.listManagedDbs,
  setWorktreeDbProtected: h.setWorktreeDbProtected,
}));

vi.mock("./store", () => ({ getConfigStore: h.getConfigStore }));
vi.mock("./app-url-policy", () => ({ appUrlPolicy: h.appUrlPolicy, isAppRendererUrl: h.isAppRendererUrl }));
vi.mock("./cli-config", () => ({ syncCliProjectsFile: h.syncCliProjectsFile }));

vi.mock("./cli-install", () => ({
  getCliInstallStatus: h.getCliInstallStatus,
  installCliShim: h.installCliShim,
  uninstallCliShim: h.uninstallCliShim,
}));

vi.mock("@branchkit/node/git", () => ({
  // There is no repo: git can't say what it has on the branches.
  execGit: () => Promise.reject(new Error("not a git repository")),
  readCommonDir: () => Promise.reject(new Error("not a git repository")),
  getMainWorktreeRoot: h.getMainWorktreeRoot,
  listStaleWorktrees: h.listStaleWorktrees,
  listWorktrees: h.listWorktrees,
  pruneWorktrees: h.pruneWorktrees,
}));

vi.mock("./integrations", () => ({
  applyIntegration: h.applyIntegration,
  assertIntegrationTool: h.assertIntegrationTool,
  getIntegrationsStatus: h.getIntegrationsStatus,
  previewIntegration: h.previewIntegration,
}));

vi.mock("./login-items", () => ({ getLoginItemState: h.getLoginItemState, setOpenAtLogin: h.setOpenAtLogin }));
vi.mock("./migration-diff", () => ({ worktreeMigrationDiff: h.worktreeMigrationDiff }));
vi.mock("@branchkit/node/migration-factory", () => ({ buildMigrationAdapter: h.buildMigrationAdapter }));
vi.mock("@branchkit/node/pg-client", () => ({ createConnector: h.createConnector, testConnection: h.testConnection }));
vi.mock("./pg-tools", () => ({ availablePgMajors: h.availablePgMajors }));
vi.mock("./repo-inspect", () => ({ inspectRepoDir: h.inspectRepoDir }));
vi.mock("./action-service", () => ({ runProjectAction: h.runProjectAction, cancel: h.cancel }));
vi.mock("./fetch-service", () => ({ runNow: h.fetchRunNow }));
vi.mock("./git-watcher-service", () => ({ rearm: h.watcherRearm }));
vi.mock("./topology-service", () => ({ getAndWatch: h.getAndWatch, refreshNow: h.refreshNow, setActiveProject: h.setActiveProject }));

import { IPC } from "../shared/api";
import { invalidateDataDiffCache } from "./data-diff";
import { registerIpc } from "./ipc";

const PROJECT = {
  repoDir: "/repo",
  baseConnectionString: "postgres://u:p@localhost/base",
  naming: { devDbPrefix: "app_dev_wt_", baseDbName: "app_dev", snapshotDbName: "app_snap", backupInfix: "_bak_" },
  migration: { kind: "none" as const },
};

const store = {
  list: vi.fn(),
  add: vi.fn(),
  update: vi.fn(),
  remove: vi.fn(),
  get: vi.fn(),
  getLastActiveProjectId: vi.fn(),
  setLastActiveProjectId: vi.fn(),
  getRefreshIntervalMs: vi.fn(),
  setRefreshIntervalMs: vi.fn(),
};

/** A senderFrame whose url is trusted (isAppRendererUrl mocked to true by default). */
function trustedEvent(extra: Record<string, unknown> = {}) {
  const frame = { url: "app://renderer/index.html" };
  const sender = { mainFrame: frame, isDestroyed: () => false, send: vi.fn() };

  return { senderFrame: frame, sender, ...extra };
}

/** Map of every registered invoke channel -> its (sender-validating) wrapper. */
function invokeHandlers(): Map<string, (event: unknown, ...args: unknown[]) => unknown> {
  const map = new Map<string, (event: unknown, ...args: unknown[]) => unknown>();

  for (const [ch, fn] of h.ipcHandle.mock.calls) {
    map.set(ch as string, fn as (event: unknown, ...args: unknown[]) => unknown);
  }

  return map;
}

function onHandlers(): Map<string, (event: unknown, ...args: unknown[]) => unknown> {
  const map = new Map<string, (event: unknown, ...args: unknown[]) => unknown>();

  for (const [ch, fn] of h.ipcOn.mock.calls) {
    map.set(ch as string, fn as (event: unknown, ...args: unknown[]) => unknown);
  }

  return map;
}

let handlers: Map<string, (event: unknown, ...args: unknown[]) => unknown>;

/** Invoke a registered invoke-channel handler with a trusted event by default. */
function call(channel: string, ...args: unknown[]): unknown {
  return handlers.get(channel)?.(trustedEvent(), ...args);
}

beforeEach(() => {
  vi.clearAllMocks();
  h.getConfigStore.mockReturnValue(store);
  h.isAppRendererUrl.mockReturnValue(true);
  h.appUrlPolicy.mockReturnValue({});
  store.get.mockReturnValue(PROJECT);
  h.createConnector.mockImplementation((cs: string) => ({ connector: cs }));
  h.buildMigrationAdapter.mockImplementation((m: unknown) => ({ adapter: m }));
  registerIpc();
  handlers = invokeHandlers();
});

describe("assertTrustedSender", () => {
  it("passes a trusted top-frame sender through to the listener", () => {
    store.list.mockReturnValue([{ id: "p1" }]);
    expect(call(IPC.projectsList)).toEqual([{ id: "p1" }]);
  });

  it("throws for a destroyed (null) sender frame", () => {
    const fn = handlers.get(IPC.projectsList);

    expect(() => fn?.({ senderFrame: null, sender: {} })).toThrow(/untrusted sender: <destroyed frame>/);
  });

  it("throws when the frame is not the top frame", () => {
    const fn = handlers.get(IPC.projectsList);
    const event = { senderFrame: { url: "app://renderer" }, sender: { mainFrame: { url: "other" } } };

    expect(() => fn?.(event)).toThrow(/untrusted sender/);
  });

  it("throws when the frame url is not an app renderer url", () => {
    h.isAppRendererUrl.mockReturnValue(false);
    const fn = handlers.get(IPC.projectsList);
    const frame = { url: "https://evil.example" };

    expect(() => fn?.({ senderFrame: frame, sender: { mainFrame: frame } })).toThrow(/untrusted sender: https:\/\/evil.example/);
  });
});

describe("projects channels", () => {
  it("projectsList returns the store list", () => {
    store.list.mockReturnValue(["a"]);
    expect(call(IPC.projectsList)).toEqual(["a"]);
  });

  it("projectsAdd adds and syncs the CLI projects file", () => {
    store.add.mockReturnValue({ id: "p1" });
    expect(call(IPC.projectsAdd, { name: "x" })).toEqual({ id: "p1" });
    expect(store.add).toHaveBeenCalledWith({ name: "x" });
    expect(h.syncCliProjectsFile).toHaveBeenCalledTimes(1);
  });

  it("projectsUpdate updates, syncs, and re-arms the git watcher (repoDir may have changed)", () => {
    store.update.mockReturnValue({ id: "p1", autoFetchIntervalMinutes: 0 });
    expect(call(IPC.projectsUpdate, "p1", { name: "y" })).toEqual({ id: "p1", autoFetchIntervalMinutes: 0 });
    expect(store.update).toHaveBeenCalledWith("p1", { name: "y" });
    expect(h.syncCliProjectsFile).toHaveBeenCalledTimes(1);
    expect(h.fetchRunNow).not.toHaveBeenCalled();
    expect(h.watcherRearm).toHaveBeenCalledTimes(1);
  });

  it("projectsUpdate fetches promptly when the update changes the fetch cadence", () => {
    h.fetchRunNow.mockResolvedValue(undefined);
    store.get.mockReturnValue({ ...PROJECT, autoFetchIntervalMinutes: 0 });
    store.update.mockReturnValue({ id: "p1", autoFetchIntervalMinutes: 5 });
    call(IPC.projectsUpdate, "p1", { name: "y" });
    expect(h.fetchRunNow).toHaveBeenCalledTimes(1);
  });

  it("projectsUpdate does not re-fetch when the fetch cadence is unchanged", () => {
    store.get.mockReturnValue({ ...PROJECT, autoFetchIntervalMinutes: 15 });
    store.update.mockReturnValue({ id: "p1", autoFetchIntervalMinutes: 15 });
    call(IPC.projectsUpdate, "p1", { name: "y" });
    expect(h.fetchRunNow).not.toHaveBeenCalled();
  });

  it("projectsRemove removes, syncs, and re-arms the git watcher (releases a removed active repo)", () => {
    call(IPC.projectsRemove, "p1");
    expect(store.remove).toHaveBeenCalledWith("p1");
    expect(h.syncCliProjectsFile).toHaveBeenCalledTimes(1);
    expect(h.watcherRearm).toHaveBeenCalledTimes(1);
  });

  it("projectsPurgePreview lists managed dbs for a found project", async () => {
    h.listManagedDbs.mockResolvedValue(["db1"]);
    await expect(call(IPC.projectsPurgePreview, "p1")).resolves.toEqual(["db1"]);
    expect(h.listManagedDbs).toHaveBeenCalledWith({ connector: PROJECT.baseConnectionString }, PROJECT.naming);
  });

  it("projectsPurgePreview throws when the project is missing", async () => {
    store.get.mockReturnValue(undefined);
    await expect(call(IPC.projectsPurgePreview, "nope")).rejects.toThrow(/project not found: nope/);
  });

  it("projectsTestConnection tests with the available pg majors", () => {
    h.availablePgMajors.mockReturnValue([16]);
    h.testConnection.mockReturnValue("ok");
    expect(call(IPC.projectsTestConnection, "postgres://x")).toBe("ok");
    expect(h.testConnection).toHaveBeenCalledWith("postgres://x", [16]);
  });

  it("projectsPreviewInjection dry-runs detection against the primary worktree", async () => {
    h.getMainWorktreeRoot.mockResolvedValue("/repo/main");
    h.detectInjectionTarget.mockReturnValue({ targetFile: ".envrc", format: "shell" });
    h.existsSync.mockReturnValue(true); // the detected file exists → willCreate false

    await expect(call(IPC.projectsPreviewInjection, "p1")).resolves.toEqual({
      targetFile: ".envrc",
      format: "shell",
      willCreate: false,
      worktreeName: "main",
    });

    expect(h.getMainWorktreeRoot).toHaveBeenCalledWith(PROJECT.repoDir);
    expect(h.detectInjectionTarget).toHaveBeenCalledWith("/repo/main");
  });

  it("projectsPreviewInjection reports willCreate when no env file exists", async () => {
    h.getMainWorktreeRoot.mockResolvedValue("/repo/main");
    h.detectInjectionTarget.mockReturnValue({ targetFile: ".env.local", format: "dotenv" });
    h.existsSync.mockReturnValue(false);
    await expect(call(IPC.projectsPreviewInjection, "p1")).resolves.toMatchObject({ willCreate: true, targetFile: ".env.local" });
  });

  it("projectsPreviewInjection throws when the project is missing", async () => {
    store.get.mockReturnValue(undefined);
    await expect(call(IPC.projectsPreviewInjection, "nope")).rejects.toThrow(/project not found: nope/);
  });

  it("projectsGetLastActive returns the persisted id", () => {
    store.getLastActiveProjectId.mockReturnValue("p1");
    expect(call(IPC.projectsGetLastActive)).toBe("p1");
  });

  it("projectsSetActive is a no-op when the id is unchanged", () => {
    store.getLastActiveProjectId.mockReturnValue("p1");
    call(IPC.projectsSetActive, "p1");
    expect(store.setLastActiveProjectId).not.toHaveBeenCalled();
    expect(h.setActiveProject).not.toHaveBeenCalled();
  });

  it("projectsSetActive persists and repoints when the id changes", () => {
    store.getLastActiveProjectId.mockReturnValue("p1");
    call(IPC.projectsSetActive, "p2");
    expect(store.setLastActiveProjectId).toHaveBeenCalledWith("p2");
    expect(h.setActiveProject).toHaveBeenCalledWith("p2");
  });
});

describe("backupsBehindMain", () => {
  it("throws when the project is missing", async () => {
    store.get.mockReturnValue(undefined);
    await expect(call(IPC.backupsBehindMain, "nope", "app_dev_bak_1")).rejects.toThrow(/project not found/);
  });

  it("throws when the name is not a backup database", async () => {
    h.isBackupDbName.mockReturnValue(false);
    await expect(call(IPC.backupsBehindMain, "p1", "app_dev_wt_x")).rejects.toThrow(/not a backup database: app_dev_wt_x/);
  });

  it("throws when the name is not a string", async () => {
    await expect(call(IPC.backupsBehindMain, "p1", 42)).rejects.toThrow(/not a backup database/);
  });

  it("computes behind-main for a valid backup name", async () => {
    h.isBackupDbName.mockReturnValue(true);
    h.getMainWorktreeRoot.mockResolvedValue("/repo");
    h.backupBehindMain.mockResolvedValue(["mig_2"]);
    await expect(call(IPC.backupsBehindMain, "p1", "app_dev_bak_1")).resolves.toEqual(["mig_2"]);

    expect(h.backupBehindMain).toHaveBeenCalledWith(
      { adapter: PROJECT.migration },
      { connector: PROJECT.baseConnectionString },
      "app_dev_bak_1",
      "/repo"
    );
  });
});

describe("migrationsDiff", () => {
  it("throws when the project is missing", () => {
    store.get.mockReturnValue(undefined);
    expect(() => call(IPC.migrationsDiff, "nope", "/repo/wt")).toThrow(/project not found/);
  });

  it("throws when the worktree path is not a string", () => {
    expect(() => call(IPC.migrationsDiff, "p1", 5)).toThrow(/worktreePath is required/);
  });

  it("delegates to worktreeMigrationDiff and wires the port callbacks", async () => {
    h.worktreeMigrationDiff.mockResolvedValue({ classified: [] });
    h.getMainWorktreeRoot.mockResolvedValue("/repo");
    h.listWorktrees.mockResolvedValue([]);
    await expect(call(IPC.migrationsDiff, "p1", "/repo/wt")).resolves.toEqual({ classified: [] });
    const [ports, path] = h.worktreeMigrationDiff.mock.calls[0];

    expect(path).toBe("/repo/wt");
    expect(ports.naming).toBe(PROJECT.naming);
    // The port callbacks forward to the project's repoDir.
    await ports.getMainWorktreeRoot();
    await ports.listWorktrees();
    expect(h.getMainWorktreeRoot).toHaveBeenCalledWith("/repo");
    expect(h.listWorktrees).toHaveBeenCalledWith("/repo");
  });
});

describe("topology channels", () => {
  it("topologyGet gets and watches the project", () => {
    h.getAndWatch.mockReturnValue("graph");
    expect(call(IPC.topologyGet, "p1")).toBe("graph");
    expect(h.getAndWatch).toHaveBeenCalledWith("p1");
  });

  it("topologyRefresh forces a re-poll", () => {
    call(IPC.topologyRefresh);
    expect(h.refreshNow).toHaveBeenCalledTimes(1);
  });
});

describe("actionRun / actionCancel", () => {
  it("streams events to a live sender and delegates to runProjectAction", async () => {
    h.runProjectAction.mockImplementation(({ onEvent }: { onEvent: (e: unknown) => void }) => {
      onEvent({ type: "stdout", data: "hi" });

      return Promise.resolve({ code: 0 });
    });

    const event = trustedEvent();
    const payload = { projectId: "p1", runId: "r1", request: { kind: "refresh" } };

    await expect(handlers.get(IPC.actionRun)?.(event, payload)).resolves.toEqual({ code: 0 });
    expect(event.sender.send).toHaveBeenCalledWith(IPC.actionEventChannel("r1"), { type: "stdout", data: "hi" });
  });

  it("skips sending events when the sender is destroyed", async () => {
    h.runProjectAction.mockImplementation(({ onEvent }: { onEvent: (e: unknown) => void }) => {
      onEvent({ type: "stdout", data: "hi" });

      return Promise.resolve({ code: 0 });
    });

    const send = vi.fn();
    const frame = { url: "app://renderer" };
    const event = { senderFrame: frame, sender: { mainFrame: frame, isDestroyed: () => true, send } };

    await handlers.get(IPC.actionRun)?.(event, { projectId: "p1", runId: "r1", request: { kind: "refresh" } });
    expect(send).not.toHaveBeenCalled();
  });

  it("actionCancel cancels the run", () => {
    onHandlers().get(IPC.actionCancel)?.(trustedEvent(), "r1");
    expect(h.cancel).toHaveBeenCalledWith("r1");
  });
});

describe("setupPickRepoDir", () => {
  it("inspects the picked directory (window sheet)", async () => {
    h.fromWebContents.mockReturnValue({ id: 1 });
    h.showOpenDialog.mockResolvedValue({ canceled: false, filePaths: ["/picked"] });
    h.inspectRepoDir.mockReturnValue({ repoDir: "/picked" });
    await expect(call(IPC.setupPickRepoDir)).resolves.toEqual({ repoDir: "/picked" });
    expect(h.showOpenDialog).toHaveBeenCalledWith({ id: 1 }, { properties: ["openDirectory"] });
    expect(h.inspectRepoDir).toHaveBeenCalledWith("/picked");
  });

  it("returns null when the picker is canceled (no owning window)", async () => {
    h.fromWebContents.mockReturnValue(null);
    h.showOpenDialog.mockResolvedValue({ canceled: true, filePaths: [] });
    await expect(call(IPC.setupPickRepoDir)).resolves.toBeNull();
    expect(h.showOpenDialog).toHaveBeenCalledWith({ properties: ["openDirectory"] });
    expect(h.inspectRepoDir).not.toHaveBeenCalled();
  });
});

describe("dialogPickDirectory", () => {
  it("returns the picked path and forwards defaultPath (window sheet)", async () => {
    h.fromWebContents.mockReturnValue({ id: 1 });
    h.showOpenDialog.mockResolvedValue({ canceled: false, filePaths: ["/picked"] });
    await expect(call(IPC.dialogPickDirectory, { defaultPath: "/repo" })).resolves.toBe("/picked");
    expect(h.showOpenDialog).toHaveBeenCalledWith({ id: 1 }, { properties: ["openDirectory"], defaultPath: "/repo" });
  });

  it("converts the pick to a path relative to relativeTo", async () => {
    h.fromWebContents.mockReturnValue(null);
    h.showOpenDialog.mockResolvedValue({ canceled: false, filePaths: ["/repo/prisma/migrations"] });
    await expect(call(IPC.dialogPickDirectory, { relativeTo: "/repo" })).resolves.toBe("prisma/migrations");
    expect(h.showOpenDialog).toHaveBeenCalledWith({ properties: ["openDirectory"] });
  });

  it("returns null when the picker is canceled", async () => {
    h.fromWebContents.mockReturnValue(null);
    h.showOpenDialog.mockResolvedValue({ canceled: true, filePaths: [] });
    await expect(call(IPC.dialogPickDirectory)).resolves.toBeNull();
  });
});

describe("clipboardWriteText", () => {
  it("returns false for a non-string payload", async () => {
    expect(await call(IPC.clipboardWriteText, 123)).toBe(false);
    expect(h.clipboardWrite).not.toHaveBeenCalled();
  });

  it("writes and confirms a string payload", async () => {
    h.clipboardRead.mockResolvedValue("copy me");
    expect(await call(IPC.clipboardWriteText, "copy me")).toBe(true);
    expect(h.clipboardWrite).toHaveBeenCalledWith("copy me");
  });
});

describe("revealPath", () => {
  it("no-ops for a non-string path", async () => {
    await call(IPC.revealPath, 5);
    expect(h.openPath).not.toHaveBeenCalled();
  });

  it("no-ops for a path that does not exist", async () => {
    h.existsSync.mockReturnValue(false);
    await call(IPC.revealPath, "/gone");
    expect(h.openPath).not.toHaveBeenCalled();
  });

  it("no-ops for a path that is not a directory", async () => {
    h.existsSync.mockReturnValue(true);
    h.statSync.mockReturnValue({ isDirectory: () => false });
    await call(IPC.revealPath, "/file");
    expect(h.openPath).not.toHaveBeenCalled();
  });

  it("opens an existing directory that is a managed worktree", async () => {
    h.existsSync.mockReturnValue(true);
    h.statSync.mockReturnValue({ isDirectory: () => true });
    store.list.mockReturnValue([{ id: "p1", repoDir: "/repo" }]);
    h.listWorktrees.mockResolvedValue([{ path: "/repo/wt" }]);
    await call(IPC.revealPath, "/repo/wt");
    expect(h.openPath).toHaveBeenCalledWith("/repo/wt");
  });

  it("no-ops for a directory that is not a managed worktree", async () => {
    h.existsSync.mockReturnValue(true);
    h.statSync.mockReturnValue({ isDirectory: () => true });
    store.list.mockReturnValue([{ id: "p1", repoDir: "/repo" }]);
    h.listWorktrees.mockResolvedValue([{ path: "/repo/wt" }]);
    await call(IPC.revealPath, "/etc");
    expect(h.openPath).not.toHaveBeenCalled();
  });
});

describe("git channels (requireRepoDir)", () => {
  it("gitPrune prunes the resolved repo dir", () => {
    h.pruneWorktrees.mockReturnValue(["/removed"]);
    expect(call(IPC.gitPrune, "p1")).toEqual(["/removed"]);
    expect(h.pruneWorktrees).toHaveBeenCalledWith("/repo");
  });

  it("gitPrune throws when the project is missing", () => {
    store.get.mockReturnValue(undefined);
    expect(() => call(IPC.gitPrune, "nope")).toThrow(/project not found: nope/);
  });

  it("gitStaleWorktrees lists stale worktrees for the repo dir", () => {
    h.listStaleWorktrees.mockReturnValue(["stale"]);
    expect(call(IPC.gitStaleWorktrees, "p1")).toEqual(["stale"]);
    expect(h.listStaleWorktrees).toHaveBeenCalledWith("/repo");
  });
});

describe("dbSetProtected", () => {
  it("throws when the project is missing", async () => {
    store.get.mockReturnValue(undefined);
    await expect(call(IPC.dbSetProtected, "nope", "app_dev_wt_x", true)).rejects.toThrow(/project not found/);
  });

  it("throws for a non-worktree-clone database name", async () => {
    await expect(call(IPC.dbSetProtected, "p1", "app_dev", true)).rejects.toThrow(/not a worktree-clone database/);
  });

  it("throws for a non-string database name", async () => {
    await expect(call(IPC.dbSetProtected, "p1", 7, true)).rejects.toThrow(/not a worktree-clone database/);
  });

  it("sets protection and forces a re-poll for a valid name", async () => {
    h.setWorktreeDbProtected.mockResolvedValue(undefined);
    await call(IPC.dbSetProtected, "p1", "app_dev_wt_foo", true);

    expect(h.setWorktreeDbProtected).toHaveBeenCalledWith(
      { connector: PROJECT.baseConnectionString },
      PROJECT.naming,
      "app_dev_wt_foo",
      true
    );

    expect(h.refreshNow).toHaveBeenCalledTimes(1);
  });
});

describe("app settings channels", () => {
  it("settingsGetRefreshInterval reads the store", () => {
    store.getRefreshIntervalMs.mockReturnValue(15_000);
    expect(call(IPC.settingsGetRefreshInterval)).toBe(15_000);
  });

  it("settingsSetRefreshInterval persists, re-arms the poll, and returns the applied value", () => {
    store.getRefreshIntervalMs.mockReturnValue(30_000);
    expect(call(IPC.settingsSetRefreshInterval, 30_000)).toBe(30_000);
    expect(store.setRefreshIntervalMs).toHaveBeenCalledWith(30_000);
    expect(h.refreshNow).toHaveBeenCalledTimes(1);
  });
});

describe("login-item channels", () => {
  it("loginItemGet reads the OS state", () => {
    h.getLoginItemState.mockReturnValue({ status: "on" });
    expect(call(IPC.loginItemGet)).toEqual({ status: "on" });
  });

  it("loginItemSet coerces the flag and returns the fresh state", () => {
    h.setOpenAtLogin.mockReturnValue({ status: "off" });
    expect(call(IPC.loginItemSet, true)).toEqual({ status: "off" });
    expect(h.setOpenAtLogin).toHaveBeenCalledWith(true);
    call(IPC.loginItemSet, "truthy");
    expect(h.setOpenAtLogin).toHaveBeenLastCalledWith(false);
  });
});

describe("cli channels", () => {
  it("cliStatus returns the install status", () => {
    h.getCliInstallStatus.mockReturnValue({ installed: true });
    expect(call(IPC.cliStatus)).toEqual({ installed: true });
  });

  it("cliInstall installs the shim", () => {
    h.installCliShim.mockReturnValue({ installed: true });
    expect(call(IPC.cliInstall)).toEqual({ installed: true });
  });

  it("cliUninstall removes the shim", () => {
    h.uninstallCliShim.mockReturnValue({ installed: false });
    expect(call(IPC.cliUninstall)).toEqual({ installed: false });
  });
});

describe("integrations channels", () => {
  it("integrationsStatus reads status for the repo dir", () => {
    h.getIntegrationsStatus.mockReturnValue({ tools: [] });
    expect(call(IPC.integrationsStatus, "p1")).toEqual({ tools: [] });
    expect(h.getIntegrationsStatus).toHaveBeenCalledWith("/repo");
  });

  it("integrationsPreview validates the tool and previews", () => {
    h.assertIntegrationTool.mockReturnValue("claude");
    h.previewIntegration.mockReturnValue({ changed: true });
    expect(call(IPC.integrationsPreview, "p1", "claude")).toEqual({ changed: true });
    expect(h.previewIntegration).toHaveBeenCalledWith("/repo", "claude");
  });

  it("integrationsApply validates the tool and applies", () => {
    h.assertIntegrationTool.mockReturnValue("cursor");
    h.applyIntegration.mockReturnValue({ tools: [] });
    expect(call(IPC.integrationsApply, "p1", "cursor")).toEqual({ tools: [] });
    expect(h.applyIntegration).toHaveBeenCalledWith("/repo", "cursor");
  });
});

describe("data diff channels", () => {
  const WORKTREES = [
    { branch: "main", head: "aaa", isMain: true, path: "/repo" },
    { branch: "feature", head: "bbb", isMain: false, path: "/repo/wt" },
  ];

  /** Lists the worktree's database, and answers just enough of the engine's SQL for an empty two-database diff. */
  const emptyDiffConnector = {
    withClient: (_db: string, fn: (client: { query: (text: string) => Promise<{ rows: object[] }> }) => unknown) =>
      fn({
        query: (text: string) =>
          text.startsWith("SELECT d.datname AS name")
            ? Promise.resolve({ rows: [{ comment: '{"clonedFrom":"app_snap"}', name: "app_dev_wt_feature" }] })
            : text.startsWith("SET ") || text.includes("nspname AS schema")
              ? Promise.resolve({ rows: [] })
              : Promise.reject(new Error(`unexpected SQL: ${text}`)),
      }),
  };

  beforeEach(() => {
    invalidateDataDiffCache();
    h.listWorktrees.mockResolvedValue(WORKTREES);
    h.createConnector.mockReturnValue(emptyDiffConnector);
  });

  it("rejects malformed dataDiff and dataDiffRows payloads", async () => {
    await expect(call(IPC.dataDiff, { runId: "r1" })).rejects.toThrow(/worktreePath and runId are required/);
    await expect(call(IPC.dataDiff, { worktreePath: "/repo/wt" })).rejects.toThrow(/worktreePath and runId are required/);
    // The rows handler validates synchronously, before any async work.
    expect(() => call(IPC.dataDiffRows, { ref: { schema: "public", table: "users" } })).toThrow(/are required/);
    expect(() => call(IPC.dataDiffRows, { worktreePath: "/repo/wt", ref: { table: "users" } })).toThrow(/are required/);
    expect(() => call(IPC.dataDiffRows, { worktreePath: "/repo/wt", ref: { schema: "public" } })).toThrow(/are required/);
  });

  it("throws for an unknown project", async () => {
    store.get.mockReturnValue(undefined);
    await expect(call(IPC.dataDiff, { projectId: "nope", runId: "r1", worktreePath: "/repo/wt" })).rejects.toThrow(/project not found/);
  });

  it("computes via the project's connector and streams progress on the run channel", async () => {
    const event = trustedEvent();
    const fn = handlers.get(IPC.dataDiff);
    const result = (await fn?.(event, { projectId: "p1", runId: "r9", worktreePath: "/repo/wt" })) as { summary: { tables: unknown[] } };

    expect(result.summary.tables).toEqual([]);
    expect(event.sender.send).toHaveBeenCalledWith(IPC.dataDiffEventChannel("r9"), expect.objectContaining({ phase: "enumerate" }));
  });

  it("skips progress sends once the sender is destroyed", async () => {
    const event = trustedEvent();

    event.sender.isDestroyed = () => true;
    const fn = handlers.get(IPC.dataDiff);

    await fn?.(event, { projectId: "p1", refresh: true, runId: "r10", worktreePath: "/repo/wt" });

    expect(event.sender.send).not.toHaveBeenCalled();
  });

  it("dataDiffRows answers against the cached diff (empty diff has no row detail)", async () => {
    await call(IPC.dataDiff, { projectId: "p1", runId: "r1", worktreePath: "/repo/wt" });

    await expect(
      call(IPC.dataDiffRows, {
        projectId: "p1",
        worktreePath: "/repo/wt",
        ref: { schema: "public", table: "users" },
        bucket: "added",
        offset: 0,
        limit: 50,
      })
    ).rejects.toThrow(/no row diff available/);
  });

  it("dataDiffCancel ignores unknown run ids", () => {
    const cancel = onHandlers().get(IPC.dataDiffCancel);

    expect(() => cancel?.(trustedEvent(), "unknown-run")).not.toThrow();
  });

  it("resolves null (not a rejection) when the run is cancelled", async () => {
    const done = call(IPC.dataDiff, { projectId: "p1", runId: "r11", worktreePath: "/repo/wt" });

    onHandlers().get(IPC.dataDiffCancel)?.(trustedEvent(), "r11");
    await expect(done).resolves.toBeNull();
  });
});
