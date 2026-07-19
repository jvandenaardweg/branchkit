import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { ProjectSummary } from "../shared/domain";

// Exercises the DEFAULT module instance (the real ports wired into defaultService and
// the module-level export delegates) — the fake-port suite in git-watcher-service.test.ts
// covers the debounce/re-arm logic itself. node:fs and the side-effecting collaborators
// (git, store, topology-service) are module-mocked; the real setTimeout wiring runs
// under fake timers.
const H = vi.hoisted(() => {
  const watchers = [] as Array<{
    close: ReturnType<typeof vi.fn>;
    dir: string;
    errorListeners: Array<(e: Error) => void>;
    listener: (eventType: string, filename: string | null) => void;
    options: unknown;
  }>;
  return {
    watchers,
    watch: vi.fn((dir: string, options: unknown, listener: (eventType: string, filename: string | null) => void) => {
      const watcher = {
        close: vi.fn(),
        dir,
        errorListeners: [] as Array<(e: Error) => void>,
        listener,
        options,
        on: (event: string, fn: (e: Error) => void) => {
          if (event === "error") {
            watcher.errorListeners.push(fn);
          }
        },
      };
      watchers.push(watcher);
      return watcher;
    }),
    gitCommonDir: vi.fn(async (repoDir: string): Promise<string | null> => `${repoDir}/.git`),
    invalidateRepoStateCaches: vi.fn(),
    refreshNow: vi.fn(),
    getActiveProjectId: vi.fn((): string | null => "p1"),
    activeProjectSubscriber: null as ((id: string | null) => void) | null,
    projects: [] as ProjectSummary[],
  };
});

vi.mock("node:fs", () => ({ watch: H.watch }));
vi.mock("@branchkit/node/git", () => ({ gitCommonDir: H.gitCommonDir, invalidateRepoStateCaches: H.invalidateRepoStateCaches }));
vi.mock("./store", () => ({ getConfigStore: () => ({ list: () => H.projects }) }));
vi.mock("./topology-service", () => ({
  getActiveProjectId: H.getActiveProjectId,
  refreshNow: H.refreshNow,
  subscribeActiveProject: (fn: (id: string | null) => void) => {
    H.activeProjectSubscriber = fn;
    return () => {
      H.activeProjectSubscriber = null;
    };
  },
}));

const gitWatcher = await import("./git-watcher-service");

function project(id: string): ProjectSummary {
  return { id, repoDir: `/repo-${id}` } as unknown as ProjectSummary;
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers();
  H.watchers.length = 0;
  H.projects = [project("p1"), project("p2")];
  H.getActiveProjectId.mockReturnValue("p1");
});

afterEach(() => {
  gitWatcher.stop();
  vi.useRealTimers();
});

describe("git-watcher-service default instance", () => {
  it("start() resolves the common dir via gitCommonDir and opens a recursive fs.watch on it", async () => {
    gitWatcher.start();
    await vi.advanceTimersByTimeAsync(0);

    expect(H.gitCommonDir).toHaveBeenCalledWith("/repo-p1");
    expect(H.watch).toHaveBeenCalledTimes(1);
    expect(H.watchers[0].dir).toBe("/repo-p1/.git");
    expect(H.watchers[0].options).toEqual({ recursive: true });
  });

  it("a relevant event invalidates the repo's caches then refreshes, once per debounce window; index events do nothing", async () => {
    gitWatcher.start();
    await vi.advanceTimersByTimeAsync(0);

    H.watchers[0].listener("change", "FETCH_HEAD");
    H.watchers[0].listener("rename", "refs/remotes/origin/main");
    await vi.advanceTimersByTimeAsync(gitWatcher.DEBOUNCE_MS);

    expect(H.invalidateRepoStateCaches).toHaveBeenCalledExactlyOnceWith("/repo-p1");
    expect(H.refreshNow).toHaveBeenCalledTimes(1);
    expect(H.invalidateRepoStateCaches.mock.invocationCallOrder[0]).toBeLessThan(H.refreshNow.mock.invocationCallOrder[0]);

    H.watchers[0].listener("change", "index");
    await vi.advanceTimersByTimeAsync(gitWatcher.MAX_WAIT_MS);
    expect(H.refreshNow).toHaveBeenCalledTimes(1);
  });

  it("the active-project subscription re-wires the watch onto the new project's gitdir", async () => {
    gitWatcher.start();
    await vi.advanceTimersByTimeAsync(0);

    H.getActiveProjectId.mockReturnValue("p2");
    H.activeProjectSubscriber?.("p2");
    await vi.advanceTimersByTimeAsync(0);

    expect(H.watchers[0].close).toHaveBeenCalled();
    expect(H.watchers[1].dir).toBe("/repo-p2/.git");
  });

  it("stop() closes the watcher and cancels a pending debounce", async () => {
    gitWatcher.start();
    await vi.advanceTimersByTimeAsync(0);
    H.watchers[0].listener("change", "HEAD");

    gitWatcher.stop();
    await vi.advanceTimersByTimeAsync(gitWatcher.MAX_WAIT_MS);

    expect(H.watchers[0].close).toHaveBeenCalled();
    expect(H.refreshNow).not.toHaveBeenCalled();
  });
});
