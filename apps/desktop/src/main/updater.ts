import { app, BrowserWindow } from "electron";
import type { AppUpdater } from "electron-updater";

import { IPC, type UpdateStatus } from "../shared/api";
import * as actionService from "./action-service";
import { handle } from "./ipc";
import { getConfigStore } from "./store";

/** Launch check waits until well past first paint so the module load + network request never compete with startup. */
const LAUNCH_CHECK_DELAY_MS = 10_000;
/** The app lives in the tray for days — re-check periodically, not just at launch. */
const PERIODIC_CHECK_MS = 4 * 60 * 60 * 1000;

/** The last status we broadcast, replayed to windows/tray that subscribed after a check. */
let lastStatus: UpdateStatus | null = null;
/**
 * True only while a user-initiated check/download is in flight. Background (launch +
 * periodic) checks leave it false, so a transient network blip on a check the user never
 * asked for never paints the persistent red "Update failed" banner — only an error from a
 * check/download/retry the user actually triggered surfaces.
 */
let userInitiatedInFlight = false;
/** In-process subscribers (the tray) — kept off a fake BrowserWindow. */
const statusListeners = new Set<(status: UpdateStatus) => void>();

function broadcast(status: UpdateStatus): void {
  lastStatus = status;
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) {
      win.webContents.send(IPC.updateStatus, status);
    }
  }
  for (const listener of statusListeners) {
    listener(status);
  }
}

/** Subscribe to updater status in-process (the tray). Returns an unsubscribe fn; replays the last status. */
export function onUpdaterStatus(listener: (status: UpdateStatus) => void): () => void {
  statusListeners.add(listener);
  if (lastStatus) {
    listener(lastStatus);
  }
  return () => statusListeners.delete(listener);
}

/**
 * electron-updater's `info.releaseNotes` is `string | Array<{version, note}> | null`;
 * normalize it to a single string (or null) for the in-app changelog dialog.
 */
function normalizeReleaseNotes(notes: unknown): string | null {
  if (typeof notes === "string") {
    return notes;
  }
  if (Array.isArray(notes)) {
    const joined = notes
      .map((n) => (n && typeof n === "object" && "note" in n ? String((n as { note?: unknown }).note ?? "") : ""))
      .filter(Boolean)
      .join("\n\n");
    return joined || null;
  }
  return null;
}

/**
 * Quit + install a downloaded update, refusing while a DB action is running (never
 * restart out from under it). Shared by the `update:install` IPC handler and the tray.
 * No-op in dev (nothing to install).
 */
export async function installDownloadedUpdate(): Promise<{ ok: boolean; reason?: "busy" }> {
  if (!app.isPackaged) {
    return { ok: false };
  }
  if (actionService.isBusy()) {
    return { ok: false, reason: "busy" };
  }
  (await getUpdater()).quitAndInstall();
  return { ok: true };
}

let updaterPromise: Promise<AppUpdater> | null = null;

/**
 * Load electron-updater on first use — it is a heavy module that must stay off the
 * startup path (and in dev it never loads at all: checks are packaged-only).
 * Wires the download policy + the status listeners exactly once.
 */
function getUpdater(): Promise<AppUpdater> {
  if (!updaterPromise) {
    updaterPromise = import("electron-updater").then(({ default: electronUpdater }) => {
      const { autoUpdater } = electronUpdater;
      // autoDownload follows the user's setting (on by default). When on, an available
      // update is fetched silently; when off, "available" is surfaced and the user
      // triggers the download. Either way install is deferred to quit — never a surprise
      // mid-session restart.
      autoUpdater.autoDownload = getConfigStore().getAutoUpdateEnabled();
      autoUpdater.autoInstallOnAppQuit = true;
      autoUpdater.on("checking-for-update", () => broadcast({ state: "checking" }));
      autoUpdater.on("update-available", (info) =>
        broadcast({ state: "available", version: info.version, releaseNotes: normalizeReleaseNotes(info.releaseNotes) })
      );
      autoUpdater.on("update-not-available", () => broadcast({ state: "not-available" }));
      autoUpdater.on("download-progress", (progress) => broadcast({ state: "downloading", percent: Math.round(progress.percent) }));
      autoUpdater.on("update-downloaded", (info) =>
        broadcast({ state: "downloaded", version: info.version, releaseNotes: normalizeReleaseNotes(info.releaseNotes) })
      );
      autoUpdater.on("error", (error) => {
        // Only surface errors from an operation the user actually triggered (see
        // `userInitiatedInFlight`); background-check failures stay silent.
        if (userInitiatedInFlight) {
          broadcast({ state: "error", message: error.message });
        }
      });
      return autoUpdater;
    });
  }
  return updaterPromise;
}

/**
 * Wire electron-updater against the GitHub Releases feed: a delayed check after launch
 * plus a periodic re-check, manual check/download/install channels, the auto-update
 * setting, and streamed status to the renderer + tray. Channels are registered in dev
 * too (unpackaged) — only the actual checks are skipped, so electron-updater itself is
 * never loaded in dev.
 */
export function initUpdater(): void {
  handle(IPC.updateCheck, async () => {
    if (!app.isPackaged) {
      return;
    }
    userInitiatedInFlight = true;
    try {
      await (await getUpdater()).checkForUpdates();
    } catch {
      // surfaced via the "error" event (which fires while the flag is still set)
    } finally {
      userInitiatedInFlight = false;
    }
  });

  handle(IPC.updateDownload, async () => {
    if (!app.isPackaged) {
      return;
    }
    userInitiatedInFlight = true;
    try {
      await (await getUpdater()).downloadUpdate();
    } catch {
      // surfaced via the "error" event (which fires while the flag is still set)
    } finally {
      userInitiatedInFlight = false;
    }
  });

  handle(IPC.updateInstall, () => installDownloadedUpdate());

  handle(IPC.updateGetState, () => lastStatus);

  handle(IPC.updateGetAuto, () => getConfigStore().getAutoUpdateEnabled());

  handle(IPC.updateSetAuto, async (_event, enabled: boolean): Promise<boolean> => {
    const next = Boolean(enabled);
    getConfigStore().setAutoUpdateEnabled(next);
    if (app.isPackaged) {
      const autoUpdater = await getUpdater();
      autoUpdater.autoDownload = next;
      // Turned on while an update is already known — start fetching it now. This is a user
      // action, so let a download error surface (flag held for the download's lifetime).
      if (next && lastStatus?.state === "available") {
        userInitiatedInFlight = true;
        autoUpdater
          .downloadUpdate()
          .catch(() => {
            // surfaced via the "error" event
          })
          .finally(() => {
            userInitiatedInFlight = false;
          });
      }
    }
    return getConfigStore().getAutoUpdateEnabled();
  });

  if (app.isPackaged) {
    const check = () => {
      // The banner + tray are the notification now, so a plain checkForUpdates (which
      // honours autoDownload) replaces checkForUpdatesAndNotify's native OS notification.
      getUpdater()
        .then((autoUpdater) => autoUpdater.checkForUpdates())
        .catch(() => {
          // best-effort; errors are surfaced via the "error" event
        });
    };
    setTimeout(check, LAUNCH_CHECK_DELAY_MS);
    setInterval(check, PERIODIC_CHECK_MS);
  }
}
