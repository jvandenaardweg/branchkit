import { watch as fsWatch } from "node:fs";

import { gitCommonDir, invalidateRepoStateCaches } from "@branchkit/node/git";

/**
 * Watches the ACTIVE project's shared gitdir so the app reacts within ~300ms to git
 * operations the user performs outside it (terminal, IDE, agent): fetch — including a
 * no-op fetch, via FETCH_HEAD's rewrite — checkout, commit, branch create/delete,
 * worktree add/remove. Git hooks can't provide this (no post-fetch hook exists, nothing
 * fires on worktree remove, and installing hooks would mutate the managed repo), so the
 * gitdir's own files are the event source. The topology poll stays underneath as the
 * fallback for everything a gitdir can't show (working-tree dirtiness, DB-side changes)
 * and for platforms/filesystems where watching fails — every error path here degrades
 * to poll-only, never to a crash.
 *
 * Invariants: the watcher only receives fs events — apart from one read-only
 * `git rev-parse --git-common-dir` to locate the gitdir when arming, it never runs git
 * (no lock contention) and never fetches ("never fetch implicitly" holds; it merely OBSERVES the
 * user's fetch). The app's own git activity also lands here; that needs no suppression
 * because refreshNow coalesces concurrent triggers and unchanged graphs never push.
 * Factory-over-ports like topology/fetch-service so debounce and re-arm logic are
 * unit-testable; module exports delegate to a default instance wired to the real ports.
 */
import { getConfigStore } from "./store";
import * as topologyService from "./topology-service";

/** Trailing debounce: one gitdir burst (a fetch touches many refs) → one refresh. */
export const DEBOUNCE_MS = 300;
/** Cap on how long a sustained burst (e.g. a long rebase) can keep deferring the refresh. */
export const MAX_WAIT_MS = 2000;
/** Delay before the single re-arm attempt after a native watcher error. */
export const ERROR_REARM_DELAY_MS = 1000;

/** The one thing the service needs from a live native watcher. */
export interface WatchHandle {
  close(): void;
}

/** Side-effecting collaborators, injected so the debounce/re-arm logic can be tested in isolation. */
export interface GitWatcherPorts {
  /** The project the topology poll currently serves — the only repo worth watching. */
  getActiveProjectId(): string | null;
  /** The project's repoDir (may be a LINKED worktree; never normalized), or null when gone. */
  getRepoDir(projectId: string): string | null;
  /** Targeted git-cache invalidation for one repo (invalidateRepoStateCaches in prod). */
  invalidateCaches(repoDir: string): void;
  /** Rebuild + push the topology; prod wires the refreshNow delegate, which also clears the applied-migrations cache. */
  refreshTopology(): void;
  /** The repo's shared gitdir (gitCommonDir in prod); null when repoDir isn't a repo. */
  resolveCommonDir(repoDir: string): Promise<string | null>;
  /** Schedule `fn` after `ms`; returns a canceller. Real setTimeout in prod, fake in tests. */
  schedule(fn: () => void, ms: number): () => void;
  /** Fires whenever the topology poll repoints (covers both the IPC and the ensure() path). */
  subscribeActiveProject(fn: (id: string | null) => void): () => void;
  /** Start a recursive native watch; `onEvent` per change (filename may be null), `onError` if the watcher dies. May throw. */
  watch(dir: string, onEvent: (filename: string | null) => void, onError: (error: Error) => void): WatchHandle;
}

export interface GitWatcherService {
  /** Re-resolve the active project's gitdir and (re)attach; a no-op when the resolved root is unchanged. */
  rearm(): Promise<void>;
  /** Machine suspended → stop watching (avoids a resume burst); resumed → re-arm. */
  setSuspended(value: boolean): void;
  start(): void;
  stop(): void;
}

/**
 * Is a change at `filename` (relative to the common dir; null = unknown target, where a
 * spurious refresh beats a missed one) worth a topology refresh? A worktree's private
 * files (`worktrees/<name>/…`) share the top-level table after stripping the prefix;
 * bare `worktrees/…` entries (gitdir, locked) stay relevant because worktree add/remove
 * lives there. Ignored everywhere: git's own `*.lock` files, `objects/` (every op
 * writes objects), `logs/` (reflogs shadow ref updates), and `index` — a plain
 * `git status` rewrites it, and refreshing on that would churn git+pg for no graph
 * change.
 */
export function isRelevantGitEvent(filename: string | null): boolean {
  if (filename === null) {
    return true;
  }

  const path = filename.replaceAll("\\", "/"); // win32 reports backslash separators

  if (path.endsWith(".lock")) {
    return false;
  }

  const isWorktreePath = path === "worktrees" || path.startsWith("worktrees/");
  const rel = isWorktreePath ? path.split("/").slice(2).join("/") : path;

  if (rel === "index" || rel === "objects" || rel.startsWith("objects/") || rel === "logs" || rel.startsWith("logs/")) {
    return false;
  }

  if (isWorktreePath) {
    return true;
  }

  return (
    rel === "FETCH_HEAD" || rel === "HEAD" || rel === "ORIG_HEAD" || rel === "packed-refs" || rel === "refs" || rel.startsWith("refs/")
  );
}

export function createGitWatcherService(ports: GitWatcherPorts): GitWatcherService {
  let started = false;
  let suspended = false;
  /** Bumped by every rearm/stop/suspend so a slower in-flight rearm abandons itself. */
  let generation = 0;
  let handle: WatchHandle | null = null;
  let watchedRoot: string | null = null;
  let watchedRepoDir: string | null = null;
  let unsubscribe: (() => void) | null = null;
  let cancelDebounce: (() => void) | null = null;
  let cancelMaxWait: (() => void) | null = null;
  let cancelErrorRetry: (() => void) | null = null;

  function cancelTimers(): void {
    cancelDebounce?.();
    cancelDebounce = null;
    cancelMaxWait?.();
    cancelMaxWait = null;
    cancelErrorRetry?.();
    cancelErrorRetry = null;
  }

  function detach(): void {
    cancelTimers();
    handle?.close();
    handle = null;
    watchedRoot = null;
    watchedRepoDir = null;
  }

  function flush(): void {
    cancelTimers();
    const repoDir = watchedRepoDir;

    if (repoDir === null) {
      return;
    }

    // Order matters: the rebuild must not read the caches the event just stale-dated.
    ports.invalidateCaches(repoDir);
    ports.refreshTopology();
  }

  function onEvent(filename: string | null): void {
    if (!isRelevantGitEvent(filename)) {
      return;
    }

    cancelDebounce?.();
    cancelDebounce = ports.schedule(flush, DEBOUNCE_MS);
    cancelMaxWait ??= ports.schedule(flush, MAX_WAIT_MS);
  }

  function onError(error: Error): void {
    // Native watcher died (root removed, fd loss). One delayed re-arm attempt — the
    // repo may have been replaced — then poll-only until the next external trigger.
    console.error("git watcher error:", error.message);
    detach();

    cancelErrorRetry = ports.schedule(() => {
      cancelErrorRetry = null;
      void rearm();
    }, ERROR_REARM_DELAY_MS);
  }

  async function rearm(): Promise<void> {
    if (!started) {
      return;
    }

    const gen = ++generation;
    const id = suspended ? null : ports.getActiveProjectId();
    const repoDir = id === null ? null : ports.getRepoDir(id);
    const root = repoDir === null ? null : await ports.resolveCommonDir(repoDir);

    if (gen !== generation) {
      return; // superseded by a newer rearm/stop/suspend while resolving
    }

    if (root !== null && root === watchedRoot && handle !== null) {
      watchedRepoDir = repoDir; // same gitdir (e.g. a settings save): keep the live watcher

      return;
    }

    detach();

    if (root === null || repoDir === null) {
      return; // no active project / not a repo → poll-only
    }

    try {
      handle = ports.watch(root, onEvent, onError);
      watchedRoot = root;
      watchedRepoDir = repoDir;
    } catch (error) {
      // e.g. EMFILE, permissions — degrade to poll-only; a later trigger retries.
      console.error("git watcher unavailable:", error instanceof Error ? error.message : error);
    }
  }

  return {
    start() {
      if (started) {
        return;
      }

      started = true;

      unsubscribe = ports.subscribeActiveProject(() => {
        void rearm();
      });

      // Topology's start() notify has already fired by the time we start — arm from
      // the current state instead of depending on startup ordering.
      void rearm();
    },
    stop() {
      started = false;
      generation += 1;
      unsubscribe?.();
      unsubscribe = null;
      detach();
    },
    setSuspended(value) {
      if (value === suspended) {
        return;
      }

      suspended = value;
      generation += 1;

      if (!started) {
        return;
      }

      if (value) {
        detach();
      } else {
        void rearm();
      }
    },
    rearm,
  };
}

/** The process-wide instance, wired to the real ports. Module exports delegate to it. */
const defaultService = createGitWatcherService({
  getActiveProjectId: () => topologyService.getActiveProjectId(),
  // Summaries, not get(): a path lookup must not decrypt the connection secret.
  getRepoDir: (id) =>
    getConfigStore()
      .list()
      .find((p) => p.id === id)?.repoDir ?? null,
  invalidateCaches: (repoDir) => invalidateRepoStateCaches(repoDir),
  refreshTopology: () => topologyService.refreshNow(),
  resolveCommonDir: (repoDir) => gitCommonDir(repoDir),
  schedule: (fn, ms) => {
    const handle = setTimeout(fn, ms);

    return () => clearTimeout(handle);
  },
  subscribeActiveProject: (fn) => topologyService.subscribeActiveProject(fn),
  watch: (dir, onEvent, onError) => {
    // recursive: native on darwin/win32 and supported on linux since node 20 (Electron 43 ships node 24+).
    const watcher = fsWatch(dir, { recursive: true }, (_eventType, filename) => onEvent(typeof filename === "string" ? filename : null));

    watcher.on("error", onError);

    return { close: () => watcher.close() };
  },
});

export const start = (): void => defaultService.start();
export const stop = (): void => defaultService.stop();
export const setSuspended = (value: boolean): void => defaultService.setSuspended(value);
export const rearm = (): Promise<void> => defaultService.rearm();
