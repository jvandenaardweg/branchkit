import { EventEmitter } from "node:events";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { IPC } from "../shared/api";

const appState = { isPackaged: false };

const send = vi.fn();
const fakeWin = {
  isDestroyed: () => false,
  webContents: { send },
};
const destroyedWin = {
  isDestroyed: () => true,
  webContents: { send },
};
const windows: unknown[] = [fakeWin];

vi.mock("electron", () => ({
  app: {
    get isPackaged() {
      return appState.isPackaged;
    },
  },
  BrowserWindow: {
    getAllWindows: () => windows,
  },
}));

const handledChannels = new Map<string, (...args: unknown[]) => unknown>();
vi.mock("./ipc", () => ({
  handle: vi.fn((channel: string, listener: (...args: unknown[]) => unknown) => {
    handledChannels.set(channel, listener);
  }),
}));

// The auto-update setting is read from the config store; a mutable fake mirrors get/set.
const storeState = { autoUpdateEnabled: true };
vi.mock("./store", () => ({
  getConfigStore: () => ({
    getAutoUpdateEnabled: () => storeState.autoUpdateEnabled,
    setAutoUpdateEnabled: (value: boolean) => {
      storeState.autoUpdateEnabled = value;
    },
  }),
}));

// The install busy-guard consults action-service.
const busyState = { busy: false };
vi.mock("./action-service", () => ({
  isBusy: () => busyState.busy,
}));

class FakeAutoUpdater extends EventEmitter {
  autoDownload = true;
  autoInstallOnAppQuit = false;
  checkForUpdates = vi.fn(async () => {});
  downloadUpdate = vi.fn(async () => {});
  quitAndInstall = vi.fn(() => {});
}

let autoUpdater: FakeAutoUpdater;
const importSpy = vi.fn();

vi.mock("electron-updater", () => ({
  get default() {
    importSpy();
    return { autoUpdater };
  },
}));

let initUpdater: () => void;
let onUpdaterStatus: typeof import("./updater").onUpdaterStatus;

function invoke(channel: string, ...args: unknown[]): Promise<unknown> {
  const listener = handledChannels.get(channel);
  if (!listener) {
    throw new Error(`${channel} not registered`);
  }
  return Promise.resolve(listener({} as never, ...(args as never[])));
}

const invokeCheck = () => invoke(IPC.updateCheck, undefined);

beforeEach(async () => {
  vi.clearAllMocks();
  vi.resetModules();
  handledChannels.clear();
  appState.isPackaged = false;
  storeState.autoUpdateEnabled = true;
  busyState.busy = false;
  autoUpdater = new FakeAutoUpdater();
  windows.length = 0;
  windows.push(fakeWin);
  // Fresh module each test so the module-level `updaterPromise`/`lastStatus` memoization is reset.
  ({ initUpdater, onUpdaterStatus } = await import("./updater"));
});

afterEach(() => {
  vi.useRealTimers();
});

describe("initUpdater", () => {
  it("registers the update:check channel even in dev, but the handler returns early", async () => {
    initUpdater();

    expect(handledChannels.has(IPC.updateCheck)).toBe(true);

    await invokeCheck();

    // Dev build: updater module never loaded, no check performed.
    expect(importSpy).not.toHaveBeenCalled();
    expect(autoUpdater.checkForUpdates).not.toHaveBeenCalled();
  });

  it("does not schedule a launch check in dev", () => {
    vi.useFakeTimers();
    const setTimeoutSpy = vi.spyOn(globalThis, "setTimeout");

    initUpdater();

    expect(setTimeoutSpy).not.toHaveBeenCalled();
  });

  it("packaged: invoking the check handler loads the updater and calls checkForUpdates", async () => {
    appState.isPackaged = true;
    initUpdater();

    await invokeCheck();

    expect(importSpy).toHaveBeenCalled();
    // autoDownload follows the setting (on by default); install-on-quit is always on.
    expect(autoUpdater.autoDownload).toBe(true);
    expect(autoUpdater.autoInstallOnAppQuit).toBe(true);
    expect(autoUpdater.checkForUpdates).toHaveBeenCalledTimes(1);
  });

  it("packaged: autoDownload follows the stored setting", async () => {
    appState.isPackaged = true;
    storeState.autoUpdateEnabled = false;
    initUpdater();

    await invokeCheck();

    expect(autoUpdater.autoDownload).toBe(false);
  });

  it("packaged: swallows a checkForUpdates rejection (surfaced via error event)", async () => {
    appState.isPackaged = true;
    autoUpdater.checkForUpdates = vi.fn(async () => {
      throw new Error("boom");
    });
    initUpdater();

    await expect(invokeCheck()).resolves.toBeUndefined();
    expect(autoUpdater.checkForUpdates).toHaveBeenCalledTimes(1);
  });

  it("memoizes the updater: two checks wire listeners only once", async () => {
    appState.isPackaged = true;
    initUpdater();

    await invokeCheck();
    await invokeCheck();

    // Each event type registered exactly once despite two checks.
    expect(autoUpdater.listenerCount("checking-for-update")).toBe(1);
    expect(autoUpdater.listenerCount("update-available")).toBe(1);
    expect(autoUpdater.checkForUpdates).toHaveBeenCalledTimes(2);
  });

  it("broadcasts the right UpdateStatus for every autoUpdater event", async () => {
    appState.isPackaged = true;
    initUpdater();
    await invokeCheck();

    autoUpdater.emit("checking-for-update");
    expect(send).toHaveBeenLastCalledWith(IPC.updateStatus, { state: "checking" });

    autoUpdater.emit("update-available", { version: "1.2.3", releaseNotes: "## Fixes\n- thing" });
    expect(send).toHaveBeenLastCalledWith(IPC.updateStatus, {
      state: "available",
      version: "1.2.3",
      releaseNotes: "## Fixes\n- thing",
    });

    autoUpdater.emit("update-not-available");
    expect(send).toHaveBeenLastCalledWith(IPC.updateStatus, { state: "not-available" });

    autoUpdater.emit("download-progress", { percent: 42.6 });
    expect(send).toHaveBeenLastCalledWith(IPC.updateStatus, { state: "downloading", percent: 43 });

    autoUpdater.emit("update-downloaded", { version: "1.2.3", releaseNotes: null });
    expect(send).toHaveBeenLastCalledWith(IPC.updateStatus, { state: "downloaded", version: "1.2.3", releaseNotes: null });
  });

  it("surfaces an error raised during a user-initiated check", async () => {
    appState.isPackaged = true;
    // The real autoUpdater emits `error` while checkForUpdates() is still in flight.
    autoUpdater.checkForUpdates = vi.fn(async () => {
      autoUpdater.emit("error", new Error("nope"));
    });
    initUpdater();

    await invokeCheck();

    expect(send).toHaveBeenLastCalledWith(IPC.updateStatus, { state: "error", message: "nope" });
  });

  it("stays silent on a background (launch) check error — no persistent banner", async () => {
    vi.useFakeTimers();
    appState.isPackaged = true;
    autoUpdater.checkForUpdates = vi.fn(async () => {
      autoUpdater.emit("error", new Error("bg boom"));
    });
    initUpdater();

    await vi.advanceTimersByTimeAsync(10_000);

    // The background check ran, but its error was not broadcast to the window/tray.
    expect(autoUpdater.checkForUpdates).toHaveBeenCalledTimes(1);
    expect(send).not.toHaveBeenCalledWith(IPC.updateStatus, { state: "error", message: "bg boom" });
  });

  it("normalizes array-shaped releaseNotes into a single string", async () => {
    appState.isPackaged = true;
    initUpdater();
    await invokeCheck();

    autoUpdater.emit("update-available", {
      version: "2.0.0",
      releaseNotes: [
        { version: "1.9.0", note: "first" },
        { version: "2.0.0", note: "second" },
      ],
    });
    expect(send).toHaveBeenLastCalledWith(IPC.updateStatus, { state: "available", version: "2.0.0", releaseNotes: "first\n\nsecond" });
  });

  it("skips destroyed windows when broadcasting", async () => {
    windows.length = 0;
    windows.push(destroyedWin, fakeWin);
    appState.isPackaged = true;
    initUpdater();
    await invokeCheck();

    autoUpdater.emit("checking-for-update");

    // Only the live window received the status.
    expect(send).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledWith(IPC.updateStatus, { state: "checking" });
  });

  it("update:getState replays the last broadcast status (null before any check)", async () => {
    appState.isPackaged = true;
    initUpdater();

    expect(await invoke(IPC.updateGetState)).toBeNull();

    await invokeCheck();
    autoUpdater.emit("update-available", { version: "3.1.0", releaseNotes: "notes" });

    expect(await invoke(IPC.updateGetState)).toEqual({ state: "available", version: "3.1.0", releaseNotes: "notes" });
  });

  it("broadcasts to in-process subscribers, replays the last status to late ones, and unsubscribes", async () => {
    appState.isPackaged = true;
    initUpdater();
    await invokeCheck();

    const early = vi.fn();
    const unsubscribe = onUpdaterStatus(early);
    autoUpdater.emit("checking-for-update");
    expect(early).toHaveBeenCalledWith({ state: "checking" });

    // The tray subscribes after startup checks may have run — it gets the last status replayed.
    const late = vi.fn();
    onUpdaterStatus(late);
    expect(late).toHaveBeenCalledWith({ state: "checking" });

    unsubscribe();
    autoUpdater.emit("update-not-available");
    expect(early).toHaveBeenCalledTimes(1);
  });

  it("update:install returns ok:false in dev (nothing to install)", async () => {
    initUpdater();

    expect(await invoke(IPC.updateInstall)).toEqual({ ok: false });
    expect(importSpy).not.toHaveBeenCalled();
    expect(autoUpdater.quitAndInstall).not.toHaveBeenCalled();
  });

  it("update:install refuses while a DB action is running", async () => {
    appState.isPackaged = true;
    busyState.busy = true;
    initUpdater();

    expect(await invoke(IPC.updateInstall)).toEqual({ ok: false, reason: "busy" });
    expect(autoUpdater.quitAndInstall).not.toHaveBeenCalled();
  });

  it("update:install quits + installs when idle", async () => {
    appState.isPackaged = true;
    initUpdater();

    expect(await invoke(IPC.updateInstall)).toEqual({ ok: true });
    expect(autoUpdater.quitAndInstall).toHaveBeenCalledTimes(1);
  });

  it("update:download triggers downloadUpdate", async () => {
    appState.isPackaged = true;
    initUpdater();

    await invoke(IPC.updateDownload);
    expect(autoUpdater.downloadUpdate).toHaveBeenCalledTimes(1);
  });

  it("update:download is a no-op in dev", async () => {
    initUpdater();

    await invoke(IPC.updateDownload);
    expect(importSpy).not.toHaveBeenCalled();
    expect(autoUpdater.downloadUpdate).not.toHaveBeenCalled();
  });

  it("update:setAutoUpdate persists the flag, applies it live, and downloads a known update", async () => {
    appState.isPackaged = true;
    storeState.autoUpdateEnabled = false;
    initUpdater();
    await invokeCheck();
    autoUpdater.emit("update-available", { version: "4.0.0", releaseNotes: null });

    const applied = await invoke(IPC.updateSetAuto, true);

    expect(applied).toBe(true);
    expect(storeState.autoUpdateEnabled).toBe(true);
    expect(autoUpdater.autoDownload).toBe(true);
    // Flipped on with an update already available → fetch it now.
    expect(autoUpdater.downloadUpdate).toHaveBeenCalledTimes(1);
  });

  it("update:setAutoUpdate persists the flag in dev without loading the updater", async () => {
    storeState.autoUpdateEnabled = false;
    initUpdater();

    expect(await invoke(IPC.updateSetAuto, true)).toBe(true);
    expect(storeState.autoUpdateEnabled).toBe(true);
    expect(importSpy).not.toHaveBeenCalled();
  });

  it("update:setAutoUpdate(true) without a known available update does not download", async () => {
    appState.isPackaged = true;
    initUpdater();

    await invoke(IPC.updateSetAuto, true);
    expect(autoUpdater.downloadUpdate).not.toHaveBeenCalled();
  });

  it("update:setAutoUpdate swallows a failing eager download (surfaced via the error event)", async () => {
    appState.isPackaged = true;
    storeState.autoUpdateEnabled = false;
    autoUpdater.downloadUpdate = vi.fn(async () => {
      throw new Error("dl boom");
    });
    initUpdater();
    await invokeCheck();
    autoUpdater.emit("update-available", { version: "4.0.0", releaseNotes: null });

    await expect(invoke(IPC.updateSetAuto, true)).resolves.toBe(true);

    // The eager download is fire-and-forget; let its rejection settle — nothing may throw.
    await new Promise((resolveSleep) => setTimeout(resolveSleep, 0));
    expect(autoUpdater.downloadUpdate).toHaveBeenCalledTimes(1);
  });

  it("normalizes an array of note-less releaseNotes entries to null", async () => {
    appState.isPackaged = true;
    initUpdater();
    await invokeCheck();

    autoUpdater.emit("update-available", { version: "2.0.0", releaseNotes: [null, { version: "2.0.0" }, { note: "" }] });
    expect(send).toHaveBeenLastCalledWith(IPC.updateStatus, { state: "available", version: "2.0.0", releaseNotes: null });
  });

  it("update:getAutoUpdate reads the stored flag", async () => {
    storeState.autoUpdateEnabled = false;
    initUpdater();

    expect(await invoke(IPC.updateGetAuto)).toBe(false);
  });

  it("packaged: schedules a delayed launch check that calls checkForUpdates", async () => {
    vi.useFakeTimers();
    appState.isPackaged = true;
    initUpdater();

    expect(autoUpdater.checkForUpdates).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(10_000);

    expect(importSpy).toHaveBeenCalled();
    expect(autoUpdater.checkForUpdates).toHaveBeenCalledTimes(1);
  });

  it("packaged: launch check swallows a rejection", async () => {
    vi.useFakeTimers();
    appState.isPackaged = true;
    autoUpdater.checkForUpdates = vi.fn(async () => {
      throw new Error("launch boom");
    });
    initUpdater();

    await vi.advanceTimersByTimeAsync(10_000);

    expect(autoUpdater.checkForUpdates).toHaveBeenCalledTimes(1);
  });
});
