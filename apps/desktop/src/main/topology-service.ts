import type { MigrationAdapter } from "@branchkit/core/adapters/adapter";
import { defaultBranchRef, getWorktreeGitInfo, lastFetchAt, listTreeDirectories, readTreeFile } from "@branchkit/node/git";
import { leftOverDbs } from "@branchkit/node/left-over";
import { buildMigrationAdapter } from "@branchkit/node/migration-factory";
import { resolveMainBranch } from "@branchkit/node/origin-migrations";
import { connectionStringForDb, createPooledConnector, type DisposableConnector, listDatabases } from "@branchkit/node/pg-client";
import { listLocalBranches, listWorktreesWithTokens } from "@branchkit/node/worktree-link";
import { seenFromClone } from "@branchkit/node/worktree-records";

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
import { IPC, type TopologyUpdate } from "../shared/api";
import type { OriginFetchAttempt, ProjectConfig, SnapshotRunState, TopologyGraph } from "../shared/domain";
import { cachedListApplied, clearAppliedMigrationsCache } from "./applied-migrations-cache";
import { broadcastToWindows } from "./broadcast";
import { notifyDbDown } from "./notifications";
import { originFetchAttempts } from "./origin-fetch-state";
import { snapshotRuns } from "./snapshot-run-state";
import { getConfigStore } from "./store";
import { buildTopology, type TopologyDeps } from "./topology";

/** Read timeout for topology catalog queries — fixed, independent of the configurable poll cadence. */
const QUERY_TIMEOUT_MS = 8000;
/** Floor for the cadence while Postgres is unreachable, so a down server doesn't churn git + pg. */
const UNREACHABLE_MS = 30_000;
/** Floor for the cadence while no window is visible, so a closed/hidden menu-bar app doesn't churn
 * git + pg every few seconds. Same value as UNREACHABLE_MS today but kept distinct for intent. */
const BACKGROUND_MS = 30_000;

/** Side-effecting collaborators, injected so the scheduling logic can be tested in isolation. */
export interface TopologyServicePorts {
  /** Push an update outward (renderer window broadcast in prod). */
  broadcast(update: TopologyUpdate): void;
  buildGraph(project: ProjectConfig): Promise<TopologyGraph>;
  /** Last app-run origin-fetch attempt to merge into every built graph (the fetch registry in prod). */
  getFetchAttempt(projectId: string): OriginFetchAttempt | null;
  getInitialActiveProjectId(): string | null;
  /** The configured foreground poll cadence in ms (Settings → General), re-read on every re-arm. */
  getPollIntervalMs(): number;
  getProject(id: string): ProjectConfig | null;
  /** Live snapshot-rebuild state to merge into every built graph (the run registry in prod). */
  getSnapshotState(projectId: string): SnapshotRunState | null;
  notifyDown(projectName: string): void;
  /** Schedule `fn` after `ms`; returns a canceller. Real setTimeout in prod, fake in tests. */
  schedule(fn: () => void, ms: number): () => void;
}

interface TopologyService {
  /** The project's graph (cached when warm) — and repoints the single poll at it, so it stays watched. */
  getAndWatch(projectId: string): Promise<TopologyGraph>;
  getActiveProjectId(): string | null;
  getLatest(): TopologyUpdate | null;
  refreshNow(): void;
  setActiveProject(id: string | null): void;
  /** A window is visible → poll at the configured cadence; no window visible → background cadence. */
  setForeground(value: boolean): void;
  /** Machine suspended → stop polling entirely; resumed → poll immediately and re-arm. */
  setSuspended(value: boolean): void;
  start(): void;
  subscribe(fn: (update: TopologyUpdate) => void): () => void;
  /** Fires with the new id whenever the single poll repoints (start(), setActiveProject, getAndWatch()). */
  subscribeActiveProject(fn: (id: string | null) => void): () => void;
}

/**
 * Deep equality via JSON round-trip. Deterministic because `buildTopology` constructs
 * every object as a literal in a fixed key order (`meta` follows the stored comment
 * string, and a changed key order there IS a real change worth pushing). Revisit if
 * externally-ordered objects are ever merged into the graph.
 */
function graphsEqual(a: TopologyGraph, b: TopologyGraph): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

export function createTopologyService(ports: TopologyServicePorts): TopologyService {
  let started = false;
  let activeProjectId: string | null = null;
  let latest: TopologyUpdate | null = null;
  let cancelTimer: (() => void) | null = null;
  let polling = false;
  let queuedImmediate = false;
  let lastPollReachable = true;
  /** A window is currently visible — poll at the fast cadence. False → background cadence. */
  let foreground = true;
  /** Machine is asleep — pause polling entirely until resume. */
  let suspended = false;
  /** The one build currently running, shared so a poll and a getAndWatch() never build twice. */
  let inFlight: { projectId: string; promise: Promise<TopologyGraph> } | null = null;
  /** Per-project last-known reachability, to fire "went down" only on a true→false edge. */
  const lastReachableByProject = new Map<string, boolean>();
  const subscribers = new Set<(update: TopologyUpdate) => void>();
  const activeProjectSubscribers = new Set<(id: string | null) => void>();

  function emit(update: TopologyUpdate): void {
    for (const fn of subscribers) {
      fn(update);
    }

    ports.broadcast(update);
  }

  function notifyActiveProject(): void {
    for (const fn of activeProjectSubscribers) {
      fn(activeProjectId);
    }
  }

  function noteReachability(projectId: string, projectName: string, reachable: boolean): void {
    const previous = lastReachableByProject.get(projectId);

    if (previous === true && !reachable) {
      ports.notifyDown(projectName);
    }

    lastReachableByProject.set(projectId, reachable);
  }

  /**
   * Cache the freshly-built graph, fire the down-edge notification, and push to
   * subscribers — but only emit when the graph actually changed, so an idle 8s poll
   * doesn't re-render the window and rebuild the tray menu for identical data.
   * `latest` still refreshes on every successful build (keeps getAndWatch()'s cache warm
   * and `builtAt` honest) and reachability is noted unconditionally (the down-edge
   * detector must see every sample); only the emit is gated.
   */
  function applyGraph(projectId: string, projectName: string, graph: TopologyGraph): void {
    lastPollReachable = graph.reachable;
    const changed = !latest || latest.projectId !== projectId || !graphsEqual(latest.graph, graph);

    latest = { builtAt: Date.now(), graph, projectId };
    noteReachability(projectId, projectName, graph.reachable);

    if (changed) {
      emit(latest);
    }
  }

  /**
   * Merge the live main-process state — snapshot-rebuild run + last origin-fetch
   * attempt — into a freshly built graph. Read at merge time (not build time) so the
   * state is as current as possible; a fixed literal key order keeps graphsEqual's
   * JSON compare deterministic.
   */
  function withLiveState(projectId: string, graph: TopologyGraph): TopologyGraph {
    return { ...graph, snapshotState: ports.getSnapshotState(projectId) ?? null, originFetch: ports.getFetchAttempt(projectId) ?? null };
  }

  /**
   * Build the graph for a project, coalescing concurrent callers (a poll and an
   * getAndWatch()) onto one raw build promise — each caller keeps its own post-build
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
      const graph = withLiveState(id, await buildOnce(id, project));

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
    if (!cancelTimer) {
      return;
    }

    cancelTimer();
    cancelTimer = null;
  }

  function scheduleNext(): void {
    clearTimer();

    // Nothing to poll with no active project, and no timer at all while suspended — a later
    // setActiveProject()/refreshNow()/setSuspended(false) restarts the cycle.
    if (!activeProjectId || suspended) {
      return;
    }

    // Background/unreachable are floors, so a cadence slower than the floor stays user-chosen.
    const pollMs = ports.getPollIntervalMs();
    const delay = lastPollReachable ? (foreground ? pollMs : Math.max(pollMs, BACKGROUND_MS)) : Math.max(pollMs, UNREACHABLE_MS);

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

  /** Point the single poll at a different project (callers skip same-id echoes). */
  function repoint(id: string | null): void {
    activeProjectId = id;
    notifyActiveProject();
    lastPollReachable = true; // reset backoff so a switch polls promptly

    if (latest && latest.projectId !== id) {
      latest = null; // drop a stale cache so getLatest() never returns another project's graph
    }
  }

  function setActiveProject(id: string | null): void {
    // Same-id echoes (the renderer's launch seed, a tray switch bouncing back through the
    // window) must not rebuild or reset the backoff — keep `latest` warm and do nothing.
    if (id === activeProjectId) {
      return;
    }

    repoint(id);

    if (started) {
      void runCycle();
    }
  }

  /**
   * Window visibility gate. Becoming visible polls immediately and re-arms at the configured
   * cadence; becoming hidden re-arms the pending tick at the background cadence. Guarded so
   * repeated show/hide events don't spam polls, and inert until start() / while suspended.
   */
  function setForeground(value: boolean): void {
    if (value === foreground) {
      return;
    }

    foreground = value;

    if (!started || suspended) {
      return;
    }

    if (value) {
      void runCycle(); // became visible: immediate fresh poll + fast re-arm
    } else {
      scheduleNext(); // hidden: re-arm the pending tick at background cadence
    }
  }

  /**
   * Power gate. Suspending stops polling entirely; resuming polls immediately and re-arms.
   * Guarded so duplicate power events don't spam polls, and inert until start().
   */
  function setSuspended(value: boolean): void {
    if (value === suspended) {
      return;
    }

    suspended = value;

    if (!started) {
      return;
    }

    if (value) {
      clearTimer(); // asleep: stop polling entirely
    } else {
      void runCycle(); // resumed: immediate fresh poll + re-arm
    }
  }

  async function getAndWatch(projectId: string): Promise<TopologyGraph> {
    // Repoint the single poll at this project WITHOUT kicking a second concurrent cycle;
    // we build once below and the periodic timer continues on its own schedule.
    if (activeProjectId !== projectId) {
      repoint(projectId);
    }

    if (latest && latest.projectId === projectId) {
      return latest.graph;
    }

    const project = ports.getProject(projectId);

    if (!project) {
      throw new Error(`project not found: ${projectId}`);
    }

    // getAndWatch() returns graphs directly to topology:get, so the merge must happen here
    // too — not only in the poll path — or a fresh mount would miss the pending state.
    const graph = withLiveState(projectId, await buildOnce(projectId, project));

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
      notifyActiveProject();
      void runCycle();
    },
    setActiveProject,
    setForeground,
    setSuspended,
    refreshNow() {
      void runCycle();
    },
    getAndWatch,
    getLatest: () => latest,
    getActiveProjectId: () => activeProjectId,
    subscribe(fn) {
      subscribers.add(fn);

      return () => subscribers.delete(fn);
    },
    subscribeActiveProject(fn) {
      activeProjectSubscribers.add(fn);

      return () => activeProjectSubscribers.delete(fn);
    },
  };
}

/**
 * Single-entry cache for the poll's pooled connector, keyed by connection string ONLY —
 * deliberately not caching whole TopologyDeps: naming/migration settings can change
 * via projects:update without the connection string changing, and a whole-deps cache
 * would serve a stale adapter until restart. On swap the old pool is end()ed.
 */
let cachedConnector: { connectionString: string; connector: DisposableConnector } | null = null;

function connectorFor(connectionString: string): DisposableConnector {
  if (cachedConnector?.connectionString !== connectionString) {
    void cachedConnector?.connector.end().catch(() => {});
    cachedConnector = { connectionString, connector: createPooledConnector(connectionString, { queryTimeoutMs: QUERY_TIMEOUT_MS }) };
  }

  return cachedConnector.connector;
}

/**
 * Wrap the POLL's adapter so applied-migration reads ride the 30s TTL cache —
 * every other consumer (promote guards, migration-diff, CLI) builds its own
 * uncached adapter and always reads live. Explicit member delegation: adapters
 * are class instances, so an object spread would drop prototype methods.
 * Exported for tests.
 */
export function withCachedApplied(adapter: MigrationAdapter, connectionString: string): MigrationAdapter {
  return {
    guardsPromote: adapter.guardsPromote,
    migrateCommand: adapter.migrateCommand,
    migrationsRelativePath: adapter.migrationsRelativePath,
    listAppliedMigrations: (connector, dbName, journalDirs) =>
      cachedListApplied(`${connectionString}\0${dbName}\0${(journalDirs ?? []).join(",")}`, () =>
        adapter.listAppliedMigrations(connector, dbName, journalDirs)
      ),
    listMigrationsOnRef: (reader, repoDir, ref) => adapter.listMigrationsOnRef(reader, repoDir, ref),
    lacksUpgrade: async (repoDir, on) => (await adapter.lacksUpgrade?.(repoDir, on)) ?? false,
    listUpgrades: (connector, dbName) =>
      cachedListApplied(`${connectionString}\0${dbName}\0upgrades`, async () =>
        adapter.listUpgrades ? adapter.listUpgrades(connector, dbName) : []
      ),
    listOnDiskMigrations: (worktreeDir, nameDir) => adapter.listOnDiskMigrations(worktreeDir, nameDir),
    hasMigrationsSource: (worktreeDir) => adapter.hasMigrationsSource(worktreeDir),
    migrationsDir: (worktreeDir) => adapter.migrationsDir(worktreeDir),
    readMigrationSql: (worktreeDir, name) => adapter.readMigrationSql(worktreeDir, name),
  };
}

/** The poll's topology deps for a project (pooled connector with an 8s read timeout, cached applied-migration reads). */
function topologyDepsFor(project: ProjectConfig): TopologyDeps {
  const connectionString = project.baseConnectionString;
  const connector = connectorFor(connectionString);
  const adapter = withCachedApplied(buildMigrationAdapter(project.migration, connectionString), connectionString);

  return {
    naming: project.naming,
    adapter,
    connector,
    listDatabases: () => listDatabases(connector, project.naming),
    listWorktrees: () => listWorktreesWithTokens(project.repoDir),
    leftOver: (dbs) => leftOverDbs(project.repoDir, project.naming, dbs),
    listLocalBranches: () => listLocalBranches(project.repoDir),
    seenFromClone: (dbs) => seenFromClone(dbs, project.repoDir),
    getDefaultBranchRef: (worktreePath) => defaultBranchRef(worktreePath),
    getLastFetchAt: (repoDir) => lastFetchAt(repoDir),
    getMainBranch: (mainWorktreePath) => resolveMainBranch(adapter, mainWorktreePath),
    getWorktreeGitInfo: (worktreePath, baseRef) => getWorktreeGitInfo(worktreePath, baseRef),
    connectionStringForDb: (database) => connectionStringForDb(connectionString, database),
    listTreeDirectories: (repoDir, ref, treePath) => listTreeDirectories(repoDir, ref, treePath),
    readTreeFile: (repoDir, ref, filePath) => readTreeFile(repoDir, ref, filePath),
  };
}

/** The process-wide instance, wired to the real ports. Module exports delegate to it. */
const defaultService = createTopologyService({
  getProject: (id) => getConfigStore().get(id),
  getInitialActiveProjectId: () => getConfigStore().getLastActiveProjectId(),
  getPollIntervalMs: () => getConfigStore().getRefreshIntervalMs(),
  buildGraph: (project) => buildTopology(topologyDepsFor(project)),
  getSnapshotState: (projectId) => snapshotRuns.get(projectId),
  getFetchAttempt: (projectId) => originFetchAttempts.get(projectId),
  broadcast: (update) => broadcastToWindows(IPC.topologyUpdate, update),
  notifyDown: (projectName) => notifyDbDown(projectName),
  schedule: (fn, ms) => {
    const handle = setTimeout(fn, ms);

    return () => clearTimeout(handle);
  },
});

export const start = (): void => defaultService.start();
export const setActiveProject = (id: string | null): void => defaultService.setActiveProject(id);
export const setForeground = (value: boolean): void => defaultService.setForeground(value);
export const setSuspended = (value: boolean): void => defaultService.setSuspended(value);

export const refreshNow = (): void => {
  // An explicit refresh (Refresh button, action start/finish) must requery every
  // DB's applied migrations, not serve the poll's 30s-TTL cache.
  clearAppliedMigrationsCache();
  defaultService.refreshNow();
};

export const getAndWatch = (projectId: string): Promise<TopologyGraph> => defaultService.getAndWatch(projectId);
export const getLatest = (): TopologyUpdate | null => defaultService.getLatest();
export const getActiveProjectId = (): string | null => defaultService.getActiveProjectId();
export const subscribe = (fn: (update: TopologyUpdate) => void): (() => void) => defaultService.subscribe(fn);
export const subscribeActiveProject = (fn: (id: string | null) => void): (() => void) => defaultService.subscribeActiveProject(fn);
