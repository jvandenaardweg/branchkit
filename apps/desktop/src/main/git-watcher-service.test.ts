import { describe, expect, it, vi } from "vitest";

import {
  createGitWatcherService,
  DEBOUNCE_MS,
  ERROR_REARM_DELAY_MS,
  type GitWatcherPorts,
  isRelevantGitEvent,
  MAX_WAIT_MS,
} from "./git-watcher-service";

// Every port is injected below; mock the default instance's collaborators so the module
// can load without an installed Electron binary (./store pulls in electron-store).
vi.mock("./store", () => ({ getConfigStore: () => ({}) }));
vi.mock("./topology-service", () => ({
  getActiveProjectId: () => null,
  refreshNow: () => {},
  subscribeActiveProject: () => () => {},
}));

const flushMicro = (): Promise<void> => new Promise((r) => setImmediate(r));

interface FakeTimer {
  cancelled: boolean;
  fired: boolean;
  fn: () => void;
  ms: number;
}

function makeService(overrides: Partial<GitWatcherPorts> = {}) {
  const state = {
    timers: [] as FakeTimer[],
    watches: [] as Array<{ closed: boolean; dir: string; onError: (e: Error) => void; onEvent: (f: string | null) => void }>,
    /** Interleaved "invalidate:<repoDir>" / "refresh" entries, for ordering asserts. */
    log: [] as string[],
  };
  let activeId: string | null = "p1";
  let subscriber: ((id: string | null) => void) | null = null;
  const ports: GitWatcherPorts = {
    getActiveProjectId: () => activeId,
    getRepoDir: (id) => `/repo-${id}`,
    invalidateCaches: (repoDir) => state.log.push(`invalidate:${repoDir}`),
    refreshTopology: () => state.log.push("refresh"),
    resolveCommonDir: (repoDir) => Promise.resolve(`${repoDir}/.git`),
    schedule: (fn, ms) => {
      const timer: FakeTimer = { cancelled: false, fired: false, fn, ms };
      state.timers.push(timer);
      return () => {
        timer.cancelled = true;
      };
    },
    subscribeActiveProject: (fn) => {
      subscriber = fn;
      return () => {
        subscriber = null;
      };
    },
    watch: (dir, onEvent, onError) => {
      const w = { closed: false, dir, onError, onEvent };
      state.watches.push(w);
      return {
        close: () => {
          w.closed = true;
        },
      };
    },
    ...overrides,
  };
  const svc = createGitWatcherService(ports);
  return {
    svc,
    state,
    liveTimers: (ms?: number) => state.timers.filter((t) => !t.cancelled && !t.fired && (ms === undefined || t.ms === ms)),
    // Fire the single live timer with this delay (asserting there is exactly one).
    fire: (ms: number) => {
      const live = state.timers.filter((t) => !t.cancelled && !t.fired && t.ms === ms);
      expect(live).toHaveLength(1);
      live[0].fired = true;
      live[0].fn();
    },
    lastWatch: () => state.watches[state.watches.length - 1],
    setActive: async (id: string | null) => {
      activeId = id;
      subscriber?.(id);
      await flushMicro();
    },
    hasSubscriber: () => subscriber !== null,
    invokeSubscriber: (id: string | null) => subscriber?.(id),
  };
}

describe("isRelevantGitEvent", () => {
  it.each([
    null,
    "FETCH_HEAD",
    "HEAD",
    "ORIG_HEAD",
    "packed-refs",
    "refs",
    "refs/remotes/origin/main",
    "refs/heads/feature",
    "worktrees",
    "worktrees/foo",
    "worktrees/foo/HEAD",
    "worktrees/foo/gitdir",
    String.raw`refs\heads\main`, // win32 separators
  ])("treats %s as relevant", (filename) => {
    expect(isRelevantGitEvent(filename)).toBe(true);
  });

  it.each([
    "index",
    "worktrees/foo/index",
    "objects",
    "objects/ab/cdef1234",
    "logs",
    "logs/HEAD",
    "worktrees/foo/logs/HEAD",
    "HEAD.lock",
    "index.lock",
    "refs/heads/main.lock",
    "packed-refs.lock",
    "worktrees/foo/index.lock",
    "COMMIT_EDITMSG",
    "config",
  ])("ignores %s", (filename) => {
    expect(isRelevantGitEvent(filename)).toBe(false);
  });
});

describe("git-watcher-service", () => {
  it("arms a watch on the active project's common dir at start", async () => {
    const h = makeService();
    h.svc.start();
    await flushMicro();

    expect(h.state.watches).toHaveLength(1);
    expect(h.lastWatch().dir).toBe("/repo-p1/.git");
  });

  it("arms nothing when there is no active project", async () => {
    const h = makeService({ getActiveProjectId: () => null });
    h.svc.start();
    await flushMicro();

    expect(h.state.watches).toHaveLength(0);
  });

  it("coalesces an event burst into one invalidate-then-refresh flush", async () => {
    const h = makeService();
    h.svc.start();
    await flushMicro();

    h.lastWatch().onEvent("refs/remotes/origin/main");
    h.lastWatch().onEvent("FETCH_HEAD");
    h.lastWatch().onEvent("packed-refs");
    // One live debounce (earlier ones cancelled) + one max-wait.
    expect(h.liveTimers(DEBOUNCE_MS)).toHaveLength(1);
    expect(h.liveTimers(MAX_WAIT_MS)).toHaveLength(1);

    h.fire(DEBOUNCE_MS);
    expect(h.state.log).toEqual(["invalidate:/repo-p1", "refresh"]);
    expect(h.liveTimers()).toHaveLength(0); // flush cancelled the max-wait too
  });

  it("max-wait fires the flush under a sustained burst, and a later event re-arms it", async () => {
    const h = makeService();
    h.svc.start();
    await flushMicro();

    h.lastWatch().onEvent("HEAD");
    h.lastWatch().onEvent("HEAD");
    h.fire(MAX_WAIT_MS);
    expect(h.state.log).toEqual(["invalidate:/repo-p1", "refresh"]);

    h.lastWatch().onEvent("HEAD");
    expect(h.liveTimers(MAX_WAIT_MS)).toHaveLength(1); // fresh max-wait after the flush
  });

  it("irrelevant events arm no timers", async () => {
    const h = makeService();
    h.svc.start();
    await flushMicro();

    h.lastWatch().onEvent("index");
    h.lastWatch().onEvent("objects/ab/cdef1234");
    expect(h.liveTimers()).toHaveLength(0);
  });

  it("re-arms onto the new repo on project switch, closing the old watch and its pending timers", async () => {
    const h = makeService();
    h.svc.start();
    await flushMicro();
    h.lastWatch().onEvent("HEAD"); // pending flush that must not fire against p2

    await h.setActive("p2");

    expect(h.state.watches[0].closed).toBe(true);
    expect(h.lastWatch().dir).toBe("/repo-p2/.git");
    expect(h.liveTimers()).toHaveLength(0);
  });

  it("detaches when the active project becomes null", async () => {
    const h = makeService();
    h.svc.start();
    await flushMicro();

    await h.setActive(null);

    expect(h.state.watches[0].closed).toBe(true);
    expect(h.state.watches).toHaveLength(1);
  });

  it("keeps the live watcher when a rearm resolves the same gitdir", async () => {
    const h = makeService();
    h.svc.start();
    await flushMicro();

    await h.svc.rearm(); // e.g. a settings save that didn't change repoDir

    expect(h.state.watches).toHaveLength(1);
    expect(h.state.watches[0].closed).toBe(false);
  });

  it("stays poll-only when repoDir is not a repo, and recovers on a later rearm", async () => {
    let dir: string | null = null;
    const h = makeService({ resolveCommonDir: () => Promise.resolve(dir) });
    h.svc.start();
    await flushMicro();
    expect(h.state.watches).toHaveLength(0);

    dir = "/repo-p1/.git";
    await h.svc.rearm();
    expect(h.state.watches).toHaveLength(1);
  });

  it("catches a throwing watch port and degrades to poll-only", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    let shouldThrow = true;
    const h = makeService({
      watch: () => {
        if (shouldThrow) {
          throw new Error("EMFILE");
        }
        return { close: () => {} };
      },
    });
    h.svc.start();
    await flushMicro();
    expect(errorSpy).toHaveBeenCalledWith("git watcher unavailable:", "EMFILE");

    shouldThrow = false;
    await h.svc.rearm();
    errorSpy.mockRestore();
  });

  it("retries once after a watcher error, then stays quiescent when the repo is gone", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    let dir: string | null = "/repo-p1/.git";
    const h = makeService({ resolveCommonDir: () => Promise.resolve(dir) });
    h.svc.start();
    await flushMicro();

    dir = null; // the repo disappears together with the watcher
    h.lastWatch().onError(new Error("root removed"));
    expect(h.state.watches[0].closed).toBe(true);

    h.fire(ERROR_REARM_DELAY_MS);
    await flushMicro();
    expect(h.state.watches).toHaveLength(1); // no new watch
    expect(h.liveTimers()).toHaveLength(0); // and no further retries
    errorSpy.mockRestore();
  });

  it("abandons a superseded in-flight rearm (generation guard)", async () => {
    const resolvers: Array<(dir: string | null) => void> = [];
    const h = makeService({
      resolveCommonDir: () => new Promise((resolve) => resolvers.push(resolve)),
    });
    h.svc.start();
    const first = h.svc.rearm(); // note: start() already queued one resolve
    const second = h.svc.rearm();

    // Resolve in reverse order: the OLDEST rearm settles last and must be abandoned.
    expect(resolvers).toHaveLength(3);
    resolvers[2]("/repo-p1/.git");
    await second;
    resolvers[1]("/stale/.git");
    resolvers[0]("/staler/.git");
    await first;
    await flushMicro();

    expect(h.state.watches).toHaveLength(1);
    expect(h.lastWatch().dir).toBe("/repo-p1/.git");
  });

  it("suspend detaches (idempotently), resume re-arms", async () => {
    const h = makeService();
    h.svc.start();
    await flushMicro();

    h.svc.setSuspended(true);
    h.svc.setSuspended(true);
    expect(h.state.watches[0].closed).toBe(true);
    expect(h.state.watches).toHaveLength(1);

    h.svc.setSuspended(false);
    await flushMicro();
    expect(h.state.watches).toHaveLength(2);
    expect(h.lastWatch().closed).toBe(false);
  });

  it("stop closes the watch, cancels timers, unsubscribes, and makes rearm a no-op", async () => {
    const h = makeService();
    h.svc.start();
    await flushMicro();
    h.lastWatch().onEvent("HEAD");

    h.svc.stop();

    expect(h.state.watches[0].closed).toBe(true);
    expect(h.liveTimers()).toHaveLength(0);
    expect(h.hasSubscriber()).toBe(false);

    await h.svc.rearm();
    expect(h.state.watches).toHaveLength(1);
  });
});
