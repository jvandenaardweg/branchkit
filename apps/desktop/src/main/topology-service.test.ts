import type { MigrationAdapter } from "@branchkit/core/adapters/adapter";
import type { PgConnector } from "@branchkit/core/pg-ports";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { TopologyUpdate } from "../shared/api";
import type { OriginFetchAttempt, ProjectConfig, SnapshotRunState, TopologyGraph } from "../shared/domain";
import { clearAppliedMigrationsCache } from "./applied-migrations-cache";
import { createTopologyService, type TopologyServicePorts, withCachedApplied } from "./topology-service";

// Every port is injected below, so neither electron nor the config store is ever
// exercised — mock them so the suite runs without an installed Electron binary
// (./store pulls in electron-store, whose CJS require("electron") bypasses the mock).
vi.mock("electron", () => ({ BrowserWindow: { getAllWindows: () => [] } }));
vi.mock("./store", () => ({ getConfigStore: () => ({}) }));

// Returns a FRESH object each call (never a shared constant) so the change-detection
// tests exercise the deep compare — reference equality can't mask a broken graphsEqual.
function graph(reachable: boolean, overrides: Partial<TopologyGraph> = {}): TopologyGraph {
  return {
    backups: [],
    base: null,
    baseMigrationStatus: null,
    mainCheckoutStatus: null,
    orphans: [],
    unclaimed: [],
    snapshot: null,
    worktrees: [],
    reachable,
    ...overrides,
  };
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
    getPollIntervalMs: () => 8000,
    buildGraph: () => buildImpl(),
    getSnapshotState: () => null,
    getFetchAttempt: () => null,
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

  it("skips the broadcast when a rebuilt graph is unchanged, but keeps polling", async () => {
    const h = makeService({ getInitialActiveProjectId: () => "p1" });

    h.setBuild(() => Promise.resolve(graph(true))); // fresh-but-equal object every build

    h.svc.start();
    await flush();
    expect(h.state.broadcasts).toHaveLength(1);

    await h.tick();
    await h.tick();
    expect(h.state.broadcasts).toHaveLength(1); // unchanged → no re-emit
    expect(h.state.pending?.ms).toBe(8000); // …but the poll cadence continues
  });

  it("broadcasts again when the rebuilt graph differs", async () => {
    const h = makeService({ getInitialActiveProjectId: () => "p1" });

    const changed = graph(true, {
      backups: [{ connectionString: "", connections: 0, createdAt: null, name: "b1", sizeLabel: "1 MB" }],
    });

    const seq = [graph(true), changed];

    h.setBuild(() => Promise.resolve(seq.shift() ?? graph(true)));

    h.svc.start();
    await flush();
    await h.tick();
    expect(h.state.broadcasts).toHaveLength(2);
    expect(h.state.broadcasts[1].graph.backups).toHaveLength(1);
  });

  it("does not arm an idle timer when there is no active project", async () => {
    const h = makeService({ getInitialActiveProjectId: () => null });

    h.svc.start();
    await flush();
    expect(h.state.pending).toBeNull();
    expect(h.state.broadcasts).toEqual([]);
  });

  it("coalesces an getAndWatch() with an in-flight poll into a single build", async () => {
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
    const ensured = h.svc.getAndWatch("p1"); // e.g. the renderer's topology:get on mount/switch

    await flush();
    expect(builds).toBe(1);

    d.resolve(graph(true));
    await expect(ensured).resolves.toEqual({ ...graph(true), snapshotState: null, originFetch: null });
    expect(h.svc.getLatest()?.projectId).toBe("p1");
  });

  it("treats a same-id setActiveProject as a no-op (no rebuild, cache intact)", async () => {
    let builds = 0;

    const h = makeService({
      getInitialActiveProjectId: () => "p1",
      buildGraph: () => {
        builds += 1;

        return Promise.resolve(graph(true));
      },
    });

    h.svc.start();
    await flush();
    expect(builds).toBe(1);
    const before = h.svc.getLatest();

    h.svc.setActiveProject("p1"); // e.g. the tray switch echoing back through the window
    await flush();
    expect(builds).toBe(1);
    expect(h.state.broadcasts).toHaveLength(1);
    expect(h.svc.getLatest()).toBe(before);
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

  it("re-emits when only the origin-fetch attempt changed between identical builds (age flip reaches the UI)", async () => {
    let attempt: OriginFetchAttempt | null = null;
    const h = makeService({ getInitialActiveProjectId: () => "p1", getFetchAttempt: () => attempt });

    h.setBuild(() => Promise.resolve(graph(true))); // fresh-but-equal graph every build

    h.svc.start();
    await flush();
    expect(h.state.broadcasts).toHaveLength(1);
    expect(h.state.broadcasts[0].graph.originFetch).toBeNull();

    attempt = { at: 10, error: null, ok: true };
    await h.tick();
    expect(h.state.broadcasts).toHaveLength(2);
    expect(h.state.broadcasts[1].graph.originFetch).toEqual(attempt);
  });

  it("re-emits when only the snapshot state changed between identical builds, then again when it clears", async () => {
    let snapshotState: SnapshotRunState | null = null;

    const h = makeService({
      getInitialActiveProjectId: () => "p1",
      getSnapshotState: () => snapshotState,
    });

    h.setBuild(() => Promise.resolve(graph(true))); // fresh-but-equal graph every build

    h.svc.start();
    await flush();
    expect(h.state.broadcasts).toHaveLength(1);
    expect(h.state.broadcasts[0].graph.snapshotState).toBeNull();

    snapshotState = { kind: "refresh", runId: "run1", status: "rebuilding" };
    await h.tick();
    expect(h.state.broadcasts).toHaveLength(2); // state-only transition beats the emit gate
    expect(h.state.broadcasts[1].graph.snapshotState).toEqual(snapshotState);

    snapshotState = null;
    await h.tick();
    expect(h.state.broadcasts).toHaveLength(3);
    expect(h.state.broadcasts[2].graph.snapshotState).toBeNull();
  });

  it("polls at the background cadence when no window is visible, and immediately + fast when one shows", async () => {
    let builds = 0;

    const h = makeService({
      getInitialActiveProjectId: () => "p1",
      buildGraph: () => {
        builds += 1;

        return Promise.resolve(graph(true));
      },
    });

    h.svc.start();
    await flush();
    expect(builds).toBe(1);
    expect(h.state.pending?.ms).toBe(8000); // foreground default → fast

    h.svc.setForeground(false); // hidden → re-arm the pending tick at background cadence, no new build
    expect(builds).toBe(1);
    expect(h.state.pending?.ms).toBe(30_000);

    h.svc.setForeground(true); // visible → immediate fresh poll + fast re-arm
    await flush();
    expect(builds).toBe(2);
    expect(h.state.pending?.ms).toBe(8000);
  });

  it("ignores a redundant setForeground/setSuspended (no extra build, cadence unchanged)", async () => {
    let builds = 0;

    const h = makeService({
      getInitialActiveProjectId: () => "p1",
      buildGraph: () => {
        builds += 1;

        return Promise.resolve(graph(true));
      },
    });

    h.svc.start();
    await flush();
    expect(builds).toBe(1);

    h.svc.setForeground(true); // already foreground
    h.svc.setSuspended(false); // already resumed
    await flush();
    expect(builds).toBe(1);
    expect(h.state.pending?.ms).toBe(8000);
  });

  it("stops polling while suspended (ignoring visibility changes) and resumes with an immediate poll", async () => {
    let builds = 0;

    const h = makeService({
      getInitialActiveProjectId: () => "p1",
      buildGraph: () => {
        builds += 1;

        return Promise.resolve(graph(true));
      },
    });

    h.svc.start();
    await flush();
    expect(builds).toBe(1);
    expect(h.state.pending?.ms).toBe(8000);

    h.svc.setSuspended(true); // asleep → cancel the timer, arm none
    expect(h.state.pending).toBeNull();

    h.svc.setForeground(false); // a visibility change while asleep is recorded but inert
    await flush();
    expect(builds).toBe(1);
    expect(h.state.pending).toBeNull();

    h.svc.setSuspended(false); // resumed → immediate poll, honouring the recorded background foreground
    await flush();
    expect(builds).toBe(2);
    expect(h.state.pending?.ms).toBe(30_000);
  });

  it("honours the configured poll interval, flooring the background/unreachable cadences at 30s", async () => {
    let intervalMs = 5000;
    const h = makeService({ getInitialActiveProjectId: () => "p1", getPollIntervalMs: () => intervalMs });
    const seq = [graph(true), graph(true), graph(true), graph(false)];

    h.setBuild(() => Promise.resolve(seq.shift() ?? graph(true)));

    h.svc.start();
    await flush();
    expect(h.state.pending?.ms).toBe(5000); // configured foreground cadence

    h.svc.setForeground(false);
    expect(h.state.pending?.ms).toBe(30_000); // background floored at 30s, not 5s
    h.svc.setForeground(true);
    await flush();
    expect(h.state.pending?.ms).toBe(5000);

    intervalMs = 60_000; // setting changed while a tick is pending — the next re-arm picks it up
    await h.tick();
    expect(h.state.pending?.ms).toBe(60_000);

    await h.tick(); // unreachable build → the backoff is never faster than the configured cadence
    expect(h.state.pending?.ms).toBe(60_000);
  });

  it("records foreground/suspended before start() without polling; start() then honours them", async () => {
    let builds = 0;

    const h = makeService({
      getInitialActiveProjectId: () => "p1",
      buildGraph: () => {
        builds += 1;

        return Promise.resolve(graph(true));
      },
    });

    // Before start(): every setter records state but never builds or arms a timer.
    h.svc.setSuspended(true);
    h.svc.setSuspended(false); // back to resumed
    h.svc.setForeground(false); // hidden
    await flush();
    expect(builds).toBe(0);
    expect(h.state.pending).toBeNull();

    // start() does its initial poll and honours the recorded background foreground → 30s re-arm.
    h.svc.start();
    await flush();
    expect(builds).toBe(1);
    expect(h.state.pending?.ms).toBe(30_000);
  });

  it("does not kick a cycle when setActiveProject is called before start()", async () => {
    let builds = 0;

    const h = makeService({
      buildGraph: () => {
        builds += 1;

        return Promise.resolve(graph(true));
      },
    });

    h.svc.setActiveProject("p1"); // repoints the id, but started is still false
    await flush();
    expect(builds).toBe(0);
    expect(h.state.pending).toBeNull();
    expect(h.svc.getActiveProjectId()).toBe("p1");
  });

  it("logs the raw thrown value when a poll fails with something other than an Error", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const h = makeService({ getInitialActiveProjectId: () => "p1" });

    // oxlint-disable-next-line prefer-promise-reject-errors -- the non-Error rejection IS the case under test
    h.setBuild(() => Promise.reject("boom-string"));

    h.svc.start();
    await flush();

    expect(errorSpy).toHaveBeenCalledWith("topology poll failed:", "boom-string");
    errorSpy.mockRestore();
  });
});

describe("subscribeActiveProject", () => {
  it("fires with the initial id on start()", async () => {
    const h = makeService({ getInitialActiveProjectId: () => "p1" });
    const seen: Array<string | null> = [];

    h.svc.subscribeActiveProject((id) => seen.push(id));

    h.svc.start();
    await flush();

    expect(seen).toEqual(["p1"]);
  });

  it("fires on setActiveProject but not on a same-id echo", async () => {
    const h = makeService({ getInitialActiveProjectId: () => "p1" });

    h.svc.start();
    await flush();
    const seen: Array<string | null> = [];

    h.svc.subscribeActiveProject((id) => seen.push(id));

    h.svc.setActiveProject("p2");
    expect(seen).toEqual(["p2"]);
    h.svc.setActiveProject("p2"); // echo (renderer launch seed, tray bounce)
    expect(seen).toEqual(["p2"]);
  });

  it("fires when getAndWatch() repoints internally, but not for the already-active project", async () => {
    const h = makeService({ getInitialActiveProjectId: () => "p1" });

    h.svc.start();
    await flush();
    const seen: Array<string | null> = [];

    h.svc.subscribeActiveProject((id) => seen.push(id));

    await h.svc.getAndWatch("p3");
    expect(seen).toEqual(["p3"]);
    await h.svc.getAndWatch("p3");
    expect(seen).toEqual(["p3"]);
  });

  it("unsubscribing stops delivery", async () => {
    const h = makeService({ getInitialActiveProjectId: () => "p1" });

    h.svc.start();
    await flush();
    const seen: Array<string | null> = [];
    const unsubscribe = h.svc.subscribeActiveProject((id) => seen.push(id));

    unsubscribe();
    h.svc.setActiveProject("p2");
    expect(seen).toEqual([]);
  });
});

describe("withCachedApplied", () => {
  /** Counting adapter double; every non-applied member must pass straight through. */
  function countingAdapter(applied: string[] | null) {
    let calls = 0;

    const adapter: MigrationAdapter = {
      guardsPromote: true,
      migrateCommand: "npx prisma migrate deploy",
      migrationsRelativePath: "prisma/migrations",
      listAppliedMigrations: () => {
        calls += 1;

        return Promise.resolve(applied);
      },
      listMigrationsOnRef: () => Promise.resolve(["on-ref"]),
      listOnDiskMigrations: (dir, nameDir) => Promise.resolve(["on-disk", dir, String(nameDir)]),
      hasMigrationsSource: () => Promise.resolve(true),
      migrationsDir: (dir) => `${dir}/prisma/migrations`,
      readMigrationSql: () => Promise.resolve("SELECT 1;"),
    };

    return { adapter, calls: () => calls };
  }

  const connector = { withClient: () => Promise.reject(new Error("unused")) } as unknown as PgConnector;

  beforeEach(() => {
    clearAppliedMigrationsCache();
  });

  it("reads applied migrations once across repeated poll builds, and again after a clear", async () => {
    const { adapter, calls } = countingAdapter(["m1"]);
    const cached = withCachedApplied(adapter, "postgres://u@h/base");

    expect(await cached.listAppliedMigrations(connector, "db", ["/wt"])).toEqual(["m1"]);
    expect(await cached.listAppliedMigrations(connector, "db", ["/wt"])).toEqual(["m1"]);
    expect(calls()).toBe(1);

    clearAppliedMigrationsCache();
    expect(await cached.listAppliedMigrations(connector, "db", ["/wt"])).toEqual(["m1"]);
    expect(calls()).toBe(2);
  });

  it("keys on connection string, database, and journal dirs", async () => {
    const { adapter, calls } = countingAdapter([]);
    const cached = withCachedApplied(adapter, "postgres://u@h/base");

    await cached.listAppliedMigrations(connector, "db_a");
    await cached.listAppliedMigrations(connector, "db_b");
    await cached.listAppliedMigrations(connector, "db_a", ["/wt"]);
    expect(calls()).toBe(3);
    // A different connection string never shares entries.
    await withCachedApplied(adapter, "postgres://u@other/base").listAppliedMigrations(connector, "db_a");
    expect(calls()).toBe(4);
  });

  it("delegates every other adapter member unchanged", async () => {
    const { adapter } = countingAdapter(null);
    const cached = withCachedApplied(adapter, "postgres://u@h/base");

    expect(cached.guardsPromote).toBe(true);
    expect(cached.migrateCommand).toBe("npx prisma migrate deploy");
    expect(cached.migrationsRelativePath).toBe("prisma/migrations");
    expect(cached.migrationsDir("/wt")).toBe("/wt/prisma/migrations");
    expect(await cached.listOnDiskMigrations("/wt", "/main")).toEqual(["on-disk", "/wt", "/main"]);
    expect(await cached.listMigrationsOnRef({} as never, "/repo", "origin/HEAD")).toEqual(["on-ref"]);
    expect(await cached.readMigrationSql("/wt", "m1")).toBe("SELECT 1;");
    expect(await cached.lacksUpgrade?.("/main")).toBe(false);
  });

  it("knows of an upgrade of the migration tool, also what it does to the migrations of a promote", async () => {
    const adapter: MigrationAdapter = {
      ...countingAdapter([]).adapter,
      lacksUpgrade: (dir, on) => Promise.resolve(dir === "/main" && on?.ref === "trunk"),
      listAppliedMigrations: (_connector, _database, _dirs, onto) => Promise.resolve(onto?.lacksUpgrade ? ["upgrade"] : []),
    };

    const cached = withCachedApplied(adapter, "postgres://u@h/base");

    expect(await cached.lacksUpgrade?.("/main", { reader: {} as never, ref: "trunk" })).toBe(true);
    expect(await cached.lacksUpgrade?.("/main")).toBe(false);

    for (const lacksUpgrade of [true, false]) {
      const onto = { baseDbName: "base", lacksUpgrade, migrations: [] };

      expect(await cached.listAppliedMigrations(connector, "db", ["/main"], onto)).toEqual(lacksUpgrade ? ["upgrade"] : []);
    }
  });
});
