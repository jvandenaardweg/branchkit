import { existsSync, statSync } from "node:fs";
import type { OnEvent } from "@pg-worktrees/core/pg-ports";
import { BrowserWindow, dialog, ipcMain, shell } from "electron";
import { IPC } from "../shared/api";
import type { ActionRequest, ProjectInput } from "../shared/domain";
import * as actionService from "./action-service";
import type { ConfigStore } from "./config-store";
import { pruneWorktrees } from "./git";
import { getLoginItemState, setOpenAtLogin } from "./login-items";
import { testConnection } from "./pg-client";
import { availablePgMajors } from "./pg-tools";
import { inspectRepoDir } from "./repo-inspect";
import { getConfigStore } from "./store";
import * as topologyService from "./topology-service";

function requireRepoDir(store: ConfigStore, projectId: string): string {
  const project = store.get(projectId);
  if (!project) {
    throw new Error(`project not found: ${projectId}`);
  }
  return project.repoDir;
}

export function registerIpc(): void {
  const store = getConfigStore();

  // --- projects ---
  ipcMain.handle(IPC.projectsList, () => store.list());
  ipcMain.handle(IPC.projectsAdd, (_event, input: ProjectInput) => store.add(input));
  ipcMain.handle(IPC.projectsUpdate, (_event, id: string, input: ProjectInput) => store.update(id, input));
  ipcMain.handle(IPC.projectsRemove, (_event, id: string) => store.remove(id));
  ipcMain.handle(IPC.projectsTestConnection, (_event, connectionString: string) => testConnection(connectionString, availablePgMajors()));
  // The project the user is now viewing: persist it (restored across launches) and repoint
  // the single topology poll so the tray + window agree on which project is live. A same-id
  // echo (notably the renderer's launch seed) is skipped so it can never clobber the
  // persisted id — while a genuine empty-list null still persists.
  ipcMain.handle(IPC.projectsSetActive, (_event, id: string | null) => {
    if (store.getLastActiveProjectId() === id) {
      return;
    }
    store.setLastActiveProjectId(id);
    topologyService.setActiveProject(id);
  });
  ipcMain.handle(IPC.projectsGetLastActive, () => store.getLastActiveProjectId());

  // --- topology (main-process push model; the service owns the single poll) ---
  ipcMain.handle(IPC.topologyGet, (_event, projectId: string) => topologyService.ensure(projectId));
  ipcMain.handle(IPC.topologyRefresh, () => topologyService.refreshNow());

  // --- actions ---
  ipcMain.handle(IPC.actionRun, (event, payload: { projectId: string; runId: string; request: ActionRequest }) => {
    const channel = IPC.actionEventChannel(payload.runId);
    const onEvent: OnEvent = (e) => {
      if (!event.sender.isDestroyed()) {
        event.sender.send(channel, e);
      }
    };
    return actionService.runProjectAction({ projectId: payload.projectId, runId: payload.runId, request: payload.request, onEvent });
  });

  ipcMain.on(IPC.actionCancel, (_event, runId: string) => {
    actionService.cancel(runId);
  });

  // --- first-run setup ---
  ipcMain.handle(IPC.setupPickRepoDir, async (event) => {
    // Attach to the caller's window so the picker opens as a macOS sheet.
    const win = BrowserWindow.fromWebContents(event.sender);
    const options = { properties: ["openDirectory" as const] };
    const result = win ? await dialog.showOpenDialog(win, options) : await dialog.showOpenDialog(options);
    const dir = result.canceled ? undefined : result.filePaths[0];
    return dir ? inspectRepoDir(dir) : null;
  });

  // --- reveal / prune ---
  ipcMain.handle(IPC.revealPath, async (_event, path: string) => {
    // Reveal only ever targets a worktree directory. Refuse anything that is not an
    // existing directory so a crafted renderer path can't open/execute a file.
    if (typeof path !== "string" || !existsSync(path) || !statSync(path).isDirectory()) {
      return;
    }
    await shell.openPath(path);
  });
  ipcMain.handle(IPC.gitPrune, (_event, projectId: string) => pruneWorktrees(requireRepoDir(store, projectId)));

  // --- launch at login ---
  ipcMain.handle(IPC.loginItemGet, () => getLoginItemState());
  ipcMain.handle(IPC.loginItemSet, (_event, openAtLogin: boolean) => setOpenAtLogin(openAtLogin === true));
}
