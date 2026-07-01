/**
 * The single source of topology freshness. Owns ONE poll of the active project, caches
 * the latest graph, and pushes it to both the renderer (IPC `topology:update`) and the
 * tray. Replaces the renderer's independent 8s poll so the window and the menu bar share
 * one poll (steady state: one query per interval; a fresh mount/switch may build once more).
 *
 * The service is a factory (`createTopologyService`) over injected ports so its
 * coalescing / backoff / down-edge logic is unit-testable with a fake clock; the module
 * exports delegate to a default instance wired to the real `buildTopology` / Electron /
 * git / pg ports, so callers keep importing `* as topologyService`.
 */
import { BrowserWindow } from "electron";
import { IPC, type TopologyUpdate } from "../shared/api";
import type { ProjectConfig, TopologyGraph } from "../shared/domain";
import { defaultBranchRef, getMainWorktreeRoot, getWorktreeGitInfo, listWorktrees } from "./git";
import { buildMigrationAdapter } from "./migration-factory";
import { notifyDbDown } from "./notifications";
import { connectionStringForDb, createConnector, listDatabases } from "./pg-client";
import { getConfigStore } from "./store";
import { buildTopology, type TopologyDeps } from "./topology";

const POLL_MS = 8000;
/** Slower cadence while Postgres is unreachable, so a down server doesn't churn git + pg. */
const UNREACHABLE_MS = 30_000;

/** Side-effecting collaborators, injected so the scheduling logic can be tested in isolation. */
export interface TopologyServicePorts {
  /** Push an update outward (renderer window broadcast in prod). */
  broadcast(update: TopologyUpdate): void;
  buildGraph(project: ProjectConfig): Promise<TopologyGraph>;
  getInitialActiveProjectId(): string | null;
  getProject(id: string): ProjectConfig | null;
  notifyDown(projectName: string): void;
  /** Schedule `fn` after `ms`; returns a canceller. Real setTimeout in prod, fake in tests. */
  schedule(fn: () => void, ms: number): () => void;
}

export interface TopologyService {
  ensure(projectId: string): Promise<TopologyGraph>;
  getActiveProjectId(): string | null;
  getLatest(): TopologyUpdate | null;
  refreshNow(): void;
  setActiveProject(id: string | null): void;
  start(): void;
  subscribe(fn: (update: TopologyUpdate) => void): () => void;
}

export function createTopologyService(ports: TopologyServicePorts): TopologyService {
  let started = false;
  let activeProjectId: string | null = null;
  let latest: TopologyUpdate | null = null;
  let cancelTimer: (() => void) | null = null;
  let polling = false;
  let queuedImmediate = false;
  let lastPollReachable = true;
  /** The one build currently running, shared so a poll and an ensure() never build twice. */
  let inFlight: { projectId: string; promise: Promise<TopologyGraph> } | null = null;
  /** Per-project last-known reachability, to fire "went down" only on a true→false edge. */
  const lastReachableByProject = new Map<string, boolean>();
  const subscribers = new Set<(update: TopologyUpdate) => void>();

  function emit(update: TopologyUpdate): void {
    for (const fn of subscribers) {
      fn(update);
    }
    ports.broadcast(update);
  }

  function noteReachability(projectId: string, projectName: string, reachable: boolean): void {
    const previous = lastReachableByProject.get(projectId);
    if (previous === true && !reachable) {
      ports.notifyDown(projectName);
    }
    lastReachableByProject.set(projectId, reachable);
  }

  /** Cache the freshly-built graph, fire the down-edge notification, and push to subscribers. */
  function applyGraph(projectId: string, projectName: string, graph: TopologyGraph): void {
    lastPollReachable = graph.reachable;
    latest = { projectId, graph };
    noteReachability(projectId, projectName, graph.reachable);
    emit(latest);
  }

  /**
   * Build the graph for a project, coalescing concurrent callers (a poll and an
   * ensure()) onto one raw build promise — each caller keeps its own post-build
   * handling, including rejection.
   */
  function buildOnce(projectId: string, project: ProjectConfig): Promise<TopologyGraph> {
    if (inFlight?.projectId === projectId) {
      return inFlight.promise;
    }
    const promise = ports.buildGraph(project).finally(() => {
      if (inFlight?.promise === promise) {
        inFlight = null;
      }
    });
    inFlight = { projectId, promise };
    return promise;
  }

  async function pollOnce(): Promise<void> {
    const id = activeProjectId;
    if (!id) {
      return;
    }
    const project = ports.getProject(id);
    if (!project) {
      return;
    }
    try {
      const graph = await buildOnce(id, project);
      // Ignore a result that arrived after the user switched projects.
      if (activeProjectId !== id) {
        return;
      }
      applyGraph(id, project.name, graph);
    } catch (error) {
      // A hard build failure (not the reachable:false path) is treated as "unreachable" so
      // the down-notification + backoff still fire once.
      lastPollReachable = false;
      if (activeProjectId === id) {
        noteReachability(id, project.name, false);
      }
      console.error("topology poll failed:", error instanceof Error ? error.message : error);
    }
  }

  function clearTimer(): void {
    if (cancelTimer) {
      cancelTimer();
      cancelTimer = null;
    }
  }

  function scheduleNext(): void {
    clearTimer();
    // Nothing to poll with no active project — don't re-arm an idle timer; a later
    // setActiveProject()/refreshNow() restarts the cycle.
    if (!activeProjectId) {
      return;
    }
    const delay = lastPollReachable ? POLL_MS : UNREACHABLE_MS;
    cancelTimer = ports.schedule(() => {
      void runCycle();
    }, delay);
  }

  /** Poll now (coalescing concurrent triggers) then schedule the next tick. */
  async function runCycle(): Promise<void> {
    clearTimer();
    if (polling) {
      queuedImmediate = true;
      return;
    }
    polling = true;
    try {
      do {
        queuedImmediate = false;
        await pollOnce();
      } while (queuedImmediate);
    } finally {
      polling = false;
    }
    scheduleNext();
  }

  function setActiveProject(id: string | null): void {
    activeProjectId = id;
    lastPollReachable = true; // reset backoff so a switch polls promptly
    if (latest && latest.projectId !== id) {
      latest = null; // drop a stale cache so getLatest() never returns another project's graph
    }
    if (started) {
      void runCycle();
    }
  }

  async function ensure(projectId: string): Promise<TopologyGraph> {
    // Repoint the single poll at this project WITHOUT kicking a second concurrent cycle;
    // we build once below and the periodic timer continues on its own schedule.
    if (activeProjectId !== projectId) {
      activeProjectId = projectId;
      lastPollReachable = true;
      if (latest && latest.projectId !== projectId) {
        latest = null;
      }
    }
    if (latest && latest.projectId === projectId) {
      return latest.graph;
    }
    const project = ports.getProject(projectId);
    if (!project) {
      throw new Error(`project not found: ${projectId}`);
    }
    const graph = await buildOnce(projectId, project);
    if (activeProjectId === projectId) {
      applyGraph(projectId, project.name, graph);
    }
    return graph;
  }

  return {
    start() {
      if (started) {
        return;
      }
      started = true;
      activeProjectId = ports.getInitialActiveProjectId();
      void runCycle();
    },
    setActiveProject,
    refreshNow() {
      void runCycle();
    },
    ensure,
    getLatest: () => latest,
    getActiveProjectId: () => activeProjectId,
    subscribe(fn) {
      subscribers.add(fn);
      return () => subscribers.delete(fn);
    },
  };
}

/** The exact topology deps the topology:get handler used to construct (8s read timeout). */
function topologyDepsFor(project: ProjectConfig): TopologyDeps {
  const connectionString = project.baseConnectionString;
  const connector = createConnector(connectionString, { queryTimeoutMs: POLL_MS });
  return {
    naming: project.naming,
    adapter: buildMigrationAdapter(project.migration),
    connector,
    listDatabases: () => listDatabases(connector),
    listWorktrees: () => listWorktrees(project.repoDir),
    getMainWorktreeRoot: () => getMainWorktreeRoot(project.repoDir),
    getDefaultBranchRef: (worktreePath) => defaultBranchRef(worktreePath),
    getWorktreeGitInfo: (worktreePath, baseRef) => getWorktreeGitInfo(worktreePath, baseRef),
    connectionStringForDb: (database) => connectionStringForDb(connectionString, database),
  };
}

/** The process-wide instance, wired to the real ports. Module exports delegate to it. */
const defaultService = createTopologyService({
  getProject: (id) => getConfigStore().get(id),
  getInitialActiveProjectId: () => getConfigStore().getLastActiveProjectId(),
  buildGraph: (project) => buildTopology(topologyDepsFor(project)),
  broadcast: (update) => {
    for (const win of BrowserWindow.getAllWindows()) {
      if (!win.isDestroyed()) {
        win.webContents.send(IPC.topologyUpdate, update);
      }
    }
  },
  notifyDown: (projectName) => notifyDbDown(projectName),
  schedule: (fn, ms) => {
    const handle = setTimeout(fn, ms);
    return () => clearTimeout(handle);
  },
});

export const start = (): void => defaultService.start();
export const setActiveProject = (id: string | null): void => defaultService.setActiveProject(id);
export const refreshNow = (): void => defaultService.refreshNow();
export const ensure = (projectId: string): Promise<TopologyGraph> => defaultService.ensure(projectId);
export const getLatest = (): TopologyUpdate | null => defaultService.getLatest();
export const getActiveProjectId = (): string | null => defaultService.getActiveProjectId();
export const subscribe = (fn: (update: TopologyUpdate) => void): (() => void) => defaultService.subscribe(fn);
