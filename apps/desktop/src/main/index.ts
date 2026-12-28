// Must run before every other import: modules below resolve userData-relative
// paths (config store, cli-projects.json), and the redirect has to win first.
import "./user-data-override";
import { existsSync } from "node:fs";
import { join } from "node:path";

import { app, BrowserWindow, powerMonitor, session, shell } from "electron";

import { appUrlPolicy, isAppRendererUrl, rendererDevUrl } from "./app-url-policy";
import { startAutoProvisionService } from "./auto-provision-service";
import { syncCliProjectsFile } from "./cli-config";
import * as fetchService from "./fetch-service";
import * as gitWatcherService from "./git-watcher-service";
import { registerIpc } from "./ipc";
import { shouldStartHidden } from "./login-item-model";
import { wasOpenedAtLoginLaunch } from "./login-items";
import { availablePgMajors, pgBinDir } from "./pg-tools";
import { seedProjectsFromEnv } from "./seed-projects";
import { getConfigStore, initializeConfigStore } from "./store";
import * as topologyService from "./topology-service";
import { initTray } from "./tray";
import { initUpdater } from "./updater";

// Last-resort safety net: a long-lived DB manager must not die on a stray async
// error (e.g. an EPIPE from a pg_dump|pg_restore pipe whose consumer exited early).
// Log and stay alive; per-action failures are already surfaced to the renderer.
// Registered before any other startup code so pre-ready failures are covered too.
process.on("uncaughtException", (error) => {
  console.error("uncaughtException:", error);
});

process.on("unhandledRejection", (reason) => {
  console.error("unhandledRejection:", reason);
});

// Login launches start in the background: menu-bar tray only, no window, no Dock icon.
// The activation policy must be set before `ready` to avoid a Dock-icon flash; it flips
// to "regular" on the first window reveal and never back (so closing the window later
// keeps the Dock icon, exactly like a manual launch).
let startHidden = shouldStartHidden({
  argv: process.argv,
  env: process.env,
  wasOpenedAtLogin: wasOpenedAtLoginLaunch(),
});

if (startHidden && process.platform === "darwin") {
  try {
    app.setActivationPolicy("accessory");
  } catch (error) {
    // This branch runs only on login launches, so degrade to a normal visible start —
    // a Dock-icon flash is acceptable; a crashed, invisible app at every login is not.
    console.error("setActivationPolicy(accessory) failed:", error);
    startHidden = false;
  }
}

// setActivationPolicy is macOS-only, so the reveal-time flip back must be too.
let dockHidden = startHidden && process.platform === "darwin";

function createWindow(): BrowserWindow {
  const win = new BrowserWindow({
    width: 1320,
    height: 860,
    minWidth: 940,
    minHeight: 620,
    show: false,
    backgroundColor: "#0c0c0c", // --background oklch(0.155 0 0), so the pre-paint flash matches the theme

    // Frameless-with-inset-traffic-lights is macOS chrome; Linux keeps the WM's
    // native frame and controls (the renderer gates its drag regions on isMac).
    ...(process.platform === "darwin" ? { titleBarStyle: "hiddenInset" as const, trafficLightPosition: { x: 16, y: 18 } } : {}),
    webPreferences: {
      // The renderer runs sandboxed (Electron default): the preload builds to plain
      // CJS using only contextBridge/ipcRenderer, which the sandbox permits. These are
      // Electron's secure defaults, asserted explicitly so an unrelated webPreferences
      // edit or a major-version default change can't silently regress the process boundary.
      preload: join(import.meta.dirname, "../preload/index.js"),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  // Linux dev runs show the stock Electron window icon — point it at the generated app
  // icon instead (the macOS equivalent is the dock-icon branch in whenReady; packaged
  // AppImages carry the icon themselves). Guarded: a missing generated asset must not
  // take down dev startup for a cosmetic touch.
  const devLinuxIcon = join(import.meta.dirname, "../../build/icon.png");

  if (rendererDevUrl && process.platform === "linux" && existsSync(devLinuxIcon)) {
    win.setIcon(devLinuxIcon);
  }

  // Keep the topology poll cadence in sync with whether any window is visible. `closed`
  // fires after the window is destroyed, so getAllWindows() already excludes it → background.
  // Covers Cmd-H (hide), the yellow-button minimize/restore, and window close.
  win.on("show", syncForeground);
  win.on("hide", syncForeground);
  win.on("minimize", syncForeground);
  win.on("restore", syncForeground);
  win.on("closed", syncForeground);

  if (process.env.BRANCHKIT_SMOKE === "1") {
    win.webContents.on("console-message", (_event, level, message) => {
      if (level >= 2) {
        console.error("RENDERER_ERROR:", message);
      }
    });

    win.webContents.on("render-process-gone", (_event, details) => {
      console.error("RENDERER_GONE:", details.reason);
    });
  }

  win.on("ready-to-show", () => {
    win.show();

    // Smoke mode: launched by the validation script. Give React a beat to mount +
    // make its first IPC round-trip, then assert the app actually rendered and the
    // window.api bridge is present before exiting deterministically.
    if (process.env.BRANCHKIT_SMOKE === "1") {
      const report = async () => {
        try {
          const seen = await win.webContents.executeJavaScript(
            "JSON.stringify({ rootChildren: document.getElementById('root')?.childElementCount ?? 0, hasApi: typeof window.api === 'object', text: (document.body.innerText||'').slice(0,60) })"
          );

          console.log("BRANCHKIT_SMOKE_REPORT", seen);
          const parsed = JSON.parse(seen);

          console.log(parsed.rootChildren > 0 && parsed.hasApi ? "BRANCHKIT_SMOKE_OK" : "BRANCHKIT_SMOKE_FAIL");
          // Validate the bundled-binary resolver (packaged: resourcesPath, dev: repo).
          const majors = availablePgMajors();
          // `[].every()` is vacuously true — an empty bundle must read as a failure.
          const pgDump = majors.length > 0 && majors.every((m) => existsSync(join(pgBinDir(m), "pg_dump")));

          console.log("BRANCHKIT_PGBIN", JSON.stringify({ majors, pgDump }));
          // The live provision + catalog-read path is covered by pg-client.integration.test.ts
          // (testcontainers Postgres), so the in-app smoke run stays a pure render/IPC check.
        } catch (error) {
          console.error("BRANCHKIT_SMOKE_FAIL", error instanceof Error ? error.message : error);
        } finally {
          app.exit(0);
        }
      };

      setTimeout(() => void report(), 700);
    }
  });

  // The window may only navigate to the app's own renderer entry (keeps dev-server
  // full reloads working); anything else — however it got injected — is blocked.
  win.webContents.on("will-navigate", (event, url) => {
    if (!isAppRendererUrl(url, appUrlPolicy())) {
      event.preventDefault();
    }
  });

  // External links open in the user's browser, never in-app — and only http(s), so
  // an arbitrary scheme (file:, custom handlers) can't be handed to the OS.
  win.webContents.setWindowOpenHandler(({ url }) => {
    try {
      const { protocol } = new URL(url);

      if (protocol === "http:" || protocol === "https:") {
        void shell.openExternal(url);
      }
    } catch {
      // malformed URL — ignore
    }

    return { action: "deny" };
  });

  if (rendererDevUrl) {
    void win.loadURL(rendererDevUrl);
  } else {
    void win.loadFile(join(import.meta.dirname, "../renderer/index.html"));
  }

  return win;
}

/** True while at least one window is on screen (visible and not minimized). */
function anyWindowVisible(): boolean {
  return BrowserWindow.getAllWindows().some((w) => !w.isDestroyed() && w.isVisible() && !w.isMinimized());
}

/** Push current window visibility to the topology poll (fast when visible, slow when not). */
function syncForeground(): void {
  topologyService.setForeground(anyWindowVisible());
}

/** Reveal the main window (reused by the tray's "Open Branchkit" item). */
function showMainWindow(): void {
  // Leave background (accessory) mode before showing, or the app isn't activated and
  // the window opens without focus. Clear the latch before the OS call so a failure
  // can't wedge every future reveal — a window without focus beats no window.
  if (dockHidden) {
    dockHidden = false;

    try {
      app.setActivationPolicy("regular");
    } catch (error) {
      console.error("setActivationPolicy(regular) failed:", error);
    }
  }

  const existing = BrowserWindow.getAllWindows()[0];

  if (existing) {
    if (existing.isMinimized()) {
      existing.restore();
    }

    existing.show();
    existing.focus();
    // Belt-and-suspenders for the reuse path: show()/restore() on an already-visible
    // window may not fire the visibility events, so sync foreground explicitly.
    syncForeground();

    return;
  }

  createWindow();
}

// Single-instance: a second launch would run its own destructive DB operations and
// hold a separate in-memory copy of the project list (lost config writes). Refuse it
// and focus the existing window instead. Skipped under smoke validation, which spawns
// its own short-lived instance.
if (process.env.BRANCHKIT_SMOKE !== "1" && !app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on("second-instance", () => {
    showMainWindow();
  });

  void app.whenReady().then(async () => {
    // The app never uses browser permissions (camera, geolocation, notifications from
    // the renderer, …) — deny every request rather than inheriting Chromium defaults.
    session.defaultSession.setPermissionRequestHandler((_webContents, _permission, callback) => callback(false));

    // Dev runs have no app bundle, so the Dock shows the stock Electron icon — point it
    // at the generated app icon instead. Packaged builds get it from build/icon.icns.
    if (rendererDevUrl && process.platform === "darwin") {
      app.dock?.setIcon(join(import.meta.dirname, "../../build/icon.png"));
    }

    initializeConfigStore();
    // Opt-in demo/e2e seeding — inert unless BRANCHKIT_SEED_PROJECTS is set AND the
    // store is empty. Before registerIpc/createWindow so the first render is seeded,
    // and before syncCliProjectsFile so the CLI export includes the seeded projects.
    await seedProjectsFromEnv(getConfigStore());
    registerIpc();
    // Keep the CLI's settings export fresh across app updates and hand-edits.
    syncCliProjectsFile();

    if (!startHidden) {
      createWindow();
    }

    initUpdater();

    // The tray keeps status glanceable when the window is closed and owns nothing the
    // smoke run needs — skip it under BRANCHKIT_SMOKE so that run stays deterministic.
    if (process.env.BRANCHKIT_SMOKE !== "1") {
      initTray({ showMainWindow });
      // Subscribe before start() so the backstop sees the very first push too.
      startAutoProvisionService();
      topologyService.start();
      // Opt-in background origin fetch (fetches once on start, then per-project cadence).
      fetchService.start();
      // React within ~300ms to the user's own terminal git activity; the poll stays the fallback.
      gitWatcherService.start();
      // A login-hidden launch has no window on screen → start in the background cadence.
      topologyService.setForeground(!startHidden);

      // Pause polling and watching while the machine sleeps; poll immediately on wake.
      powerMonitor.on("suspend", () => {
        topologyService.setSuspended(true);
        gitWatcherService.setSuspended(true);
      });

      powerMonitor.on("resume", () => {
        topologyService.setSuspended(false);
        gitWatcherService.setSuspended(false);
      });
    }

    // Smoke failsafe: if the window never reaches ready-to-show, fail loudly rather
    // than hanging the validation run forever.
    if (process.env.BRANCHKIT_SMOKE === "1") {
      setTimeout(() => {
        console.error("BRANCHKIT_SMOKE_TIMEOUT");
        app.exit(1);
      }, 15_000);
    }

    app.on("activate", () => {
      if (BrowserWindow.getAllWindows().length === 0) {
        // Relaunching the running app (Spotlight/Finder) lands here; during a
        // tray-only session this must also restore the Dock icon.
        showMainWindow();
      }
    });
  });

  app.on("window-all-closed", () => {
    // Tray-only background mode is a macOS feature for v1: on Linux (and anywhere
    // else) closing the last window quits, so a broken tray can't strand the app.
    if (process.platform !== "darwin") {
      app.quit();
    }
  });
}
