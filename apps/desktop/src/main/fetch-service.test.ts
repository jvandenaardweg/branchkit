import { describe, expect, it } from "vitest";

import type { OriginFetchAttempt, ProjectSummary } from "../shared/domain";
import { createFetchService, type FetchServicePorts } from "./fetch-service";

const MINUTE_MS = 60_000;

function project(id: string, autoFetchIntervalMinutes: number): ProjectSummary {
  return { id, repoDir: `/repo-${id}`, autoFetchIntervalMinutes } as unknown as ProjectSummary;
}

const flush = (): Promise<void> => new Promise((r) => setImmediate(r));

function makeService(overrides: Partial<FetchServicePorts> = {}) {
  const state = {
    pending: null as null | { fn: () => void; ms: number },
    fetched: [] as string[],
    attempts: [] as Array<{ attempt: OriginFetchAttempt; projectId: string }>,
    refreshes: 0,
    nowMs: 1000,
  };
  let projects: ProjectSummary[] = [];
  let fetchImpl: (repoDir: string) => Promise<{ refUpdates: string[] }> = () => Promise.resolve({ refUpdates: [] });
  const ports: FetchServicePorts = {
    fetchOrigin: (repoDir) => {
      state.fetched.push(repoDir);
      return fetchImpl(repoDir);
    },
    hasOriginRemote: () => Promise.resolve(true),
    listProjects: () => projects,
    now: () => state.nowMs,
    recordAttempt: (projectId, attempt) => state.attempts.push({ attempt, projectId }),
    refreshTopology: () => {
      state.refreshes += 1;
    },
    schedule: (fn, ms) => {
      state.pending = { fn, ms };
      return () => {
        state.pending = null;
      };
    },
    ...overrides,
  };
  return {
    svc: createFetchService(ports),
    state,
    setProjects: (list: ProjectSummary[]) => {
      projects = list;
    },
    setFetch: (fn: (repoDir: string) => Promise<{ refUpdates: string[] }>) => {
      fetchImpl = fn;
    },
    advance: (ms: number) => {
      state.nowMs += ms;
    },
    // Fire the scheduled timer callback, then let the async cycle settle.
    tick: async () => {
      const p = state.pending;
      state.pending = null;
      p?.fn();
      await flush();
    },
  };
}

describe("fetch-service", () => {
  it("fetches only opted-in projects on start and records a success attempt for each", async () => {
    const h = makeService();
    h.setProjects([project("p1", 15), project("p2", 0), project("p3", 5)]);

    h.svc.start();
    await flush();

    expect(h.state.fetched).toEqual(["/repo-p1", "/repo-p3"]);
    expect(h.state.attempts).toEqual([
      { attempt: { at: 1000, error: null, ok: true }, projectId: "p1" },
      { attempt: { at: 1000, error: null, ok: true }, projectId: "p3" },
    ]);
  });

  it("fetches each project at its own cadence, arming the timer for the earliest due", async () => {
    const h = makeService();
    h.setProjects([project("p1", 1), project("p2", 5)]);

    h.svc.start();
    await flush();
    expect(h.state.fetched).toEqual(["/repo-p1", "/repo-p2"]);
    expect(h.state.pending?.ms).toBe(MINUTE_MS);

    // Only the 1-minute project is due; the 5-minute one waits out its interval.
    h.advance(MINUTE_MS);
    await h.tick();
    expect(h.state.fetched).toEqual(["/repo-p1", "/repo-p2", "/repo-p1"]);

    h.advance(4 * MINUTE_MS);
    await h.tick();
    expect(h.state.fetched).toEqual(["/repo-p1", "/repo-p2", "/repo-p1", "/repo-p1", "/repo-p2"]);
  });

  it("re-arms the timer at the project's interval after each cycle", async () => {
    const h = makeService();
    h.setProjects([project("p1", 15)]);

    h.svc.start();
    await flush();
    expect(h.state.pending?.ms).toBe(15 * MINUTE_MS);

    h.advance(15 * MINUTE_MS);
    await h.tick();
    expect(h.state.fetched).toEqual(["/repo-p1", "/repo-p1"]);
    expect(h.state.pending?.ms).toBe(15 * MINUTE_MS);
  });

  it("records a failure and continues with the remaining projects", async () => {
    const h = makeService();
    h.setProjects([project("p1", 15), project("p2", 15)]);
    h.setFetch((repoDir) => (repoDir === "/repo-p1" ? Promise.reject(new Error("host unreachable")) : Promise.resolve({ refUpdates: [] })));

    h.svc.start();
    await flush();

    expect(h.state.attempts).toEqual([
      { attempt: { at: 1000, error: "host unreachable", ok: false }, projectId: "p1" },
      { attempt: { at: 1000, error: null, ok: true }, projectId: "p2" },
    ]);
    // A failed cycle still re-arms — the loop must survive flaky remotes.
    expect(h.state.pending?.ms).toBe(15 * MINUTE_MS);
  });

  it("refreshes the topology once per cycle with attempts, and not at all without any", async () => {
    const h = makeService();
    h.setProjects([project("p1", 15), project("p2", 15)]);

    h.svc.start();
    await flush();
    expect(h.state.refreshes).toBe(1);

    h.setProjects([project("p1", 0), project("p2", 0)]);
    h.advance(15 * MINUTE_MS);
    await h.tick();
    expect(h.state.refreshes).toBe(1);
    // Everything off → no standing timer (a settings change re-enters via runNow).
    expect(h.state.pending).toBeNull();
  });

  it("skips projects without an origin remote, recording nothing", async () => {
    const h = makeService({ hasOriginRemote: (repoDir) => Promise.resolve(repoDir !== "/repo-p1") });
    h.setProjects([project("p1", 15), project("p2", 15)]);

    h.svc.start();
    await flush();

    expect(h.state.fetched).toEqual(["/repo-p2"]);
    expect(h.state.attempts.map((a) => a.projectId)).toEqual(["p2"]);
  });

  it("treats a hasOriginRemote failure as no-origin instead of crashing the cycle", async () => {
    const h = makeService({ hasOriginRemote: () => Promise.reject(new Error("not a repo")) });
    h.setProjects([project("p1", 15)]);

    h.svc.start();
    await flush();

    expect(h.state.fetched).toEqual([]);
    // A due-but-unfetchable project waits out its interval instead of keeping the timer hot.
    expect(h.state.pending?.ms).toBe(15 * MINUTE_MS);
  });

  it("coalesces runNow during a running cycle into one queued re-run", async () => {
    const h = makeService();
    h.setProjects([project("p1", 15)]);
    let release: () => void = () => {};
    h.setFetch(
      () =>
        new Promise<{ refUpdates: string[] }>((r) => {
          release = () => r({ refUpdates: [] });
        })
    );

    const first = h.svc.runNow();
    await flush();
    void h.svc.runNow();
    void h.svc.runNow();
    expect(h.state.fetched).toEqual(["/repo-p1"]);

    h.setFetch(() => Promise.resolve({ refUpdates: [] }));
    // Make p1 due again so the queued cycle has work to do.
    h.advance(15 * MINUTE_MS);
    release();
    await first;
    await flush();
    // The two queued triggers collapsed into exactly one extra cycle.
    expect(h.state.fetched).toEqual(["/repo-p1", "/repo-p1"]);
  });

  it("arms no timer while every project is off; a cadence change re-enters via runNow", async () => {
    const h = makeService();
    h.setProjects([project("p1", 0)]);

    h.svc.start();
    await flush();
    expect(h.state.fetched).toEqual([]);
    expect(h.state.pending).toBeNull();

    // The projectsUpdate IPC handler calls runNow() when the cadence changes.
    h.setProjects([project("p1", 5)]);
    await h.svc.runNow();
    expect(h.state.fetched).toEqual(["/repo-p1"]);
    expect(h.state.pending?.ms).toBe(5 * MINUTE_MS);
  });

  it("a cadence change re-arms for the new interval without refetching an undue project", async () => {
    const h = makeService();
    h.setProjects([project("p1", 5)]);
    h.svc.start();
    await flush();
    expect(h.state.fetched).toEqual(["/repo-p1"]);

    h.setProjects([project("p1", 15)]);
    h.advance(MINUTE_MS);
    await h.svc.runNow();
    // Considered a minute ago — not due; the timer covers the rest of the new interval.
    expect(h.state.fetched).toEqual(["/repo-p1"]);
    expect(h.state.pending?.ms).toBe(14 * MINUTE_MS);
  });

  it("a manual Fetch now defers the next background fetch instead of doubling up", async () => {
    const h = makeService();
    h.setProjects([project("p1", 15)]);
    h.svc.start();
    await flush();

    h.advance(14 * MINUTE_MS);
    await h.svc.fetchOriginForProject("p1", "/repo-p1");
    expect(h.state.fetched).toEqual(["/repo-p1", "/repo-p1"]);

    // The old timer fires at the original due time; the manual fetch reset the clock.
    h.advance(MINUTE_MS);
    await h.tick();
    expect(h.state.fetched).toEqual(["/repo-p1", "/repo-p1"]);
    expect(h.state.pending?.ms).toBe(14 * MINUTE_MS);
  });

  it("stop cancels the pending timer; runNow does not re-arm while stopped", async () => {
    const h = makeService();
    h.setProjects([project("p1", 15)]);

    h.svc.start();
    await flush();
    h.svc.stop();
    expect(h.state.pending).toBeNull();

    await h.svc.runNow();
    expect(h.state.pending).toBeNull();
  });

  it("fetchOriginForProject records the attempt and rethrows failures (manual action path)", async () => {
    const h = makeService();
    await h.svc.fetchOriginForProject("p1", "/repo-p1");
    expect(h.state.attempts).toEqual([{ attempt: { at: 1000, error: null, ok: true }, projectId: "p1" }]);

    h.setFetch(() => Promise.reject(new Error("auth failed")));
    await expect(h.svc.fetchOriginForProject("p1", "/repo-p1")).rejects.toThrow("auth failed");
    expect(h.state.attempts.at(-1)).toEqual({ attempt: { at: 1000, error: "auth failed", ok: false }, projectId: "p1" });
  });
});
