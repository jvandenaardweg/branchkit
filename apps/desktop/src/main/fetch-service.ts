import { fetchOrigin, originRemoteUrl } from "@branchkit/node/git";

/**
 * The opt-in background `git fetch origin` loop. One dedicated timer (fixed ~15 min,
 * decoupled from the topology poll) covering EVERY project with `autoFetchOrigin`
 * enabled, fetching once on service start. Failures are quiet by design: each attempt
 * (success or failure) is recorded in the origin-fetch registry, which
 * topology-service merges into every pushed graph — no popups, no notifications.
 *
 * Deliberately does NOT check actionService.isBusy(): `git fetch` never takes
 * `.git/index.lock` and cannot conflict with DB actions (for the same reason the
 * manual Fetch now action is exempt from action-service's per-project mutex).
 * Factory-over-ports like
 * topology-service so the scheduling is unit-testable with a fake clock; module
 * exports delegate to a default instance wired to the real git/store/registry ports.
 */
import type { OriginFetchAttempt, ProjectSummary } from "../shared/domain";
import { originFetchAttempts } from "./origin-fetch-state";
import { getConfigStore } from "./store";
import * as topologyService from "./topology-service";

export const FETCH_INTERVAL_MS = 15 * 60_000;
/** Bounds a hung fetch (e.g. an unreachable host under a user-configured ssh command). */
export const FETCH_TIMEOUT_MS = 120_000;

/** Side-effecting collaborators, injected so the scheduling logic can be tested in isolation. */
export interface FetchServicePorts {
  /** The node fetchOrigin helper, pre-bound non-interactive + timed out in prod. */
  fetchOrigin(repoDir: string): Promise<void>;
  hasOriginRemote(repoDir: string): Promise<boolean>;
  /** Re-read per cycle (lazily), so projects:update flips are picked up without replumbing. */
  listProjects(): ProjectSummary[];
  now(): number;
  recordAttempt(projectId: string, attempt: OriginFetchAttempt): void;
  /** Rebuild + push the topology so fresh refs surface promptly after a fetch. */
  refreshTopology(): void;
  /** Schedule `fn` after `ms`; returns a canceller. Real setTimeout in prod, fake in tests. */
  schedule(fn: () => void, ms: number): () => void;
}

export interface FetchService {
  /** Fetch one project now (the manual Fetch now action): records the attempt, rethrows failures. */
  fetchOriginForProject(projectId: string, repoDir: string): Promise<void>;
  /** Run a cycle immediately (coalescing concurrent triggers), e.g. when the toggle flips on. */
  runNow(): Promise<void>;
  start(): void;
  stop(): void;
}

export function createFetchService(ports: FetchServicePorts): FetchService {
  let started = false;
  let cancelTimer: (() => void) | null = null;
  let running = false;
  let queued = false;

  async function fetchAndRecord(projectId: string, repoDir: string): Promise<void> {
    try {
      await ports.fetchOrigin(repoDir);
      ports.recordAttempt(projectId, { at: ports.now(), error: null, ok: true });
    } catch (error) {
      ports.recordAttempt(projectId, { at: ports.now(), error: error instanceof Error ? error.message : String(error), ok: false });
      throw error;
    }
  }

  /** Fetch every opted-in project, sequentially; never throws, never notifies. */
  async function cycleOnce(): Promise<void> {
    let attempts = 0;
    for (const project of ports.listProjects()) {
      if (!project.autoFetchOrigin) {
        continue;
      }
      // No origin remote → nothing to fetch; skip without recording (not a failure).
      if (!(await ports.hasOriginRemote(project.repoDir).catch(() => false))) {
        continue;
      }
      attempts += 1;
      await fetchAndRecord(project.id, project.repoDir).catch(() => {});
    }
    if (attempts > 0) {
      ports.refreshTopology();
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
    if (!started) {
      return;
    }
    // Re-armed only after a cycle completes, so slow fetches never overlap. After a
    // machine sleep the timer simply fires late on wake — acceptable for freshness.
    cancelTimer = ports.schedule(() => {
      void runNow();
    }, FETCH_INTERVAL_MS);
  }

  async function runNow(): Promise<void> {
    clearTimer();
    if (running) {
      queued = true;
      return;
    }
    running = true;
    try {
      do {
        queued = false;
        await cycleOnce();
      } while (queued);
    } finally {
      running = false;
    }
    scheduleNext();
  }

  return {
    start() {
      if (started) {
        return;
      }
      started = true;
      void runNow();
    },
    stop() {
      started = false;
      clearTimer();
    },
    runNow,
    fetchOriginForProject: fetchAndRecord,
  };
}

/** The process-wide instance, wired to the real ports. Module exports delegate to it. */
const defaultService = createFetchService({
  fetchOrigin: (repoDir) => fetchOrigin(repoDir, { nonInteractive: true, timeoutMs: FETCH_TIMEOUT_MS }),
  hasOriginRemote: async (repoDir) => (await originRemoteUrl(repoDir)) !== null,
  listProjects: () => getConfigStore().list(),
  now: () => Date.now(),
  recordAttempt: (projectId, attempt) => originFetchAttempts.record(projectId, attempt),
  refreshTopology: () => topologyService.refreshNow(),
  schedule: (fn, ms) => {
    const handle = setTimeout(fn, ms);
    return () => clearTimeout(handle);
  },
});

export const start = (): void => defaultService.start();
export const stop = (): void => defaultService.stop();
export const runNow = (): Promise<void> => defaultService.runNow();
export const fetchOriginForProject = (projectId: string, repoDir: string): Promise<void> =>
  defaultService.fetchOriginForProject(projectId, repoDir);
