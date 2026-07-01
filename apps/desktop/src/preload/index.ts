import { contextBridge, ipcRenderer, type IpcRendererEvent } from "electron";
import type { ActionHandle, Api, UpdateStatus } from "../shared/api";
import { IPC } from "../shared/api";
import type { ActionEvent } from "../shared/domain";

let runCounter = 0;
function nextRunId(): string {
  runCounter += 1;
  return `run_${Date.now()}_${runCounter}`;
}

const api: Api = {
  projects: {
    list: () => ipcRenderer.invoke(IPC.projectsList),
    add: (input) => ipcRenderer.invoke(IPC.projectsAdd, input),
    update: (id, input) => ipcRenderer.invoke(IPC.projectsUpdate, id, input),
    remove: (id) => ipcRenderer.invoke(IPC.projectsRemove, id),
    testConnection: (connectionString) => ipcRenderer.invoke(IPC.projectsTestConnection, connectionString),
  },
  topology: {
    get: (projectId) => ipcRenderer.invoke(IPC.topologyGet, projectId),
  },
  runAction: (projectId, request, onEvent): ActionHandle => {
    const runId = nextRunId();
    const channel = IPC.actionEventChannel(runId);
    const listener = (_event: IpcRendererEvent, event: ActionEvent) => onEvent(event);
    ipcRenderer.on(channel, listener);
    const done = ipcRenderer.invoke(IPC.actionRun, { projectId, runId, request }) as Promise<number>;
    done.finally(() => ipcRenderer.removeListener(channel, listener));
    return {
      runId,
      done,
      cancel: () => ipcRenderer.send(IPC.actionCancel, runId),
    };
  },
  reveal: (path) => ipcRenderer.invoke(IPC.revealPath, path),
  prune: (projectId) => ipcRenderer.invoke(IPC.gitPrune, projectId),
  update: {
    check: () => ipcRenderer.invoke(IPC.updateCheck),
    onStatus: (listener) => {
      const wrapped = (_event: IpcRendererEvent, status: UpdateStatus) => listener(status);
      ipcRenderer.on(IPC.updateStatus, wrapped);
      return () => ipcRenderer.removeListener(IPC.updateStatus, wrapped);
    },
  },
};

contextBridge.exposeInMainWorld("api", api);
