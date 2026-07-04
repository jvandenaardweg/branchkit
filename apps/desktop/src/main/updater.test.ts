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

class FakeAutoUpdater extends EventEmitter {
  autoDownload = true;
  checkForUpdates = vi.fn(async () => {});
  checkForUpdatesAndNotify = vi.fn(async () => {});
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

function invokeCheck(): Promise<unknown> {
  const listener = handledChannels.get(IPC.updateCheck);
  if (!listener) {
    throw new Error("update:check not registered");
  }
  return Promise.resolve(listener({} as never, undefined as never));
}

beforeEach(async () => {
  vi.clearAllMocks();
  vi.resetModules();
  handledChannels.clear();
  appState.isPackaged = false;
  autoUpdater = new FakeAutoUpdater();
  windows.length = 0;
  windows.push(fakeWin);
  // Fresh module each test so the module-level `updaterPromise` memoization is reset.
  ({ initUpdater } = await import("./updater"));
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
    expect(autoUpdater.autoDownload).toBe(false);
    expect(autoUpdater.checkForUpdates).toHaveBeenCalledTimes(1);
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

    autoUpdater.emit("update-available", { version: "1.2.3" });
    expect(send).toHaveBeenLastCalledWith(IPC.updateStatus, { state: "available", version: "1.2.3" });

    autoUpdater.emit("update-not-available");
    expect(send).toHaveBeenLastCalledWith(IPC.updateStatus, { state: "not-available" });

    autoUpdater.emit("download-progress", { percent: 42.6 });
    expect(send).toHaveBeenLastCalledWith(IPC.updateStatus, { state: "downloading", percent: 43 });

    autoUpdater.emit("update-downloaded", { version: "1.2.3" });
    expect(send).toHaveBeenLastCalledWith(IPC.updateStatus, { state: "downloaded", version: "1.2.3" });

    autoUpdater.emit("error", new Error("nope"));
    expect(send).toHaveBeenLastCalledWith(IPC.updateStatus, { state: "error", message: "nope" });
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

  it("packaged: schedules a delayed launch check that calls checkForUpdatesAndNotify", async () => {
    vi.useFakeTimers();
    appState.isPackaged = true;
    initUpdater();

    expect(autoUpdater.checkForUpdatesAndNotify).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(10_000);

    expect(importSpy).toHaveBeenCalled();
    expect(autoUpdater.checkForUpdatesAndNotify).toHaveBeenCalledTimes(1);
  });

  it("packaged: launch check swallows a rejection", async () => {
    vi.useFakeTimers();
    appState.isPackaged = true;
    autoUpdater.checkForUpdatesAndNotify = vi.fn(async () => {
      throw new Error("launch boom");
    });
    initUpdater();

    await vi.advanceTimersByTimeAsync(10_000);

    expect(autoUpdater.checkForUpdatesAndNotify).toHaveBeenCalledTimes(1);
  });
});
