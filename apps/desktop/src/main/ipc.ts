import { existsSync, statSync } from "node:fs";
import type { OnEvent } from "@pg-worktrees/core/pg-ports";
import { ipcMain, shell } from "electron";
import { IPC } from "../shared/api";
import type { ActionRequest, ProjectConfig, ProjectInput } from "../shared/domain";
import { type RunActionDeps, runAction } from "./actions";
import type { ConfigStore } from "./config-store";
import { createConfigStore } from "./config-store-electron";
import { getBranchForPath, getMainWorktreeRoot, getWorktreeGitInfo, listWorktrees, pruneWorktrees } from "./git";
import { buildMigrationAdapter } from "./migration-factory";
import { connectionStringForDb, createConnector, listDatabases, testConnection } from "./pg-client";
import { createPgToolRunner } from "./pg-tools";
import { buildTopology, type TopologyDeps } from "./topology";

/** Per-run AbortControllers, so `action:cancel` can interrupt a live action. */
const runControllers = new Map<string, AbortController>();

function requireProject(store: ConfigStore, projectId: string): ProjectConfig {
  const project = store.get(projectId);
  if (!project) {
    throw new Error(`project not found: ${projectId}`);
  }
  return project;
}

function topologyDeps(project: ProjectConfig): TopologyDeps {
  const connectionString = project.baseConnectionString;
  const connector = createConnector(connectionString, { queryTimeoutMs: 8000 });
  return {
    naming: project.naming,
    adapter: buildMigrationAdapter(project.migration),
    connector,
    listDatabases: () => listDatabases(connector),
    listWorktrees: () => listWorktrees(project.repoDir),
    getMainWorktreeRoot: () => getMainWorktreeRoot(project.repoDir),
    getWorktreeGitInfo: (worktreePath) => getWorktreeGitInfo(worktreePath),
    connectionStringForDb: (database) => connectionStringForDb(connectionString, database),
  };
}

export function registerIpc(): void {
  const store = createConfigStore();

  // --- projects ---
  ipcMain.handle(IPC.projectsList, () => store.list());
  ipcMain.handle(IPC.projectsAdd, (_event, input: ProjectInput) => store.add(input));
  ipcMain.handle(IPC.projectsUpdate, (_event, id: string, input: ProjectInput) => store.update(id, input));
  ipcMain.handle(IPC.projectsRemove, (_event, id: string) => store.remove(id));
  ipcMain.handle(IPC.projectsTestConnection, (_event, connectionString: string) => testConnection(connectionString));

  // --- topology ---
  ipcMain.handle(IPC.topologyGet, (_event, projectId: string) => buildTopology(topologyDeps(requireProject(store, projectId))));

  // --- actions ---
  ipcMain.handle(IPC.actionRun, async (event, payload: { projectId: string; runId: string; request: ActionRequest }) => {
    const project = requireProject(store, payload.projectId);
    const connectionString = project.baseConnectionString;
    const controller = new AbortController();
    runControllers.set(payload.runId, controller);

    const deps: RunActionDeps = {
      naming: project.naming,
      injection: project.injection,
      connector: createConnector(connectionString),
      tools: createPgToolRunner(connectionString, controller.signal),
      adapter: buildMigrationAdapter(project.migration),
      getBranchForPath,
      getMainWorktreeRoot: () => getMainWorktreeRoot(project.repoDir),
      connectionStringForDb: (database) => connectionStringForDb(connectionString, database),
    };

    const channel = IPC.actionEventChannel(payload.runId);
    const onEvent: OnEvent = (e) => {
      if (!event.sender.isDestroyed()) {
        event.sender.send(channel, e);
      }
    };

    try {
      await runAction(deps, payload.request, onEvent, controller.signal);
      return 0;
    } catch (error) {
      onEvent({ type: "error", data: error instanceof Error ? error.message : "action failed" });
      onEvent({ type: "exit", data: "1" });
      return 1;
    } finally {
      runControllers.delete(payload.runId);
    }
  });

  ipcMain.on(IPC.actionCancel, (_event, runId: string) => {
    runControllers.get(runId)?.abort();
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
  ipcMain.handle(IPC.gitPrune, (_event, projectId: string) => pruneWorktrees(requireProject(store, projectId).repoDir));
}
