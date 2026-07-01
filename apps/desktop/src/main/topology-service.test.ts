import { describe, expect, it } from "vitest";
import type { TopologyUpdate } from "../shared/api";
import type { ProjectConfig, TopologyGraph } from "../shared/domain";
import { createTopologyService, type TopologyServicePorts } from "./topology-service";

function graph(reachable: boolean): TopologyGraph {
  return { backups: [], base: null, generatedAt: "2026-07-01T00:00:00.000Z", snapshot: null, worktrees: [], reachable };
}

function project(id: string): ProjectConfig {
  return { id, name: `proj-${id}` } as unknown as ProjectConfig;
}

function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve: (value: T) => void = () => {};
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

const flush = (): Promise<void> => new Promise((r) => setImmediate(r));

function makeService(overrides: Partial<TopologyServicePorts> = {}) {
  const state = {
    pending: null as null | { fn: () => void; ms: number },
    broadcasts: [] as TopologyUpdate[],
    downs: [] as string[],
  };
  let buildImpl: () => Promise<TopologyGraph> = () => Promise.resolve(graph(true));
  const ports: TopologyServicePorts = {
    getProject: (id) => project(id),
    getInitialActiveProjectId: () => null,
    buildGraph: () => buildImpl(),
    broadcast: (u) => state.broadcasts.push(u),
    notifyDown: (name) => state.downs.push(name),
    schedule: (fn, ms) => {
      state.pending = { fn, ms };
      return () => {
        state.pending = null;
      };
    },
    ...overrides,
  };
  return {
    svc: createTopologyService(ports),
    state,
    setBuild: (fn: () => Promise<TopologyGraph>) => {
      buildImpl = fn;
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

describe("topology-service", () => {
  it("polls, broadcasts, and schedules the 8s cadence when reachable; backs off to 30s when unreachable", async () => {
    const h = makeService({ getInitialActiveProjectId: () => "p1" });
    const seq = [graph(true), graph(false)];
    h.setBuild(() => Promise.resolve(seq.shift() ?? graph(true)));

    h.svc.start();
    await flush();
    expect(h.state.broadcasts).toHaveLength(1);
    expect(h.state.broadcasts[0].projectId).toBe("p1");
    expect(h.state.pending?.ms).toBe(8000);

    await h.tick();
    expect(h.state.pending?.ms).toBe(30_000);
  });

  it("fires the down-notification only on a reachable→unreachable edge, not repeatedly", async () => {
    const h = makeService({ getInitialActiveProjectId: () => "p1" });
    const seq = [graph(true), graph(false), graph(false), graph(true)];
    h.setBuild(() => Promise.resolve(seq.shift() ?? graph(true)));

    h.svc.start();
    await flush();
    expect(h.state.downs).toEqual([]); // first sample: reachable

    await h.tick();
    expect(h.state.downs).toEqual(["proj-p1"]); // true → false edge

    await h.tick();
    expect(h.state.downs).toEqual(["proj-p1"]); // still down, no repeat

    await h.tick();
    expect(h.state.downs).toEqual(["proj-p1"]); // recovered, no down
  });

  it("does not arm an idle timer when there is no active project", async () => {
    const h = makeService({ getInitialActiveProjectId: () => null });
    h.svc.start();
    await flush();
    expect(h.state.pending).toBeNull();
    expect(h.state.broadcasts).toEqual([]);
  });

  it("coalesces an ensure() with an in-flight poll into a single build", async () => {
    let builds = 0;
    const d = deferred<TopologyGraph>();
    const h = makeService({
      getInitialActiveProjectId: () => "p1",
      buildGraph: () => {
        builds += 1;
        return d.promise;
      },
    });

    h.svc.start();
    await flush(); // poll's build is now in flight
    const ensured = h.svc.ensure("p1"); // e.g. the renderer's topology:get on mount/switch
    await flush();
    expect(builds).toBe(1);

    d.resolve(graph(true));
    await expect(ensured).resolves.toEqual(graph(true));
    expect(h.svc.getLatest()?.projectId).toBe("p1");
  });

  it("drops a build result that resolves after the active project changed (coalesced switch)", async () => {
    const d1 = deferred<TopologyGraph>();
    const d2 = deferred<TopologyGraph>();
    const builds: Record<string, Promise<TopologyGraph>> = { p1: d1.promise, p2: d2.promise };
    const h = makeService({
      getInitialActiveProjectId: () => "p1",
      buildGraph: (p) => builds[p.id] ?? Promise.resolve(graph(true)),
    });

    h.svc.start();
    await flush(); // now awaiting p1's (still pending) build
    h.svc.setActiveProject("p2"); // switch before p1 resolves → queued behind the in-flight poll

    d1.resolve(graph(true));
    await flush();
    expect(h.state.broadcasts.some((u) => u.projectId === "p1")).toBe(false);
    expect(h.svc.getLatest()?.projectId).not.toBe("p1");

    d2.resolve(graph(true));
    await flush();
    expect(h.svc.getLatest()?.projectId).toBe("p2");
  });
});
