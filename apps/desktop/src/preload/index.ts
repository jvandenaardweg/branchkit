import { contextBridge, type IpcRendererEvent, ipcRenderer } from "electron";

import type { ActionHandle, Api, DataDiffHandle, DataDiffPayload, TopologyUpdate, UpdateStatus } from "../shared/api";
import { IPC } from "../shared/api";
import type { ActionEvent, ActionResult, DataDiffProgress } from "../shared/domain";

let runCounter = 0;
function nextRunId(): string {
  runCounter += 1;
  return `run_${Date.now()}_${runCounter}`;
}

const api: Api = {
  platform: process.platform,
  projects: {
    list: () => ipcRenderer.invoke(IPC.projectsList),
    add: (input) => ipcRenderer.invoke(IPC.projectsAdd, input),
    update: (id, input) => ipcRenderer.invoke(IPC.projectsUpdate, id, input),
    remove: (id) => ipcRenderer.invoke(IPC.projectsRemove, id),
    purgePreview: (id) => ipcRenderer.invoke(IPC.projectsPurgePreview, id),
    testConnection: (connectionString) => ipcRenderer.invoke(IPC.projectsTestConnection, connectionString),
    previewInjection: (id) => ipcRenderer.invoke(IPC.projectsPreviewInjection, id),
    setActive: (id) => ipcRenderer.invoke(IPC.projectsSetActive, id),
    getLastActive: () => ipcRenderer.invoke(IPC.projectsGetLastActive),
    avatar: (id) => ipcRenderer.invoke(IPC.projectsAvatar, id),
    connectionString: (id) => ipcRenderer.invoke(IPC.projectsConnectionString, id),
    remoteUrl: (id) => ipcRenderer.invoke(IPC.projectsRemoteUrl, id),
    onActiveChanged: (listener) => {
      const wrapped = (_event: IpcRendererEvent, id: string | null) => listener(id);
      ipcRenderer.on(IPC.activeProjectChanged, wrapped);
      return () => ipcRenderer.removeListener(IPC.activeProjectChanged, wrapped);
    },
  },
  topology: {
    get: (projectId) => ipcRenderer.invoke(IPC.topologyGet, projectId),
    refresh: () => ipcRenderer.invoke(IPC.topologyRefresh),
    onUpdate: (listener) => {
      const wrapped = (_event: IpcRendererEvent, update: TopologyUpdate) => listener(update);
      ipcRenderer.on(IPC.topologyUpdate, wrapped);
      return () => ipcRenderer.removeListener(IPC.topologyUpdate, wrapped);
    },
  },
  runAction: (projectId, request, onEvent): ActionHandle => {
    const runId = nextRunId();
    const channel = IPC.actionEventChannel(runId);
    const listener = (_event: IpcRendererEvent, event: ActionEvent) => onEvent(event);
    ipcRenderer.on(channel, listener);
    const done = ipcRenderer.invoke(IPC.actionRun, { projectId, runId, request }) as Promise<ActionResult>;
    // Trailing error/exit events can lose the ordering race against this reply and get
    // dropped — that's fine, because the reply itself carries the authoritative outcome.
    done.finally(() => ipcRenderer.removeListener(channel, listener));
    return {
      runId,
      done,
      cancel: () => ipcRenderer.send(IPC.actionCancel, runId),
    };
  },
  cancelAction: (runId) => ipcRenderer.send(IPC.actionCancel, runId),
  backupBehindMain: (projectId, dbName) => ipcRenderer.invoke(IPC.backupsBehindMain, projectId, dbName),
  migrationDiff: (projectId, worktreePath) => ipcRenderer.invoke(IPC.migrationsDiff, projectId, worktreePath),
  dataDiff: (projectId, worktreePath, opts): DataDiffHandle => {
    const runId = nextRunId();
    const channel = IPC.dataDiffEventChannel(runId);
    const listener = (_event: IpcRendererEvent, progress: DataDiffProgress) => opts?.onProgress?.(progress);
    ipcRenderer.on(channel, listener);
    const done = ipcRenderer.invoke(IPC.dataDiff, {
      projectId,
      refresh: opts?.refresh === true,
      runId,
      worktreePath,
    }) as Promise<DataDiffPayload | null>;
    // Unlike actionRun (whose invoke never rejects), this invoke rejects routinely —
    // guard refusals, server errors (cancellation resolves null). `.then(fn, fn)`
    // handles both settlements so the derived cleanup promise can never become an
    // unhandled rejection; the caller still observes the outcome via the returned `done`.
    const removeChannelListener = () => ipcRenderer.removeListener(channel, listener);
    done.then(removeChannelListener, removeChannelListener);
    return { cancel: () => ipcRenderer.send(IPC.dataDiffCancel, runId), done };
  },
  dataDiffRows: (projectId, worktreePath, ref, bucket, offset, limit) =>
    ipcRenderer.invoke(IPC.dataDiffRows, { bucket, limit, offset, projectId, ref, worktreePath }),
  pickDirectory: (options) => ipcRenderer.invoke(IPC.dialogPickDirectory, options),
  pickRepoDir: () => ipcRenderer.invoke(IPC.setupPickRepoDir),
  copyText: (text) => ipcRenderer.invoke(IPC.clipboardWriteText, text),
  reveal: (path) => ipcRenderer.invoke(IPC.revealPath, path),
  prune: (projectId) => ipcRenderer.invoke(IPC.gitPrune, projectId),
  staleWorktrees: (projectId) => ipcRenderer.invoke(IPC.gitStaleWorktrees, projectId),
  setDbProtected: (projectId, dbName, value) => ipcRenderer.invoke(IPC.dbSetProtected, projectId, dbName, value),
  settings: {
    getRefreshInterval: () => ipcRenderer.invoke(IPC.settingsGetRefreshInterval),
    setRefreshInterval: (ms) => ipcRenderer.invoke(IPC.settingsSetRefreshInterval, ms),
  },
  update: {
    check: () => ipcRenderer.invoke(IPC.updateCheck),
    download: () => ipcRenderer.invoke(IPC.updateDownload),
    install: () => ipcRenderer.invoke(IPC.updateInstall),
    getStatus: () => ipcRenderer.invoke(IPC.updateGetState),
    getAutoUpdate: () => ipcRenderer.invoke(IPC.updateGetAuto),
    setAutoUpdate: (enabled) => ipcRenderer.invoke(IPC.updateSetAuto, enabled),
    onStatus: (listener) => {
      const wrapped = (_event: IpcRendererEvent, status: UpdateStatus) => listener(status);
      ipcRenderer.on(IPC.updateStatus, wrapped);
      return () => ipcRenderer.removeListener(IPC.updateStatus, wrapped);
    },
  },
  loginItem: {
    get: () => ipcRenderer.invoke(IPC.loginItemGet),
    set: (openAtLogin) => ipcRenderer.invoke(IPC.loginItemSet, openAtLogin),
  },
  cli: {
    status: () => ipcRenderer.invoke(IPC.cliStatus),
    install: () => ipcRenderer.invoke(IPC.cliInstall),
    uninstall: () => ipcRenderer.invoke(IPC.cliUninstall),
  },
  integrations: {
    status: (projectId) => ipcRenderer.invoke(IPC.integrationsStatus, projectId),
    preview: (projectId, tool) => ipcRenderer.invoke(IPC.integrationsPreview, projectId, tool),
    apply: (projectId, tool) => ipcRenderer.invoke(IPC.integrationsApply, projectId, tool),
    remove: (projectId, tool) => ipcRenderer.invoke(IPC.integrationsRemove, projectId, tool),
  },
};

contextBridge.exposeInMainWorld("api", api);
