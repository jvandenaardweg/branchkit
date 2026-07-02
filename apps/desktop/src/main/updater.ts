import { app, BrowserWindow, ipcMain } from "electron";
import electronUpdater from "electron-updater";
import { IPC, type UpdateStatus } from "../shared/api";

const { autoUpdater } = electronUpdater;

function broadcast(status: UpdateStatus): void {
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) {
      win.webContents.send(IPC.updateStatus, status);
    }
  }
}

/**
 * Wire electron-updater against the GitHub Releases feed: a check on launch, a manual
 * `update:check` channel, and streamed status to the renderer. The listeners and the
 * channel are wired in dev too (unpackaged) — only the actual checks are skipped.
 */
export function initUpdater(): void {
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

  ipcMain.handle(IPC.updateCheck, async () => {
    if (!app.isPackaged) {
      return;
    }
    try {
      await autoUpdater.checkForUpdates();
    } catch {
      // surfaced via the "error" event
    }
  });

  if (app.isPackaged) {
    autoUpdater.checkForUpdatesAndNotify().catch(() => {
      // best-effort on launch
    });
  }
}
