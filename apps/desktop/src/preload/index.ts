import { contextBridge, type IpcRendererEvent, ipcRenderer } from "electron";

import type {
  ActionHandle,
  Api,
  DataDiffHandle,
  IpcInvokeChannel,
  IpcInvokeContract,
  IpcSendChannel,
  IpcSendContract,
  TopologyUpdate,
  UpdateStatus,
} from "../shared/api";
import { IPC } from "../shared/api";
import type { ActionEvent, DataDiffProgress } from "../shared/domain";

/** `ipcRenderer.invoke` typed by the wire contract — drifting args/results are compile errors. */
function invoke<C extends IpcInvokeChannel>(
  channel: C,
  ...args: Parameters<IpcInvokeContract[C]>
): Promise<ReturnType<IpcInvokeContract[C]>> {
  return ipcRenderer.invoke(channel, ...args);
}

/** `ipcRenderer.send` typed by the wire contract. */
function send<C extends IpcSendChannel>(channel: C, ...args: Parameters<IpcSendContract[C]>): void {
  ipcRenderer.send(channel, ...args);
}

let runCounter = 0;

function nextRunId(): string {
  runCounter += 1;

  return `run_${Date.now()}_${runCounter}`;
}

const api: Api = {
  platform: process.platform,
  projects: {
    list: () => invoke(IPC.projectsList),
    add: (input) => invoke(IPC.projectsAdd, input),
    update: (id, input) => invoke(IPC.projectsUpdate, id, input),
    remove: (id) => invoke(IPC.projectsRemove, id),
    purgePreview: (id) => invoke(IPC.projectsPurgePreview, id),
    testConnection: (connectionString) => invoke(IPC.projectsTestConnection, connectionString),
    previewInjection: (id) => invoke(IPC.projectsPreviewInjection, id),
    setActive: (id) => invoke(IPC.projectsSetActive, id),
    getLastActive: () => invoke(IPC.projectsGetLastActive),
    avatar: (id) => invoke(IPC.projectsAvatar, id),
    connectionString: (id) => invoke(IPC.projectsConnectionString, id),
    remoteUrl: (id) => invoke(IPC.projectsRemoteUrl, id),
    onActiveChanged: (listener) => {
      const wrapped = (_event: IpcRendererEvent, id: string | null) => listener(id);

      ipcRenderer.on(IPC.activeProjectChanged, wrapped);

      return () => ipcRenderer.removeListener(IPC.activeProjectChanged, wrapped);
    },
  },
  topology: {
    get: (projectId) => invoke(IPC.topologyGet, projectId),
    refresh: () => invoke(IPC.topologyRefresh),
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
    const done = invoke(IPC.actionRun, { projectId, runId, request });
    // Trailing error/exit events can lose the ordering race against this reply and get
    // dropped — that's fine, because the reply itself carries the authoritative outcome.
    const removeChannelListener = () => ipcRenderer.removeListener(channel, listener);

    done.then(removeChannelListener, removeChannelListener);

    return {
      done,
      cancel: () => send(IPC.actionCancel, runId),
    };
  },
  cancelAction: (runId) => send(IPC.actionCancel, runId),
  backupBehindMain: (projectId, dbName) => invoke(IPC.backupsBehindMain, projectId, dbName),
  migrationDiff: (projectId, worktreePath) => invoke(IPC.migrationsDiff, projectId, worktreePath),
  dataDiff: (projectId, worktreePath, opts): DataDiffHandle => {
    const runId = nextRunId();
    const channel = IPC.dataDiffEventChannel(runId);
    const listener = (_event: IpcRendererEvent, progress: DataDiffProgress) => opts?.onProgress?.(progress);

    ipcRenderer.on(channel, listener);

    const done = invoke(IPC.dataDiff, {
      projectId,
      refresh: opts?.refresh === true,
      runId,
      worktreePath,
    });

    // Unlike actionRun (whose invoke never rejects), this invoke rejects routinely —
    // guard refusals, server errors (cancellation resolves null). `.then(fn, fn)`
    // handles both settlements so the derived cleanup promise can never become an
    // unhandled rejection; the caller still observes the outcome via the returned `done`.
    const removeChannelListener = () => ipcRenderer.removeListener(channel, listener);

    done.then(removeChannelListener, removeChannelListener);

    return { cancel: () => send(IPC.dataDiffCancel, runId), done };
  },
  dataDiffRows: (projectId, worktreePath, ref, bucket, offset, limit) =>
    invoke(IPC.dataDiffRows, { bucket, limit, offset, projectId, ref, worktreePath }),
  pickDirectory: (options) => invoke(IPC.dialogPickDirectory, options),
  pickRepoDir: () => invoke(IPC.setupPickRepoDir),
  copyText: (text) => invoke(IPC.clipboardWriteText, text),
  reveal: (path) => invoke(IPC.revealPath, path),
  prune: (projectId) => invoke(IPC.gitPrune, projectId),
  staleWorktrees: (projectId) => invoke(IPC.gitStaleWorktrees, projectId),
  setDbProtected: (projectId, dbName, value) => invoke(IPC.dbSetProtected, projectId, dbName, value),
  settings: {
    getRefreshInterval: () => invoke(IPC.settingsGetRefreshInterval),
    setRefreshInterval: (ms) => invoke(IPC.settingsSetRefreshInterval, ms),
  },
  update: {
    check: () => invoke(IPC.updateCheck),
    download: () => invoke(IPC.updateDownload),
    install: () => invoke(IPC.updateInstall),
    getStatus: () => invoke(IPC.updateGetState),
    getAutoUpdate: () => invoke(IPC.updateGetAuto),
    setAutoUpdate: (enabled) => invoke(IPC.updateSetAuto, enabled),
    onStatus: (listener) => {
      const wrapped = (_event: IpcRendererEvent, status: UpdateStatus) => listener(status);

      ipcRenderer.on(IPC.updateStatus, wrapped);

      return () => ipcRenderer.removeListener(IPC.updateStatus, wrapped);
    },
  },
  loginItem: {
    get: () => invoke(IPC.loginItemGet),
    set: (openAtLogin) => invoke(IPC.loginItemSet, openAtLogin),
  },
  cli: {
    status: () => invoke(IPC.cliStatus),
    install: () => invoke(IPC.cliInstall),
    uninstall: () => invoke(IPC.cliUninstall),
  },
  integrations: {
    status: (projectId) => invoke(IPC.integrationsStatus, projectId),
    preview: (projectId, tool) => invoke(IPC.integrationsPreview, projectId, tool),
    apply: (projectId, tool) => invoke(IPC.integrationsApply, projectId, tool),
    remove: (projectId, tool) => invoke(IPC.integrationsRemove, projectId, tool),
  },
};

contextBridge.exposeInMainWorld("api", api);
