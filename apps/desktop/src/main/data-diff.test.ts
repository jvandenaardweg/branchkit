import type { DataDiff, DataDiffDetail, DataDiffResult } from "@branchkit/core/data-diff";
import { FakePg } from "@branchkit/core/testing/fake-pg";
import type { NamingConfig } from "@branchkit/core/worktree-naming";
import type { DbMeta } from "@branchkit/core/worktree-ops";
import type { WorktreeInfo } from "@branchkit/node/git";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { type DataDiffDeps, invalidateDataDiffCache, worktreeDataDiff, worktreeDataDiffRows } from "./data-diff";

const NAMING: NamingConfig = { backupInfix: "_bak_", baseDbName: "app_dev", devDbPrefix: "app_dev_wt_", snapshotDbName: "app_snap" };

/** A server with these databases, all made by Branchkit. */
function serverWith(dbs: Record<string, DbMeta>): FakePg {
  const pg = new FakePg();
  for (const [name, meta] of Object.entries(dbs)) {
    pg.dbs.add(name);
    pg.comments.set(name, { clonedFrom: "app_snap", ...meta });
  }
  return pg;
}

const CONNECTOR = serverWith({ app_dev_wt_feature: {} });

const WORKTREES: WorktreeInfo[] = [
  { branch: "main", head: "aaa", isMain: true, path: "/repo" },
  { branch: "feature", head: "bbb", isMain: false, path: "/repo/wt-feature" },
];

const SUMMARY: DataDiff = {
  computedAt: "2026-01-01T00:00:00.000Z",
  tables: [],
  totals: { addedRows: 0, baseRowsLost: 0, changedRows: 0, removedRows: 0, tablesDiffering: 1 },
};

const DETAIL: DataDiffDetail = {
  '["public","users"]': {
    added: [["1"], ["2"], ["3"]],
    changed: [],
    newColumns: new Map([["avatar_id", '"avatar_id"::text IS DISTINCT FROM NULL']]),
    pkColumns: ["id"],
    ref: { schema: "public", table: "users" },
    removed: [],
    sharedColumns: ["id", "email"],
  },
};

function deps(overrides: Partial<DataDiffDeps> = {}): DataDiffDeps {
  return {
    compute: vi.fn().mockResolvedValue({ detail: DETAIL, summary: SUMMARY } satisfies DataDiffResult),
    connector: CONNECTOR,
    fetchRows: vi.fn().mockResolvedValue({ pksInPage: 0, rows: [] }),
    listWorktrees: () => Promise.resolve(WORKTREES),
    naming: NAMING,
    projectId: "p1",
    ...overrides,
  };
}

beforeEach(() => {
  invalidateDataDiffCache();
});

describe("worktreeDataDiff", () => {
  it("rejects the main worktree and unknown paths (the renderer is never trusted)", async () => {
    await expect(worktreeDataDiff(deps(), "/repo")).rejects.toThrow(/not a linked worktree/);
    await expect(worktreeDataDiff(deps(), "/elsewhere")).rejects.toThrow(/not a linked worktree/);
  });

  it("returns an empty diff for a detached-HEAD worktree without computing", async () => {
    const d = deps({
      listWorktrees: () =>
        Promise.resolve([WORKTREES[0], { branch: null, head: "bbb", isMain: false, path: "/repo/wt-detached" }] as WorktreeInfo[]),
    });
    const payload = await worktreeDataDiff(d, "/repo/wt-detached");
    expect(payload.summary.tables).toEqual([]);
    expect(payload.fromCache).toBe(false);
    expect(d.compute).not.toHaveBeenCalled();
  });

  it("returns an empty diff while the worktree has no database of its own", async () => {
    const d = deps({ connector: serverWith({}) });
    const payload = await worktreeDataDiff(d, "/repo/wt-feature");
    expect(payload.summary.tables).toEqual([]);
    expect(d.compute).not.toHaveBeenCalled();
  });

  it("computes against base + the branch-derived db name, then serves the cache", async () => {
    const d = deps();
    const first = await worktreeDataDiff(d, "/repo/wt-feature");
    expect(d.compute).toHaveBeenCalledWith(CONNECTOR, "app_dev", "app_dev_wt_feature", expect.anything());
    expect(first.fromCache).toBe(false);

    const second = await worktreeDataDiff(d, "/repo/wt-feature");
    expect(second.fromCache).toBe(true);
    expect(second.computedAtMs).toBe(first.computedAtMs);
    expect(d.compute).toHaveBeenCalledTimes(1);
  });

  it("refresh drops the cached entry and recomputes", async () => {
    const d = deps();
    await worktreeDataDiff(d, "/repo/wt-feature");
    const refreshed = await worktreeDataDiff(d, "/repo/wt-feature", { refresh: true });
    expect(refreshed.fromCache).toBe(false);
    expect(d.compute).toHaveBeenCalledTimes(2);
  });

  it("dedupes concurrent computes and fans progress out to every waiter", async () => {
    let resolveCompute!: (result: DataDiffResult) => void;
    let engineProgress!: (progress: { phase: "fingerprint"; tablesDone: number; tablesTotal: number }) => void;
    const compute = vi.fn().mockImplementation((_c, _b, _w, opts) => {
      engineProgress = opts.onProgress;
      return new Promise<DataDiffResult>((resolve) => {
        resolveCompute = resolve;
      });
    });
    const d = deps({ compute });
    const seenA: string[] = [];
    const seenB: string[] = [];
    const a = worktreeDataDiff(d, "/repo/wt-feature", { onProgress: (p) => seenA.push(p.phase) });
    const b = worktreeDataDiff(d, "/repo/wt-feature", { onProgress: (p) => seenB.push(p.phase) });
    await vi.waitFor(() => expect(compute).toHaveBeenCalledTimes(1));

    engineProgress({ phase: "fingerprint", tablesDone: 1, tablesTotal: 2 });
    resolveCompute({ detail: DETAIL, summary: SUMMARY });
    const [first, second] = await Promise.all([a, b]);
    expect(first.summary).toBe(SUMMARY);
    expect(second.summary).toBe(SUMMARY);
    expect(seenA).toEqual(["fingerprint"]);
    expect(seenB).toEqual(["fingerprint"]);
  });

  it("invalidateDataDiffCache clears the project's cache and aborts its running compute", async () => {
    const d = deps();
    await worktreeDataDiff(d, "/repo/wt-feature");
    invalidateDataDiffCache("other-project");
    expect((await worktreeDataDiff(d, "/repo/wt-feature")).fromCache).toBe(true);
    invalidateDataDiffCache("p1");
    expect((await worktreeDataDiff(d, "/repo/wt-feature")).fromCache).toBe(false);

    const compute = vi.fn().mockImplementation(
      (_c, _b, _w, opts) =>
        new Promise((_resolve, reject) => {
          opts.signal.addEventListener("abort", () => reject(new Error("data diff cancelled")), { once: true });
        })
    );
    invalidateDataDiffCache();
    const running = worktreeDataDiff(deps({ compute }), "/repo/wt-feature");
    await vi.waitFor(() => expect(compute).toHaveBeenCalled());
    invalidateDataDiffCache("p1");
    await expect(running).rejects.toThrow(/cancelled/);
  });

  it("a signal aborted before the listener registers still cancels (never computes)", async () => {
    const d = deps();
    const controller = new AbortController();
    controller.abort();
    await expect(worktreeDataDiff(d, "/repo/wt-feature", { signal: controller.signal })).rejects.toThrow(/cancelled/);
    expect(d.compute).not.toHaveBeenCalled();
  });

  it("a new caller never joins an aborted in-flight compute", async () => {
    // First compute: hangs until aborted, then rejects like the real engine.
    const compute = vi
      .fn()
      .mockImplementationOnce(
        (_c, _b, _w, opts) =>
          new Promise((_resolve, reject) => {
            opts.signal.addEventListener("abort", () => reject(new Error("data diff cancelled")), { once: true });
          })
      )
      .mockResolvedValue({ detail: DETAIL, summary: SUMMARY });
    const d = deps({ compute });
    const controller = new AbortController();
    const doomed = worktreeDataDiff(d, "/repo/wt-feature", { signal: controller.signal });
    await vi.waitFor(() => expect(compute).toHaveBeenCalledTimes(1));
    // Listened to from the start: it settles while the rejoin below is still asking git.
    const cancelled = expect(doomed).rejects.toThrow(/cancelled/);
    controller.abort(); // lone waiter leaves — the run is doomed but still in flight

    // The rejoin must start a FRESH compute instead of inheriting the cancellation.
    const rejoined = await worktreeDataDiff(d, "/repo/wt-feature");
    expect(rejoined.summary).toBe(SUMMARY);
    expect(compute).toHaveBeenCalledTimes(2);
    await cancelled;
    // The doomed run settling afterwards must not have evicted the fresh state:
    // the fresh result was cached and is served without a third compute.
    expect((await worktreeDataDiff(d, "/repo/wt-feature")).fromCache).toBe(true);
    expect(compute).toHaveBeenCalledTimes(2);
  });

  it("a compute that outlives an invalidation does not repopulate the cache", async () => {
    let resolveCompute!: (result: DataDiffResult) => void;
    const compute = vi
      .fn()
      .mockImplementationOnce(
        () =>
          new Promise<DataDiffResult>((resolve) => {
            resolveCompute = resolve;
          })
      )
      .mockResolvedValue({ detail: DETAIL, summary: SUMMARY });
    const d = deps({ compute });
    const stale = worktreeDataDiff(d, "/repo/wt-feature");
    await vi.waitFor(() => expect(compute).toHaveBeenCalledTimes(1));
    // An action finishes while the scan is past its last abort checkpoint…
    invalidateDataDiffCache("p1");
    resolveCompute({ detail: DETAIL, summary: SUMMARY });
    await stale; // …the caller still gets its result…
    // …but the cache was NOT repopulated with pre-invalidation state.
    const next = await worktreeDataDiff(d, "/repo/wt-feature");
    expect(next.fromCache).toBe(false);
    expect(compute).toHaveBeenCalledTimes(2);
  });

  it("the caller's signal aborts the shared compute only when the last waiter leaves", async () => {
    let engineAborted = false;
    let resolveCompute!: (result: DataDiffResult) => void;
    const compute = vi.fn().mockImplementation((_c, _b, _w, opts) => {
      opts.signal.addEventListener("abort", () => {
        engineAborted = true;
      });
      return new Promise<DataDiffResult>((resolve) => {
        resolveCompute = resolve;
      });
    });
    const d = deps({ compute });
    const controllerA = new AbortController();
    const controllerB = new AbortController();
    const a = worktreeDataDiff(d, "/repo/wt-feature", { signal: controllerA.signal });
    const b = worktreeDataDiff(d, "/repo/wt-feature", { signal: controllerB.signal });
    await vi.waitFor(() => expect(compute).toHaveBeenCalledTimes(1));

    controllerA.abort(); // one waiter remains — the compute must survive
    expect(engineAborted).toBe(false);
    resolveCompute({ detail: DETAIL, summary: SUMMARY });
    expect((await b).summary).toBe(SUMMARY);
    expect((await a).summary).toBe(SUMMARY); // the cancelled caller still gets the shared result

    // A lone waiter's cancel DOES abort the engine.
    invalidateDataDiffCache();
    const abortingCompute = vi.fn().mockImplementation(
      (_c, _b, _w, opts) =>
        new Promise((_resolve, reject) => {
          opts.signal.addEventListener("abort", () => reject(new Error("data diff cancelled")), { once: true });
        })
    );
    const controller = new AbortController();
    const running = worktreeDataDiff(deps({ compute: abortingCompute }), "/repo/wt-feature", { signal: controller.signal });
    await vi.waitFor(() => expect(abortingCompute).toHaveBeenCalled());
    controller.abort();
    await expect(running).rejects.toThrow(/cancelled/);
  });
});

describe("worktreeDataDiffRows", () => {
  const REF = { schema: "public", table: "users" };

  it("requires a live cache entry", async () => {
    await expect(
      worktreeDataDiffRows(deps(), { worktreePath: "/repo/wt-feature", ref: REF, bucket: "added", offset: 0, limit: 50 })
    ).rejects.toThrow(/expired/);
  });

  it("validates bucket and page bounds", async () => {
    const d = deps();
    await worktreeDataDiff(d, "/repo/wt-feature");
    await expect(
      worktreeDataDiffRows(d, { worktreePath: "/repo/wt-feature", ref: REF, bucket: "nope" as never, offset: 0, limit: 50 })
    ).rejects.toThrow(/invalid row-diff bucket/);
    await expect(
      worktreeDataDiffRows(d, { worktreePath: "/repo/wt-feature", ref: REF, bucket: "added", offset: -1, limit: 50 })
    ).rejects.toThrow(/invalid row-diff page/);
    await expect(
      worktreeDataDiffRows(d, { worktreePath: "/repo/wt-feature", ref: REF, bucket: "added", offset: 0, limit: 0 })
    ).rejects.toThrow(/invalid row-diff page/);
    await expect(
      worktreeDataDiffRows(d, { worktreePath: "/repo/wt-feature", ref: REF, bucket: "added", offset: 0.5 as never, limit: 50 })
    ).rejects.toThrow(/invalid row-diff page/);
  });

  it("errors for a table without row detail", async () => {
    const d = deps();
    await worktreeDataDiff(d, "/repo/wt-feature");
    await expect(
      worktreeDataDiffRows(d, {
        worktreePath: "/repo/wt-feature",
        ref: { schema: "public", table: "nopk" },
        bucket: "added",
        offset: 0,
        limit: 50,
      })
    ).rejects.toThrow(/no row diff available/);
  });

  it("slices the cached PK list by offset/limit and delegates to the engine", async () => {
    const d = deps();
    await worktreeDataDiff(d, "/repo/wt-feature");
    await worktreeDataDiffRows(d, { worktreePath: "/repo/wt-feature", ref: REF, bucket: "added", offset: 1, limit: 2 });
    expect(d.fetchRows).toHaveBeenCalledWith(CONNECTOR, "app_dev", "app_dev_wt_feature", {
      bucket: "added",
      newColumns: ["avatar_id"],
      pkColumns: ["id"],
      pks: [["2"], ["3"]],
      ref: REF,
      sharedColumns: ["id", "email"],
    });
  });
});
