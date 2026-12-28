/**
 * The menu-bar/status-area Tray (designed for macOS; degrades gracefully on Linux,
 * where a broken tray stack must never kill startup). Lives in the main process and
 * renders the SAME topology the window shows, via the pure `buildTrayModel` (which
 * reuses core promote-safety verdicts). Complements the window — the dock icon and
 * window stay. Scoped to the active project, with an in-menu switcher. Red-only
 * attention icon. Destructive actions fire directly behind a native confirm dialog
 * (Promote = simple Yes/No).
 */
import { existsSync, statSync } from "node:fs";

import { connectionStringForDb } from "@branchkit/node/pg-client";
import { clipboard, dialog, Menu, type MenuItemConstructorOptions, nativeTheme, shell, Tray } from "electron";

import { IPC, type TopologyUpdate, type UpdateStatus } from "../shared/api";
import type { ActionKind, ActionRequest, ProjectSummary } from "../shared/domain";
import { updatePresentation } from "../shared/update-presentation";
import * as actionService from "./action-service";
import { broadcastToWindows } from "./broadcast";
import { getConfigStore } from "./store";
import * as topologyService from "./topology-service";
import { trayStatusIcon } from "./tray-icons";
import { buildTrayModel, relativeTime, type TrayModel, type TrayWorktreeRow } from "./tray-model";
import { installDownloadedUpdate, onUpdaterStatus } from "./updater";

/** Re-poll on hover only when the cached graph is at least this stale. */
const MOUSE_ENTER_STALE_MS = 5000;

let tray: Tray | null = null;

let showMainWindow: () => void = () => {};

/** The action kind currently running (from the tray), shown as a transient menu row. */
let runningKind: ActionKind | null = null;
let runCounter = 0;
/** Latest updater status, surfaced as a menu hint. Module-level like `runningKind` — it isn't topology-derived. */
let updateStatus: UpdateStatus | null = null;

export function initTray(deps: { showMainWindow: () => void }): void {
  showMainWindow = deps.showMainWindow;

  // Tray creation can throw on Linux desktops without a working status-area
  // (no StatusNotifier/AppIndicator host). The tray is a complement to the window,
  // so degrade to window-only instead of crashing startup.
  try {
    tray = new Tray(trayStatusIcon("muted", nativeTheme.shouldUseDarkColors));
  } catch (error) {
    console.error("tray unavailable:", error);

    return;
  }

  tray.setToolTip("Branchkit");
  topologyService.subscribe((update) => renderFromUpdate(update));

  // Reflect update availability in the menu (module-level state + re-render, like runningKind).
  onUpdaterStatus((status) => {
    updateStatus = status;
    renderFromLatest();
  });

  // The icon is a non-template (coloured-dot) image, so re-render on appearance changes
  // to keep the glyph legible against a light/dark menu bar.
  nativeTheme.on("updated", () => renderFromLatest());

  // A native menu is static once set; refresh it when the user reaches for it. The
  // re-render from cache is free (no git/pg work) and hover is exactly when the user
  // reads "Updated Xs ago", so it runs unconditionally; a real poll is kicked only
  // when the cache is actually stale. Hover storms coalesce via the service's
  // polling/queuedImmediate machinery. mouse-enter never fires on Linux — freshness
  // there rides the topology service's poll push instead (configurable foreground
  // cadence, 30s background floor).
  tray.on("mouse-enter", () => {
    renderFromLatest();
    const latest = topologyService.getLatest();

    if (!latest || Date.now() - latest.builtAt >= MOUSE_ENTER_STALE_MS) {
      topologyService.refreshNow();
    }
  });

  renderFromLatest();
}

function renderFromUpdate(update: TopologyUpdate): void {
  const project =
    getConfigStore()
      .list()
      .find((p) => p.id === update.projectId) ?? null;

  render(buildTrayModel(update.graph, project, update.builtAt), update.projectId);
}

function renderFromLatest(): void {
  // Read the authoritative active project from the service (not a re-derived fallback), so
  // the tray can never claim a project the poll isn't actually tracking.
  const activeId = topologyService.getActiveProjectId();
  const latest = topologyService.getLatest();
  const graph = latest && latest.projectId === activeId ? latest.graph : null;

  const project = activeId
    ? (getConfigStore()
        .list()
        .find((p) => p.id === activeId) ?? null)
    : null;

  render(buildTrayModel(graph, project, latest?.builtAt ?? null), activeId);
}

function render(model: TrayModel, activeProjectId: string | null): void {
  if (!tray) {
    return;
  }

  tray.setImage(trayStatusIcon(model.overallTone, nativeTheme.shouldUseDarkColors));

  // The attention count rides the tooltip on every platform (setTitle is mac-only);
  // the red icon already carries the at-a-glance signal.
  tray.setToolTip(
    model.attention.count > 0 ? `Branchkit — ${model.attention.count} need${model.attention.count === 1 ? "s" : ""} attention` : "Branchkit"
  );

  if (process.platform === "darwin") {
    tray.setTitle(model.attention.count > 0 ? String(model.attention.count) : "", { fontType: "monospacedDigit" });
  }

  tray.setContextMenu(Menu.buildFromTemplate(buildMenu(model, activeProjectId)));
}

function buildMenu(model: TrayModel, activeProjectId: string | null): MenuItemConstructorOptions[] {
  const projects = getConfigStore().list();
  const busy = actionService.isBusy();
  const items: MenuItemConstructorOptions[] = [];

  items.push({ label: model.headerLabel, enabled: false });

  if (runningKind) {
    items.push({ label: `Running ${runningKind}…`, enabled: false });
  }

  items.push({ type: "separator" });

  if (model.mainCheckout) {
    items.push({ label: model.mainCheckout.label, enabled: false });
    items.push({ type: "separator" });
  }

  if (activeProjectId && model.base && model.base.pending > 0) {
    const projectId = activeProjectId;

    items.push({ label: `Base: ${model.base.pending} pending migration${model.base.pending === 1 ? "" : "s"}`, enabled: false });

    if (model.base.canMigrate && model.base.defaultBranchWorktreePath) {
      const worktreePath = model.base.defaultBranchWorktreePath;
      const { pending } = model.base;

      items.push({
        label: "Run base migrations…",
        enabled: !busy,
        click: () =>
          confirmThenRun(
            projectId,
            { kind: "migrateBase", worktreePath },
            "Run migrations",
            `Apply ${pending} pending migration${pending === 1 ? "" : "s"} to the base database, then refresh the snapshot?`
          ),
      });
    }

    items.push({ type: "separator" });
  }

  if (!activeProjectId) {
    items.push({ label: "No project configured", enabled: false });
  } else if (model.reachable && model.worktrees.length === 0) {
    items.push({ label: "No worktrees", enabled: false });
  } else {
    for (const wt of model.worktrees) {
      items.push({ label: `${wt.branch}  ${wt.pill}`, submenu: worktreeSubmenu(activeProjectId, wt, busy) });
    }
  }

  if (model.snapshot) {
    items.push({ type: "separator" });
    items.push({ label: `Snapshot: ${model.snapshot.label}`, enabled: false });
    items.push({ label: "Refresh snapshot", enabled: !busy, click: () => void runTrayAction(activeProjectId, { kind: "refresh" }) });
  }

  // Informational — orphans never tint the icon or count toward attention.
  if (activeProjectId && model.orphans.count > 0) {
    const projectId = activeProjectId;

    items.push({ type: "separator" });
    items.push({ label: `${model.orphans.count} orphaned database${model.orphans.count === 1 ? "" : "s"}`, enabled: false });

    if (model.orphans.sweepable > 0) {
      items.push({
        label: "Sweep orphaned databases…",
        enabled: !busy,
        click: () =>
          confirmThenRun(
            projectId,
            { kind: "sweepOrphans" },
            "Sweep",
            `Drop ${model.orphans.sweepable} orphaned database${model.orphans.sweepable === 1 ? "" : "s"}? Protected databases are skipped.`
          ),
      });
    }
  }

  items.push({ type: "separator" });

  if (projects.length > 1) {
    items.push({ label: "Project", submenu: projectSwitcher(projects, activeProjectId) });
  }

  items.push({ label: "Open Branchkit", click: () => showMainWindow() });
  items.push({ label: `Updated ${relativeTime(model.builtAt)}`, enabled: false });

  // Same canonical presentation the window's banner uses (shared model) — the menu row is
  // clickable only for a downloaded update (install); every other visible state is a hint.
  const update = updatePresentation(updateStatus);

  if (update.visible) {
    items.push({ type: "separator" });

    items.push(
      update.action === "install"
        ? { label: update.menuLabel, click: () => void runUpdateInstall() }
        : { label: update.menuLabel, enabled: false }
    );
  }

  items.push({ type: "separator" });
  items.push({ role: "quit" });

  return items;
}

/** Install a downloaded update (shares the DB-action busy-guard); tell the user if it's deferred. */
async function runUpdateInstall(): Promise<void> {
  const result = await installDownloadedUpdate();

  if (!result.ok && result.reason === "busy") {
    dialog.showMessageBoxSync({
      type: "info",
      buttons: ["OK"],
      message: "The update will install after the running action finishes.",
    });
  }
}

/** Same rule as the reveal IPC handler: only ever open an existing directory, never a file. */
function revealDirectory(path: string): void {
  if (existsSync(path) && statSync(path).isDirectory()) {
    void shell.openPath(path);
  }
}

function worktreeSubmenu(projectId: string, wt: TrayWorktreeRow, busy: boolean): MenuItemConstructorOptions[] {
  const sub: MenuItemConstructorOptions[] = [];

  sub.push({ label: "Reveal folder", click: () => revealDirectory(wt.path) });

  if (wt.dbExists) {
    sub.push({ label: "Copy connection URL", click: () => copyConnectionUrl(projectId, wt.dbName) });
  }

  sub.push({ type: "separator" });

  if (wt.dbExists) {
    sub.push({
      label: "Re-clone from snapshot…",
      enabled: !busy,
      click: () =>
        confirmThenRun(
          projectId,
          { kind: "create", dbName: wt.dbName, worktreePath: wt.path },
          "Re-clone",
          `Re-clone "${wt.branch}" from the snapshot? This drops the branch's current database.`
        ),
    });

    sub.push({
      label: "Drop database…",
      enabled: !busy,
      click: () =>
        confirmThenRun(
          projectId,
          { kind: "drop", dbName: wt.dbName, worktreePath: wt.path },
          "Drop",
          `Drop the database for "${wt.branch}"?`
        ),
    });
  } else {
    sub.push({
      label: "Create database",
      enabled: !busy,
      // ensure, not create: same outcome when the DB is missing, but never destructive
      // if a DB appeared between the tray render and the click.
      click: () => void runTrayAction(projectId, { kind: "ensure", worktreePath: wt.path }),
    });
  }

  sub.push({
    label: "Promote to base…",
    enabled: !busy && wt.promote.safe,
    click: () =>
      confirmThenRun(
        projectId,
        { kind: "promote", dbName: wt.dbName, worktreePath: wt.path },
        "Promote",
        `Replace base with "${wt.branch}"? This overwrites the base and snapshot databases.`
      ),
  });

  return sub;
}

function projectSwitcher(projects: ProjectSummary[], activeProjectId: string | null): MenuItemConstructorOptions[] {
  return projects.map((p): MenuItemConstructorOptions => ({
    label: p.name,
    type: "radio",
    checked: p.id === activeProjectId,
    click: () => switchActiveProject(p.id),
  }));
}

/** Switch the single active project from the tray — and tell the window so it follows too. */
function switchActiveProject(id: string): void {
  getConfigStore().setLastActiveProjectId(id);
  topologyService.setActiveProject(id);
  broadcastToWindows(IPC.activeProjectChanged, id);
}

function copyConnectionUrl(projectId: string, dbName: string): void {
  const project = getConfigStore().get(projectId);

  if (project?.baseConnectionString) {
    void clipboard.writeText(connectionStringForDb(project.baseConnectionString, dbName));
  }
}

function confirmThenRun(projectId: string, request: ActionRequest, confirmLabel: string, message: string): void {
  const choice = dialog.showMessageBoxSync({
    type: "warning",
    buttons: ["Cancel", confirmLabel],
    defaultId: 0,
    cancelId: 0,
    message,
  });

  if (choice === 1) {
    void runTrayAction(projectId, request);
  }
}

async function runTrayAction(projectId: string | null, request: ActionRequest): Promise<void> {
  // The menu's enabled/disabled state is a snapshot from the last rebuild (~poll cadence); a
  // window-initiated action may have started since. Re-check the authoritative registry so the
  // tray can't launch a second concurrent DB op.
  if (!projectId || runningKind || actionService.isBusy()) {
    return;
  }

  runningKind = request.kind;
  renderFromLatest();
  runCounter += 1;
  const runId = `tray_${runCounter}`;

  try {
    await actionService.runProjectAction({ projectId, runId, request, onEvent: () => {} });
  } finally {
    runningKind = null;
    topologyService.refreshNow(); // reflect the result; refreshNow re-renders via the subscription
    renderFromLatest();
  }
}
