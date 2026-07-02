import { app, BrowserWindow } from "electron";
import type { AppUpdater } from "electron-updater";
import { IPC, type UpdateStatus } from "../shared/api";
import { handle } from "./ipc";

/** Launch check waits until well past first paint so the module load + network request never compete with startup. */
const LAUNCH_CHECK_DELAY_MS = 10_000;

function broadcast(status: UpdateStatus): void {
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) {
      win.webContents.send(IPC.updateStatus, status);
    }
  }
}

let updaterPromise: Promise<AppUpdater> | null = null;

/**
 * Load electron-updater on first use — it is a heavy module that must stay off the
 * startup path (and in dev it never loads at all: checks are packaged-only).
 * Wires `autoDownload = false` + the status listeners exactly once.
 */
function getUpdater(): Promise<AppUpdater> {
  if (!updaterPromise) {
    updaterPromise = import("electron-updater").then(({ default: electronUpdater }) => {
      const { autoUpdater } = electronUpdater;
      // Do not auto-download: an update is surfaced to the renderer as "available", but
      // nothing is fetched until download is explicitly triggered. Safer default while
      // the release feed and code signing are not yet finalized.
      autoUpdater.autoDownload = false;
      autoUpdater.on("checking-for-update", () => broadcast({ state: "checking" }));
      autoUpdater.on("update-available", (info) => broadcast({ state: "available", version: info.version }));
      autoUpdater.on("update-not-available", () => broadcast({ state: "not-available" }));
      autoUpdater.on("download-progress", (progress) => broadcast({ state: "downloading", percent: Math.round(progress.percent) }));
      autoUpdater.on("update-downloaded", (info) => broadcast({ state: "downloaded", version: info.version }));
      autoUpdater.on("error", (error) => broadcast({ state: "error", message: error.message }));
      return autoUpdater;
    });
  }
  return updaterPromise;
}

/**
 * Wire electron-updater against the GitHub Releases feed: a delayed check after
 * launch, a manual `update:check` channel, and streamed status to the renderer.
 * The channel is registered in dev too (unpackaged) — only the actual checks are
 * skipped, so electron-updater itself is never loaded in dev.
 */
export function initUpdater(): void {
  handle(IPC.updateCheck, async () => {
    if (!app.isPackaged) {
      return;
    }
    try {
      await (await getUpdater()).checkForUpdates();
    } catch {
      // surfaced via the "error" event
    }
  });

  if (app.isPackaged) {
    setTimeout(() => {
      getUpdater()
        .then((autoUpdater) => autoUpdater.checkForUpdatesAndNotify())
        .catch(() => {
          // best-effort on launch
        });
    }, LAUNCH_CHECK_DELAY_MS);
  }
}
