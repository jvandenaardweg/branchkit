import { describe, expect, it } from "vitest";

import type { OriginFetchAttempt, ProjectSummary } from "../shared/domain";
import { createFetchService, FETCH_INTERVAL_MS, type FetchServicePorts } from "./fetch-service";

function project(id: string, autoFetchOrigin: boolean): ProjectSummary {
  return { id, repoDir: `/repo-${id}`, autoFetchOrigin } as unknown as ProjectSummary;
}

const flush = (): Promise<void> => new Promise((r) => setImmediate(r));

function makeService(overrides: Partial<FetchServicePorts> = {}) {
  const state = {
    pending: null as null | { fn: () => void; ms: number },
    fetched: [] as string[],
    attempts: [] as Array<{ attempt: OriginFetchAttempt; projectId: string }>,
    refreshes: 0,
  };
  let projects: ProjectSummary[] = [];
  let fetchImpl: (repoDir: string) => Promise<void> = () => Promise.resolve();
  const ports: FetchServicePorts = {
    fetchOrigin: (repoDir) => {
      state.fetched.push(repoDir);
      return fetchImpl(repoDir);
    },
    hasOriginRemote: () => Promise.resolve(true),
    listProjects: () => projects,
    now: () => 1000,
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
    setFetch: (fn: (repoDir: string) => Promise<void>) => {
      fetchImpl = fn;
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
    h.setProjects([project("p1", true), project("p2", false), project("p3", true)]);

    h.svc.start();
    await flush();

    expect(h.state.fetched).toEqual(["/repo-p1", "/repo-p3"]);
    expect(h.state.attempts).toEqual([
      { attempt: { at: 1000, error: null, ok: true }, projectId: "p1" },
      { attempt: { at: 1000, error: null, ok: true }, projectId: "p3" },
    ]);
  });

  it("re-arms the timer at the fixed interval after each cycle", async () => {
    const h = makeService();
    h.setProjects([project("p1", true)]);

    h.svc.start();
    await flush();
    expect(h.state.pending?.ms).toBe(FETCH_INTERVAL_MS);

    await h.tick();
    expect(h.state.fetched).toEqual(["/repo-p1", "/repo-p1"]);
    expect(h.state.pending?.ms).toBe(FETCH_INTERVAL_MS);
  });

  it("records a failure and continues with the remaining projects", async () => {
    const h = makeService();
    h.setProjects([project("p1", true), project("p2", true)]);
    h.setFetch((repoDir) => (repoDir === "/repo-p1" ? Promise.reject(new Error("host unreachable")) : Promise.resolve()));

    h.svc.start();
    await flush();

    expect(h.state.attempts).toEqual([
      { attempt: { at: 1000, error: "host unreachable", ok: false }, projectId: "p1" },
      { attempt: { at: 1000, error: null, ok: true }, projectId: "p2" },
    ]);
    // A failed cycle still re-arms — the loop must survive flaky remotes.
    expect(h.state.pending?.ms).toBe(FETCH_INTERVAL_MS);
  });

  it("refreshes the topology once per cycle with attempts, and not at all without any", async () => {
    const h = makeService();
    h.setProjects([project("p1", true), project("p2", true)]);

    h.svc.start();
    await flush();
    expect(h.state.refreshes).toBe(1);

    h.setProjects([project("p1", false), project("p2", false)]);
    await h.tick();
    expect(h.state.refreshes).toBe(1);
  });

  it("skips projects without an origin remote, recording nothing", async () => {
    const h = makeService({ hasOriginRemote: (repoDir) => Promise.resolve(repoDir !== "/repo-p1") });
    h.setProjects([project("p1", true), project("p2", true)]);

    h.svc.start();
    await flush();

    expect(h.state.fetched).toEqual(["/repo-p2"]);
    expect(h.state.attempts.map((a) => a.projectId)).toEqual(["p2"]);
  });

  it("treats a hasOriginRemote failure as no-origin instead of crashing the cycle", async () => {
    const h = makeService({ hasOriginRemote: () => Promise.reject(new Error("not a repo")) });
    h.setProjects([project("p1", true)]);

    h.svc.start();
    await flush();

    expect(h.state.fetched).toEqual([]);
    expect(h.state.pending?.ms).toBe(FETCH_INTERVAL_MS);
  });

  it("coalesces runNow during a running cycle into one queued re-run", async () => {
    const h = makeService();
    h.setProjects([project("p1", true)]);
    let release: () => void = () => {};
    h.setFetch(
      () =>
        new Promise<void>((r) => {
          release = r;
        })
    );

    const first = h.svc.runNow();
    await flush();
    void h.svc.runNow();
    void h.svc.runNow();
    expect(h.state.fetched).toEqual(["/repo-p1"]);

    h.setFetch(() => Promise.resolve());
    release();
    await first;
    await flush();
    // The two queued triggers collapsed into exactly one extra cycle.
    expect(h.state.fetched).toEqual(["/repo-p1", "/repo-p1"]);
  });

  it("picks up a settings flip on the next tick (projects re-read per cycle)", async () => {
    const h = makeService();
    h.setProjects([project("p1", false)]);

    h.svc.start();
    await flush();
    expect(h.state.fetched).toEqual([]);

    h.setProjects([project("p1", true)]);
    await h.tick();
    expect(h.state.fetched).toEqual(["/repo-p1"]);
  });

  it("stop cancels the pending timer; runNow does not re-arm while stopped", async () => {
    const h = makeService();
    h.setProjects([project("p1", true)]);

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
