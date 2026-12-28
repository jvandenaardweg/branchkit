/**
 * On-demand data diff of one worktree DB against the CURRENT base — the data
 * companion to {@link ./migration-diff}. Computing is expensive (it scans both
 * databases), so results are cached per (project, worktree) with an in-flight
 * dedupe: the promote dialog and the detail section opening simultaneously share
 * one compute, and every waiter receives progress. The cache is invalidated by
 * {@link invalidateDataDiffCache}, wired to every action run in action-service
 * (any action may mutate a database — a blanket clear is simpler than a
 * kind-allowlist that would rot), which also pre-aborts running computes so a
 * promote/drop terminating connections reads as a clean cancellation, not a raw
 * server error.
 *
 * Same trust model as the schema diff: the renderer-supplied path must be an
 * exact non-main match in the project's own `git worktree list`.
 */
import {
  computeDataDiff,
  DATA_DIFF_CANCELLED,
  type DataDiff,
  type DataDiffDetail,
  type DataDiffProgress,
  type DataDiffRowPage,
  type DataDiffTableRef,
  fetchRowDiffPage,
  type RowDiffBucket,
  tableKey,
} from "@branchkit/core/data-diff";
import type { PgConnector } from "@branchkit/core/pg-ports";
import type { NamingConfig } from "@branchkit/core/worktree-naming";
import { listedWorktreeDb } from "@branchkit/node/checkout";
import type { WorktreeInfo } from "@branchkit/node/git";

import type { DataDiffPayload } from "../shared/api";
import { requireLinkedWorktree } from "./linked-worktree";

export interface DataDiffDeps {
  /** Engine override for tests; defaults to core's computeDataDiff. */
  compute?: typeof computeDataDiff;
  connector: PgConnector;
  /** Engine override for tests; defaults to core's fetchRowDiffPage. */
  fetchRows?: typeof fetchRowDiffPage;
  /** `token`: the worktree's link token, when the listing read it. */
  listWorktrees(): Promise<Array<WorktreeInfo & { token?: string | null }>>;
  naming: NamingConfig;
  projectId: string;
}

export interface DataDiffRunOptions {
  onProgress?: (progress: DataDiffProgress) => void;
  /** Drop the cached entry and recompute. */
  refresh?: boolean;
  signal?: AbortSignal;
}

interface CacheEntry {
  computedAtMs: number;
  /** Per-table PK bucket lists backing the drill-down. Never crosses IPC. */
  detail: DataDiffDetail;
  summary: DataDiff;
}

interface InFlight {
  controller: AbortController;
  promise: Promise<CacheEntry>;
  /** Progress fan-out: every concurrent waiter's sink receives the events. */
  sinks: Set<(progress: DataDiffProgress) => void>;
  /** Callers still interested; a cancel only aborts the engine when the LAST one leaves. */
  waiters: number;
}

const cache = new Map<string, CacheEntry>();
const inFlight = new Map<string, InFlight>();
/**
 * Bumped by every invalidation. A compute only caches its result when the epoch it
 * started under is still current — otherwise a scan that was already past its last
 * abort checkpoint when an action invalidated would resolve afterwards and
 * repopulate the cache with pre-action state.
 */
let cacheEpoch = 0;

function cacheKey(projectId: string, worktreePath: string): string {
  return `${projectId}\u0000${worktreePath}`;
}

/**
 * Clear cached diffs (and abort running computes) for a project — or for
 * everything when no project is given (tests). Called on every action start
 * (pre-abort) and completion (the action may have changed either database).
 */
export function invalidateDataDiffCache(projectId?: string): void {
  cacheEpoch += 1;

  // Deleting during Map iteration is safe; the in-flight entries remove themselves
  // asynchronously when their aborted compute settles.
  for (const key of cache.keys()) {
    if (projectId === undefined || key.startsWith(`${projectId}\u0000`)) {
      cache.delete(key);
    }
  }

  for (const [key, entry] of inFlight.entries()) {
    if (projectId === undefined || key.startsWith(`${projectId}\u0000`)) {
      entry.controller.abort();
    }
  }
}

async function requireWorktree(deps: DataDiffDeps, worktreePath: string): Promise<WorktreeInfo & { token?: string | null }> {
  return requireLinkedWorktree(await deps.listWorktrees(), worktreePath, "data diff");
}

const EMPTY_TOTALS = { addedRows: 0, baseRowsLost: 0, changedRows: 0, removedRows: 0, tablesDiffering: 0 };

export async function worktreeDataDiff(deps: DataDiffDeps, worktreePath: string, opts: DataDiffRunOptions = {}): Promise<DataDiffPayload> {
  const target = await requireWorktree(deps, worktreePath);
  // Resolved before the abort check below: everything from there to the in-flight
  // registration must stay synchronous so concurrent callers share one compute.
  const linkedDb = await listedWorktreeDb(deps.connector, deps.naming, await deps.listWorktrees(), target);

  // The caller's cancel can land while the guard's git call above is in flight, and an
  // already-aborted signal never fires 'abort' for a listener added later — so check
  // explicitly here. Everything between this check and the listener registration below
  // is synchronous, so no abort can slip through unobserved.
  if (opts.signal?.aborted) {
    throw new Error(DATA_DIFF_CANCELLED);
  }

  // No database (not provisioned yet, or its name is another worktree's) — nothing to compare (mirrors the schema diff).
  if (linkedDb === null) {
    return {
      computedAtMs: Date.now(),
      fromCache: false,
      summary: { computedAt: new Date().toISOString(), tables: [], totals: EMPTY_TOTALS },
    };
  }

  const key = cacheKey(deps.projectId, worktreePath);

  if (opts.refresh) {
    cache.delete(key);
  }

  const cached = cache.get(key);

  if (cached) {
    return { computedAtMs: cached.computedAtMs, fromCache: true, summary: cached.summary };
  }

  let running = inFlight.get(key);

  // A doomed run (last waiter cancelled, abort not yet observed at an engine
  // checkpoint) must not be joined — the new caller would inherit a cancellation it
  // never asked for. Start fresh; the doomed run's finally only deletes itself.
  if (running?.controller.signal.aborted) {
    running = undefined;
  }

  if (!running) {
    const controller = new AbortController();
    const sinks = new Set<(progress: DataDiffProgress) => void>();
    const compute = deps.compute ?? computeDataDiff;
    const dbName = linkedDb;
    const startEpoch = cacheEpoch;

    const promise = compute(deps.connector, deps.naming.baseDbName, dbName, {
      onProgress: (progress) => {
        for (const sink of sinks) {
          sink(progress);
        }
      },
      signal: controller.signal,
    })
      .then((result) => {
        const cacheEntry: CacheEntry = { computedAtMs: Date.now(), detail: result.detail, summary: result.summary };

        // Don't cache a result nobody wants (aborted) or that predates an
        // invalidation (the databases may have changed under the scan).
        if (!controller.signal.aborted && cacheEpoch === startEpoch) {
          cache.set(key, cacheEntry);
        }

        return cacheEntry;
      })
      .finally(() => {
        // Guarded by the run's unique controller: a doomed run settling late must
        // not evict the fresh entry that replaced it under the same key.
        if (inFlight.get(key)?.controller === controller) {
          inFlight.delete(key);
        }
      });

    // Swallow the rejection on the shared promise so an abort with zero remaining
    // waiters doesn't surface as an unhandled rejection; each caller still awaits
    // (and rejects) via its own branch below.
    promise.catch(() => {});
    running = { controller, promise, sinks, waiters: 0 };
    inFlight.set(key, running);
  }

  const shared = running;

  shared.waiters += 1;

  if (opts.onProgress) {
    shared.sinks.add(opts.onProgress);
  }

  // A cancel means THIS caller stopped caring (dialog closed, view unmounted) —
  // the compute survives while anyone else still waits, and its result caches.
  const abortListener = () => {
    shared.waiters -= 1;

    if (shared.waiters <= 0) {
      shared.controller.abort();
    }
  };

  opts.signal?.addEventListener("abort", abortListener, { once: true });

  try {
    const entry = await shared.promise;

    return { computedAtMs: entry.computedAtMs, fromCache: false, summary: entry.summary };
  } finally {
    opts.signal?.removeEventListener("abort", abortListener);

    if (opts.onProgress) {
      shared.sinks.delete(opts.onProgress);
    }
  }
}

/** One page of a cached data diff's row bucket for one table. */
export interface DataDiffRowsRequest {
  bucket: RowDiffBucket;
  limit: number;
  offset: number;
  ref: DataDiffTableRef;
  worktreePath: string;
}

export async function worktreeDataDiffRows(
  deps: DataDiffDeps,
  { worktreePath, ref, bucket, offset, limit }: DataDiffRowsRequest
): Promise<DataDiffRowPage> {
  const target = await requireWorktree(deps, worktreePath);

  if (!target.branch) {
    return { pksInPage: 0, rows: [] };
  }

  if (bucket !== "added" && bucket !== "changed" && bucket !== "removed") {
    throw new Error(`invalid row-diff bucket: ${String(bucket)}`);
  }

  if (!Number.isInteger(offset) || offset < 0 || !Number.isInteger(limit) || limit < 1 || limit > 500) {
    throw new Error(`invalid row-diff page: offset=${String(offset)} limit=${String(limit)}`);
  }

  const entry = cache.get(cacheKey(deps.projectId, worktreePath));

  if (!entry) {
    throw new Error("data diff expired — refresh the comparison first");
  }

  const detail = entry.detail[tableKey({ schema: ref.schema, table: ref.table })];

  if (!detail) {
    throw new Error(`no row diff available for "${ref.schema}"."${ref.table}"`);
  }

  const pks = detail[bucket].slice(offset, offset + limit);
  const fetchRows = deps.fetchRows ?? fetchRowDiffPage;
  const dbName = await listedWorktreeDb(deps.connector, deps.naming, await deps.listWorktrees(), target);

  if (dbName === null) {
    throw new Error("this worktree has no database to page rows from");
  }

  return fetchRows(deps.connector, deps.naming.baseDbName, dbName, {
    bucket,
    newColumns: [...detail.newColumns.keys()],
    pkColumns: detail.pkColumns,
    pks,
    ref: detail.ref,
    sharedColumns: detail.sharedColumns,
  });
}
