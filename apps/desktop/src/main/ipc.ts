import { existsSync, statSync } from "node:fs";
import { basename, join, relative, resolve } from "node:path";

import { DATA_DIFF_CANCELLED } from "@branchkit/core/data-diff";
import { detectInjectionTarget } from "@branchkit/core/env-injection";
import type { OnEvent } from "@branchkit/core/pg-ports";
import { isBackupDbName, isWorktreeCloneDbName } from "@branchkit/core/worktree-naming";
import { backupBehindMain, listManagedDbs, setWorktreeDbProtected } from "@branchkit/core/worktree-ops";
import {
  getMainWorktreeRoot,
  listStaleWorktrees,
  listWorktrees,
  originRemoteUrl,
  pruneWorktrees,
  toExternalGitUrl,
} from "@branchkit/node/git";
import { buildMigrationAdapter } from "@branchkit/node/migration-factory";
import { createConnector, testConnection } from "@branchkit/node/pg-client";
import { listWorktreesWithTokens } from "@branchkit/node/worktree-link";
import { BrowserWindow, clipboard, dialog, type IpcMainEvent, type IpcMainInvokeEvent, ipcMain, shell } from "electron";

import {
  IPC,
  type IpcInvokeChannel,
  type IpcInvokeContract,
  type IpcSendChannel,
  type IpcSendContract,
  type PickDirectoryOptions,
} from "../shared/api";
import type { ActionRequest, DataDiffTableRef, InjectionPreview, ProjectInput, RowDiffBucket } from "../shared/domain";
import * as actionService from "./action-service";
import { appUrlPolicy, isAppRendererUrl } from "./app-url-policy";
import { syncCliProjectsFile } from "./cli-config";
import { getCliInstallStatus, installCliShim, uninstallCliShim } from "./cli-install";
import { type ConfigStore, requireProject } from "./config-store";
import { type DataDiffDeps, worktreeDataDiff, worktreeDataDiffRows } from "./data-diff";
import * as fetchService from "./fetch-service";
import * as gitWatcherService from "./git-watcher-service";
import { getProjectAvatar } from "./github-avatar";
import {
  applyIntegration,
  assertIntegrationTool,
  getIntegrationsStatus,
  previewIntegration,
  removeIntegrationConfig,
} from "./integrations";
import { getLoginItemState, setOpenAtLogin } from "./login-items";
import { worktreeMigrationDiff } from "./migration-diff";
import { availablePgMajors } from "./pg-tools";
import { inspectRepoDir } from "./repo-inspect";
import { getConfigStore } from "./store";
import * as topologyService from "./topology-service";

/**
 * Every ipcMain registration goes through here: the message must come from the app's
 * own top frame (dev server or packaged index.html), never a subframe or stray page.
 */
function assertTrustedSender(event: IpcMainEvent | IpcMainInvokeEvent): void {
  const frame = event.senderFrame;

  if (!frame || frame !== event.sender.mainFrame || !isAppRendererUrl(frame.url, appUrlPolicy())) {
    throw new Error(`IPC from untrusted sender: ${frame?.url ?? "<destroyed frame>"}`);
  }
}

/**
 * `ipcMain.handle` with sender validation, typed by the wire contract — a handler
 * whose args or return shape drift from {@link IpcInvokeContract} is a compile
 * error. Use for ALL invoke channels (updater too). Runtime `typeof` guards on
 * renderer-supplied values stay: the renderer is untrusted at runtime; the
 * contract only fixes compile-time drift.
 */
export function handle<C extends IpcInvokeChannel>(
  channel: C,
  listener: (
    event: IpcMainInvokeEvent,
    ...args: Parameters<IpcInvokeContract[C]>
  ) => ReturnType<IpcInvokeContract[C]> | Promise<ReturnType<IpcInvokeContract[C]>>
): void {
  ipcMain.handle(channel, (event, ...args) => {
    assertTrustedSender(event);

    return listener(event, ...(args as Parameters<IpcInvokeContract[C]>));
  });
}

/** `ipcMain.on` with sender validation, typed by the wire contract. */
function on<C extends IpcSendChannel>(channel: C, listener: (event: IpcMainEvent, ...args: Parameters<IpcSendContract[C]>) => void): void {
  ipcMain.on(channel, (event, ...args) => {
    assertTrustedSender(event);
    listener(event, ...(args as Parameters<IpcSendContract[C]>));
  });
}

function requireRepoDir(store: ConfigStore, projectId: string): string {
  return requireProject(store, projectId).repoDir;
}

export function registerIpc(): void {
  const store = getConfigStore();

  // --- projects ---
  handle(IPC.projectsList, () => store.list());

  handle(IPC.projectsAdd, (_event, input: ProjectInput) => {
    const summary = store.add(input);

    syncCliProjectsFile();

    return summary;
  });

  handle(IPC.projectsUpdate, (_event, id: string, input: ProjectInput) => {
    const wasInterval = store.get(id)?.autoFetchIntervalMinutes ?? 0;
    const summary = store.update(id, input);

    syncCliProjectsFile();

    // A changed cadence applies promptly: enabling/shortening fetches or re-arms the
    // timer now instead of waiting out the old one; disabling cancels it.
    if (summary.autoFetchIntervalMinutes !== wasInterval) {
      void fetchService.runNow();
    }

    // repoDir may have changed; rearm no-ops when the resolved gitdir is unchanged.
    void gitWatcherService.rearm();

    return summary;
  });

  handle(IPC.projectsRemove, (_event, id: string) => {
    store.remove(id);
    syncCliProjectsFile();
    // Removing the active project must release its gitdir watch (rearm resolves to null).
    void gitWatcherService.rearm();
  });

  // The delete dialog's advisory list of what a purgeProject action would drop;
  // the action itself re-enumerates the catalog at execution time.
  handle(IPC.projectsPurgePreview, async (_event, projectId: string) => {
    const project = requireProject(store, projectId);

    return listManagedDbs(createConnector(project.baseConnectionString), project.naming);
  });

  handle(IPC.projectsTestConnection, (_event, connectionString: string) => testConnection(connectionString, availablePgMajors()));

  // Dry-run auto-detect for the edit form's live hint: scan the primary worktree for
  // the env file injection would pick. Advisory only — each branch worktree detects
  // independently at provision time (see InjectionPreview).
  handle(IPC.projectsPreviewInjection, async (_event, projectId: string): Promise<InjectionPreview> => {
    const primary = await getMainWorktreeRoot(requireRepoDir(store, projectId));
    const detected = detectInjectionTarget(primary);

    return { ...detected, willCreate: !existsSync(join(primary, detected.targetFile)), worktreeName: basename(primary) };
  });

  // The restore dialog's advisory "behind main" list for ONE backup, computed on
  // demand — deliberately not part of the topology poll, which would open one
  // connection per backup on every tick.
  handle(IPC.backupsBehindMain, async (_event, projectId: string, dbName: string) => {
    const project = requireProject(store, projectId);

    if (typeof dbName !== "string" || !isBackupDbName(dbName, project.naming)) {
      throw new Error(`not a backup database: ${dbName}`);
    }

    const mainWorktreePath = await getMainWorktreeRoot(project.repoDir);

    return backupBehindMain(
      buildMigrationAdapter(project.migration, project.baseConnectionString),
      createConnector(project.baseConnectionString),
      dbName,
      mainWorktreePath
    );
  });

  // One worktree's full schema diff (classified migration SQL) for the diff screen —
  // on-demand only (doubles as the screen's Refresh). The path is validated against the
  // project's own git worktree list inside worktreeMigrationDiff; the renderer is never trusted.
  handle(IPC.migrationsDiff, (_event, projectId: string, worktreePath: string) => {
    const project = requireProject(store, projectId);

    if (typeof worktreePath !== "string") {
      throw new Error("worktreePath is required");
    }

    return worktreeMigrationDiff(
      {
        adapter: buildMigrationAdapter(project.migration, project.baseConnectionString),
        connector: createConnector(project.baseConnectionString),
        getMainWorktreeRoot: () => getMainWorktreeRoot(project.repoDir),
        listWorktrees: () => listWorktreesWithTokens(project.repoDir),
        naming: project.naming,
      },
      worktreePath
    );
  });

  // One worktree's data diff vs the current base — on demand + cached in
  // data-diff.ts (any action run invalidates via action-service). Progress streams
  // on a per-runId channel like actionRun; cancel aborts by runId. The path is
  // validated against the project's own git worktree list inside worktreeDataDiff.
  const dataDiffControllers = new Map<string, AbortController>();

  const dataDiffDeps = (projectId: string): DataDiffDeps => {
    const project = requireProject(store, projectId);

    return {
      connector: createConnector(project.baseConnectionString),
      listWorktrees: () => listWorktreesWithTokens(project.repoDir),
      naming: project.naming,
      projectId,
    };
  };

  handle(IPC.dataDiff, async (event, payload: { projectId: string; refresh?: boolean; runId: string; worktreePath: string }) => {
    if (typeof payload?.worktreePath !== "string" || typeof payload.runId !== "string") {
      throw new Error("worktreePath and runId are required");
    }

    const channel = IPC.dataDiffEventChannel(payload.runId);
    const controller = new AbortController();

    dataDiffControllers.set(payload.runId, controller);

    try {
      return await worktreeDataDiff(dataDiffDeps(payload.projectId), payload.worktreePath, {
        onProgress: (progress) => {
          if (!event.sender.isDestroyed()) {
            event.sender.send(channel, progress);
          }
        },
        refresh: payload.refresh === true,
        signal: controller.signal,
      });
    } catch (error) {
      // Cancellation is a routine outcome (view closed, action invalidated the run) —
      // resolve null instead of rejecting so Electron doesn't log it as a handler error.
      if (error instanceof Error && error.message === DATA_DIFF_CANCELLED) {
        return null;
      }

      throw error;
    } finally {
      dataDiffControllers.delete(payload.runId);
    }
  });

  on(IPC.dataDiffCancel, (_event, runId: string) => {
    dataDiffControllers.get(runId)?.abort();
  });

  handle(
    IPC.dataDiffRows,
    (
      _event,
      payload: { bucket: RowDiffBucket; limit: number; offset: number; projectId: string; ref: DataDiffTableRef; worktreePath: string }
    ) => {
      if (typeof payload?.worktreePath !== "string" || typeof payload.ref?.schema !== "string" || typeof payload.ref?.table !== "string") {
        throw new Error("worktreePath and table ref are required");
      }

      return worktreeDataDiffRows(dataDiffDeps(payload.projectId), {
        worktreePath: payload.worktreePath,
        ref: { schema: payload.ref.schema, table: payload.ref.table },
        bucket: payload.bucket,
        offset: payload.offset,
        limit: payload.limit,
      });
    }
  );

  // The project the user is now viewing: persist it (restored across launches) and repoint
  // the single topology poll so the tray + window agree on which project is live. A same-id
  // echo (notably the renderer's launch seed) is skipped so it can never clobber the
  // persisted id — while a genuine empty-list null still persists.
  handle(IPC.projectsSetActive, (_event, id: string | null) => {
    if (store.getLastActiveProjectId() === id) {
      return;
    }

    store.setLastActiveProjectId(id);
    topologyService.setActiveProject(id);
  });

  handle(IPC.projectsGetLastActive, () => store.getLastActiveProjectId());
  handle(IPC.projectsAvatar, (_event, projectId: string) => getProjectAvatar(requireRepoDir(store, projectId)));
  handle(IPC.projectsConnectionString, (_event, projectId: string) => store.get(projectId)?.baseConnectionString ?? "");

  handle(IPC.projectsRemoteUrl, async (_event, projectId: string) => {
    const url = await originRemoteUrl(requireRepoDir(store, projectId));

    return url ? toExternalGitUrl(url) : null;
  });

  // --- topology (main-process push model; the service owns the single poll) ---
  handle(IPC.topologyGet, (_event, projectId: string) => topologyService.getAndWatch(projectId));
  handle(IPC.topologyRefresh, () => topologyService.refreshNow());

  // --- actions ---
  handle(IPC.actionRun, (event, payload: { projectId: string; runId: string; request: ActionRequest }) => {
    const channel = IPC.actionEventChannel(payload.runId);

    const onEvent: OnEvent = (e) => {
      if (!event.sender.isDestroyed()) {
        event.sender.send(channel, e);
      }
    };

    return actionService.runProjectAction({ projectId: payload.projectId, runId: payload.runId, request: payload.request, onEvent });
  });

  on(IPC.actionCancel, (_event, runId: string) => {
    actionService.cancel(runId);
  });

  // --- first-run setup ---
  handle(IPC.setupPickRepoDir, async (event) => {
    // Attach to the caller's window so the picker opens as a macOS sheet.
    const win = BrowserWindow.fromWebContents(event.sender);
    const options = { properties: ["openDirectory" as const] };
    const result = win ? await dialog.showOpenDialog(win, options) : await dialog.showOpenDialog(options);
    const dir = result.canceled ? undefined : result.filePaths[0];

    return dir ? inspectRepoDir(dir) : null;
  });

  // Plain folder picker for the settings path fields (Repository directory, Migrations
  // path) — no repo inspection. The sandboxed renderer has no node:path, so the
  // optional relative conversion happens here.
  handle(IPC.dialogPickDirectory, async (event, options?: PickDirectoryOptions) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    const defaultPath = typeof options?.defaultPath === "string" && options.defaultPath ? options.defaultPath : undefined;
    const dialogOptions = { properties: ["openDirectory" as const], ...(defaultPath ? { defaultPath } : {}) };
    const result = win ? await dialog.showOpenDialog(win, dialogOptions) : await dialog.showOpenDialog(dialogOptions);
    const dir = result.canceled ? undefined : result.filePaths[0];

    if (!dir) {
      return null;
    }

    const relativeTo = typeof options?.relativeTo === "string" && options.relativeTo ? options.relativeTo : undefined;

    return relativeTo ? relative(relativeTo, dir) : dir;
  });

  // --- clipboard ---
  handle(IPC.clipboardWriteText, async (_event, text: string): Promise<boolean> => {
    if (typeof text !== "string") {
      return false;
    }

    await clipboard.writeText(text);

    // Confirm the write landed so the renderer only shows "copied ✓" when it did.
    return (await clipboard.readText()) === text;
  });

  // --- reveal / prune ---
  handle(IPC.revealPath, async (_event, path: string) => {
    // Reveal only ever targets a worktree directory. Refuse anything that is not an
    // existing directory so a crafted renderer path can't open/execute a file.
    if (typeof path !== "string" || !existsSync(path) || !statSync(path).isDirectory()) {
      return;
    }

    // ...and require it to be a managed worktree of a known project, so a compromised
    // renderer can't pop a file manager at an arbitrary directory (e.g. /etc) outside
    // branchkit's scope. Both sides derive from git, so the normalized paths match.
    const target = resolve(path);
    const worktreeLists = await Promise.all(store.list().map((project) => listWorktrees(project.repoDir)));

    if (!worktreeLists.some((worktrees) => worktrees.some((wt) => resolve(wt.path) === target))) {
      return;
    }

    await shell.openPath(path);
  });

  handle(IPC.gitPrune, (_event, projectId: string) => pruneWorktrees(requireRepoDir(store, projectId)));
  handle(IPC.gitStaleWorktrees, (_event, projectId: string) => listStaleWorktrees(requireRepoDir(store, projectId)));

  // --- protected pin ---
  // A plain invoke, not a streamed action: one instant COMMENT write, nothing to
  // cancel, and it must not be blocked by the one-action-at-a-time busy state.
  handle(IPC.dbSetProtected, async (_event, projectId: string, dbName: string, value: boolean) => {
    const project = requireProject(store, projectId);

    if (typeof dbName !== "string" || !isWorktreeCloneDbName(dbName, project.naming)) {
      throw new Error(`refusing to change protection of "${dbName}" — not a worktree-clone database`);
    }

    await setWorktreeDbProtected(createConnector(project.baseConnectionString), project.naming, dbName, value === true);
    // Kick an immediate re-poll so every surface reflects the pin without waiting a tick.
    topologyService.refreshNow();
  });

  // --- app settings ---
  handle(IPC.settingsGetRefreshInterval, () => store.getRefreshIntervalMs());

  handle(IPC.settingsSetRefreshInterval, (_event, ms: number) => {
    store.setRefreshIntervalMs(ms);
    // Apply live: poll now and re-arm at the new cadence instead of waiting out the old tick.
    topologyService.refreshNow();

    return store.getRefreshIntervalMs();
  });

  // --- launch at login ---
  handle(IPC.loginItemGet, () => getLoginItemState());
  handle(IPC.loginItemSet, (_event, openAtLogin: boolean) => setOpenAtLogin(openAtLogin === true));

  // --- command-line tool shim ---
  handle(IPC.cliStatus, () => getCliInstallStatus());
  handle(IPC.cliInstall, () => installCliShim());
  handle(IPC.cliUninstall, () => uninstallCliShim());

  // --- integrations (hook config written into the managed repo) ---
  // Paths are derived main-side from the project's repoDir + fixed relative
  // constants; the tool value is validated against the literal union.
  handle(IPC.integrationsStatus, (_event, projectId: string) => getIntegrationsStatus(requireRepoDir(store, projectId)));

  handle(IPC.integrationsPreview, (_event, projectId: string, tool: unknown) =>
    previewIntegration(requireRepoDir(store, projectId), assertIntegrationTool(tool))
  );

  handle(IPC.integrationsApply, (_event, projectId: string, tool: unknown) =>
    applyIntegration(requireRepoDir(store, projectId), assertIntegrationTool(tool))
  );

  handle(IPC.integrationsRemove, (_event, projectId: string, tool: unknown) =>
    removeIntegrationConfig(requireRepoDir(store, projectId), assertIntegrationTool(tool))
  );
}
