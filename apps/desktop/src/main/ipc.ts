import { existsSync, statSync } from "node:fs";
import type { OnEvent } from "@pg-worktrees/core/pg-ports";
import { ipcMain, shell } from "electron";
import { IPC } from "../shared/api";
import type { ActionRequest, ProjectInput } from "../shared/domain";
import * as actionService from "./action-service";
import type { ConfigStore } from "./config-store";
import { pruneWorktrees } from "./git";
import { testConnection } from "./pg-client";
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
  ipcMain.handle(IPC.projectsTestConnection, (_event, connectionString: string) => testConnection(connectionString));
  // The project the user is now viewing: persist it (restored across launches) and repoint
  // the single topology poll so the tray + window agree on which project is live.
  ipcMain.handle(IPC.projectsSetActive, (_event, id: string | null) => {
    store.setLastActiveProjectId(id);
    topologyService.setActiveProject(id);
  });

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
}
