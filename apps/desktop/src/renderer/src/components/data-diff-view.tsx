import { dataDiffSummaryLine, dataDiffTableName } from "@branchkit/core/promote-presentation";
import { Badge } from "@branchkit/ui/components/badge";
import { Button } from "@branchkit/ui/components/button";
import { Collapsible } from "@branchkit/ui/components/collapsible";
import { EmptyState } from "@branchkit/ui/components/empty-state";
import { Notice } from "@branchkit/ui/components/notice";
import { Spinner } from "@branchkit/ui/components/spinner";
import { cn } from "@branchkit/ui/lib/utils";
import type { DataDiffPayload } from "@shared/api";
import type { DataDiffProgress, DataDiffTableRef, RowDiff, RowDiffBucket, TableDataDiff, WorktreeNode } from "@shared/domain";
import { useEffect, useState } from "react";

import { useNow } from "../hooks/use-now";
import { relativeTime } from "../lib/relative-time";
import { RefreshIcon } from "./icons";

const TONE_TEXT = { amber: "text-amber", green: "text-green", red: "text-red" } as const;

/** Drill-down page size; matches main's per-request limit ceiling comfortably. */
const ROW_PAGE = 50;

function formatCount(value: number): string {
  return value.toLocaleString("en-US");
}

function progressLabel(progress: DataDiffProgress | null): string {
  if (!progress || progress.phase === "enumerate") {
    return "Comparing with base — listing tables…";
  }

  const table = progress.table ? ` ${progress.table}` : "";

  return `Comparing${table} — ${progress.tablesDone}/${progress.tablesTotal} tables…`;
}

/**
 * The Data view of the review-changes screen: which tables' content differs from
 * the CURRENT base (exact counts, computed on demand and cached in main), with a
 * PK-matched row-level drill-down per table. Advisory only — nothing here gates
 * promote; the headline warning is the base rows a promote would discard.
 */
export function DataDiffView({ projectId, worktree }: { projectId: string; worktree: WorktreeNode }) {
  const now = useNow(30_000);
  const [payload, setPayload] = useState<DataDiffPayload | null>(null);
  const [progress, setProgress] = useState<DataDiffProgress | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  // Bump to refetch (Refresh recomputes; the initial load may be served from main's
  // cache). The effect owns the fetch so cleanup can cancel a stale run.
  const [reload, setReload] = useState({ key: 0, refresh: false });
  const refresh = () => setReload((prior) => ({ key: prior.key + 1, refresh: true }));

  useEffect(() => {
    let cancelled = false;

    setLoading(true);
    setError(null);
    setProgress(null);

    const handle = window.api.dataDiff(projectId, worktree.path, {
      onProgress: (event) => {
        if (!cancelled) {
          setProgress(event);
        }
      },
      refresh: reload.refresh,
    });

    handle.done.then(
      (result) => {
        if (cancelled) {
          return;
        }

        // null = the run was cancelled in main (an action invalidated it mid-compute).
        if (result) {
          setPayload(result);
        } else {
          setError("Comparison cancelled.");
        }

        setLoading(false);
      },
      (err: unknown) => {
        if (cancelled) {
          return;
        }

        setError(err instanceof Error ? err.message : "Could not compare data with base.");
        setLoading(false);
      }
    );

    return () => {
      cancelled = true;
      // Tell main this waiter left; the compute only aborts when nobody else waits.
      handle.cancel();
    };
  }, [projectId, worktree.path, reload]);

  const line = payload ? dataDiffSummaryLine(payload.summary) : null;

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex items-center justify-between gap-3 px-6 pt-3">
        <div className="flex min-w-0 items-center gap-2 text-xs">
          {loading || !line ? (
            <span className="truncate text-faint">{loading ? progressLabel(progress) : null}</span>
          ) : (
            <>
              <span className={cn("truncate font-medium", TONE_TEXT[line.tone])}>{line.text}</span>
              <span className="shrink-0 text-faint" title={payload ? new Date(payload.computedAtMs).toLocaleString() : undefined}>
                · computed {payload ? relativeTime(payload.computedAtMs, now) : ""}
              </span>
            </>
          )}
        </div>
        <Button aria-label="Refresh" disabled={loading} onClick={refresh} size="sm" square variant="outline">
          {loading ? <Spinner aria-hidden className="size-3.5" /> : <RefreshIcon />}
        </Button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto p-6 pt-3">
        <DataDiffBody error={error} loading={loading} onRetry={refresh} payload={payload} projectId={projectId} worktree={worktree} />
      </div>
    </div>
  );
}

function DataDiffBody({
  error,
  loading,
  onRetry,
  payload,
  projectId,
  worktree,
}: {
  error: string | null;
  loading: boolean;
  onRetry: () => void;
  payload: DataDiffPayload | null;
  projectId: string;
  worktree: WorktreeNode;
}) {
  if (loading) {
    return <DataDiffLoading />;
  }

  if (error) {
    return (
      <Notice className="flex flex-col items-start gap-2" tone="red">
        <span>{error}</span>
        <Button onClick={onRetry} size="sm" variant="outline">
          Retry
        </Button>
      </Notice>
    );
  }

  if (!payload) {
    return null;
  }

  const { tables, totals } = payload.summary;

  if (totals.tablesDiffering === 0) {
    return <EmptyState description="Every table's content matches the current base." title="No data changes" />;
  }

  const differing = tables.filter((table) => table.status !== "identical");
  const identicalCount = tables.length - differing.length;

  return (
    <div className="flex flex-col gap-4">
      {totals.baseRowsLost > 0 ? (
        <Notice tone="red">
          {formatCount(totals.baseRowsLost)} row{totals.baseRowsLost === 1 ? "" : "s"} exist
          {totals.baseRowsLost === 1 ? "s" : ""} in base but not in this branch — promoting discards them. (A backup of base is taken
          first.)
        </Notice>
      ) : null}
      <div className="flex flex-col gap-2">
        <p className="text-faint text-xs">
          {differing.length} of {tables.length} table{tables.length === 1 ? "" : "s"} differ{differing.length === 1 ? "s" : ""} from base
        </p>
        <div className="divide-y divide-border border-border border-t border-b">
          {differing.map((table) => (
            <DiffTableRow
              key={`${table.ref.schema}.${table.ref.table}`}
              onStale={onRetry}
              projectId={projectId}
              table={table}
              worktreePath={worktree.path}
            />
          ))}
        </div>
        {identicalCount > 0 ? (
          <p className="text-faint text-xs">
            {identicalCount} table{identicalCount === 1 ? "" : "s"} identical
          </p>
        ) : null}
      </div>
    </div>
  );
}

/** Table-list skeleton shown while the diff computes (progress rides the header line). */
function DataDiffLoading() {
  return (
    <div aria-busy="true" className="flex animate-pulse flex-col gap-2 motion-reduce:animate-none" role="status">
      <span className="sr-only">Comparing data with base…</span>
      <div className="h-3 w-44 rounded bg-surface-3" />
      <div className="divide-y divide-border border-border border-t border-b">
        {[0, 1, 2, 3].map((row) => (
          <div className="flex items-center gap-2 py-2.5 pl-3" key={row}>
            <div className="h-3 w-48 rounded bg-surface-2" />
            <div className="h-3 w-24 rounded bg-surface-2" />
          </div>
        ))}
      </div>
    </div>
  );
}

/** Row-count transition (`1,204 → 993 rows`) or the single side that exists. */
function rowCountLabel(table: TableDataDiff): string {
  const { base, worktree } = table.rowCount;

  if (base !== null && worktree !== null) {
    return base === worktree ? `${formatCount(base)} rows` : `${formatCount(base)} → ${formatCount(worktree)} rows`;
  }

  const only = base ?? worktree ?? 0;

  return `${formatCount(only)} row${only === 1 ? "" : "s"}`;
}

/** Why a differing table has no row drill-down (mode ≠ "rows"). */
function countsOnlyReason(table: TableDataDiff): string | null {
  if (table.mode === "too-large") {
    return "too large — counts only";
  }

  if (table.status === "differs" && table.pk === null) {
    return "no primary key — counts only";
  }

  return null;
}

function DiffTableRow({
  onStale,
  projectId,
  table,
  worktreePath,
}: {
  onStale: () => void;
  projectId: string;
  table: TableDataDiff;
  worktreePath: string;
}) {
  const name = dataDiffTableName(table.ref);
  const reason = countsOnlyReason(table);

  const drift =
    table.columnsOnlyInBase.length > 0 || table.columnsOnlyInWorktree.length > 0
      ? [
          table.columnsOnlyInWorktree.length > 0 ? `columns only here: ${table.columnsOnlyInWorktree.join(", ")}` : null,
          table.columnsOnlyInBase.length > 0 ? `columns only in base: ${table.columnsOnlyInBase.join(", ")}` : null,
        ]
          .filter(Boolean)
          .join(" · ")
      : null;

  const label = (
    <span className="flex min-w-0 flex-1 items-center gap-2 py-0.5">
      <span className="min-w-0 truncate font-mono text-foreground text-sm" title={name}>
        {name}
      </span>
      {table.status === "new" ? <Badge tone="green">new table</Badge> : null}
      {table.status === "dropped" ? <Badge tone="red">only in base</Badge> : null}
      {table.counts && table.counts.added > 0 ? <Badge tone="green">+{formatCount(table.counts.added)}</Badge> : null}
      {table.counts && table.counts.changed > 0 ? <Badge tone="amber">~{formatCount(table.counts.changed)}</Badge> : null}
      {table.counts && table.counts.removed > 0 ? <Badge tone="red">−{formatCount(table.counts.removed)}</Badge> : null}
      <span className="ml-auto shrink-0 text-faint text-xs tabular-nums">{rowCountLabel(table)}</span>
      {reason ? <span className="shrink-0 text-faint text-xs">{reason}</span> : null}
    </span>
  );

  // Only common tables with computed row buckets can drill down; NEW/DROPPED and
  // counts-only tables render as plain rows.
  const expandable = table.mode === "rows" && table.counts !== null && table.status === "differs";

  return (
    <div className="py-1.5 pl-3">
      {expandable ? (
        <Collapsible label={label}>
          {drift ? <p className="text-faint text-xs">{drift}</p> : null}
          <TableRowDiff onStale={onStale} projectId={projectId} table={table} worktreePath={worktreePath} />
        </Collapsible>
      ) : (
        <div className="flex flex-col gap-1">
          <span className="flex items-center gap-1 text-xs">{label}</span>
          {drift ? <p className="text-faint text-xs">{drift}</p> : null}
        </div>
      )}
    </div>
  );
}

const BUCKETS: Array<{ bucket: RowDiffBucket; heading: string; tone: "amber" | "green" | "red" }> = [
  { bucket: "removed", heading: "Only in base — removed by promote", tone: "red" },
  { bucket: "added", heading: "Only in this branch — added by promote", tone: "green" },
  { bucket: "changed", heading: "Changed", tone: "amber" },
];

function TableRowDiff({
  onStale,
  projectId,
  table,
  worktreePath,
}: {
  /** Main's cached PK lists were invalidated (an action ran) — recompute the whole view. */
  onStale: () => void;
  projectId: string;
  table: TableDataDiff;
  worktreePath: string;
}) {
  const counts = table.counts;

  if (!counts) {
    return null;
  }

  return (
    <div className="flex flex-col gap-3">
      {BUCKETS.filter(({ bucket }) => counts[bucket] > 0).map(({ bucket, heading, tone }) => (
        <BucketRows
          bucket={bucket}
          heading={heading}
          key={bucket}
          onStale={onStale}
          projectId={projectId}
          tableRef={table.ref}
          tone={tone}
          total={counts[bucket]}
          worktreePath={worktreePath}
        />
      ))}
      {table.truncated ? <p className="text-faint text-xs">Large diff — at most 5,000 rows are listed per bucket.</p> : null}
    </div>
  );
}

function BucketRows({
  bucket,
  heading,
  onStale,
  projectId,
  tableRef,
  tone,
  total,
  worktreePath,
}: {
  bucket: RowDiffBucket;
  heading: string;
  onStale: () => void;
  projectId: string;
  tableRef: DataDiffTableRef;
  tone: "amber" | "green" | "red";
  total: number;
  worktreePath: string;
}) {
  const [rows, setRows] = useState<KeyedRowDiff[]>([]);
  // PKs consumed so far — NOT rows.length: rows can vanish from the live databases
  // between compute and fetch, and a shrunken page must not skew later offsets.
  const [offset, setOffset] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  // End of data = the server's PK slice (not the row result) came back short.
  const [exhausted, setExhausted] = useState(false);

  const loadPage = (from: number) => {
    setLoading(true);
    setError(null);

    window.api.dataDiffRows(projectId, worktreePath, tableRef, bucket, from, ROW_PAGE).then(
      (page) => {
        // The React key is computed once per row on arrival, not per row per render
        // (the accumulated list re-renders on every "Load more" append).
        setRows((prior) => [...prior, ...page.rows.map((row) => ({ ...row, pkKey: JSON.stringify(row.pk) }))]);
        setOffset(from + page.pksInPage);
        setExhausted(page.pksInPage < ROW_PAGE);
        setLoading(false);
      },
      (err: unknown) => {
        const message = err instanceof Error ? err.message : "Could not load rows.";

        // An action invalidated main's cached PK lists mid-browse; recompute the whole
        // view instead of stranding a summary whose drill-down is gone.
        if (message.includes("data diff expired")) {
          onStale();

          return;
        }

        setError(message);
        setLoading(false);
      }
    );
  };

  useEffect(() => {
    setRows([]);
    setOffset(0);
    setExhausted(false);
    loadPage(0);
    // The ref/bucket identify the fetch; loadPage is stable per identity by construction.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId, worktreePath, tableRef.schema, tableRef.table, bucket]);

  const hasMore = !exhausted && offset < total;

  return (
    <div className="flex flex-col gap-1.5">
      <span className={cn("text-xs", TONE_TEXT[tone])}>
        {heading} ({formatCount(total)})
      </span>
      {rows.length > 0 ? <RowDiffTable bucket={bucket} rows={rows} /> : null}
      {error ? <p className="text-red text-xs">{error}</p> : null}
      {loading ? <p className="text-faint text-xs">Loading rows…</p> : null}
      {!loading && hasMore ? (
        <div className="flex items-center gap-2 text-faint text-xs">
          <span>
            Showing {formatCount(rows.length)} of {formatCount(total)}
          </span>
          <Button onClick={() => loadPage(offset)} size="sm" variant="ghost">
            Load more
          </Button>
        </div>
      ) : null}
    </div>
  );
}

const MARKER: Record<RowDiffBucket, { className: string; glyph: string }> = {
  added: { className: "text-green", glyph: "+" },
  changed: { className: "text-amber", glyph: "~" },
  removed: { className: "text-red", glyph: "−" },
};

/** A NULL cell — visually distinct from the empty string. */
function NullValue() {
  return <span className="text-faint italic">∅</span>;
}

function CellValue({ value }: { value: string | null }) {
  if (value === null) {
    return <NullValue />;
  }

  // Always set title: truncation is by pixel width (max-w-64), so short-but-wide values clip too.
  return (
    <span className="inline-block max-w-64 truncate align-bottom" title={value}>
      {value}
    </span>
  );
}

/** One cell: `old → new` when the sides differ (changed bucket), else the single side. */
function DiffCell({ base, bucket, worktree }: { base: string | null; bucket: RowDiffBucket; worktree: string | null }) {
  if (bucket === "changed" && base !== worktree) {
    return (
      <span className="whitespace-nowrap">
        <span className="text-faint">
          <CellValue value={base} />
        </span>
        <span className="px-1 text-faint">→</span>
        <span className="text-foreground">
          <CellValue value={worktree} />
        </span>
      </span>
    );
  }

  const value = bucket === "removed" ? base : worktree;

  return <CellValue value={value} />;
}

/** A drill-down row with its render key precomputed at page arrival. */
type KeyedRowDiff = RowDiff & { pkKey: string };

function RowDiffTable({ bucket, rows }: { bucket: RowDiffBucket; rows: KeyedRowDiff[] }) {
  const first = rows[0];
  const pkColumns = Object.keys(first.pk);
  const valueColumns = Object.keys(first.worktree ?? first.base ?? {});
  const marker = MARKER[bucket];

  return (
    <div className="overflow-x-auto rounded-md bg-surface-2">
      <table className="w-full text-left font-mono text-xs">
        <thead>
          <tr className="text-faint">
            <th className="w-6 px-2 py-1.5 font-normal" scope="col">
              <span className="sr-only">change</span>
            </th>
            {pkColumns.map((column) => (
              <th className="px-2 py-1.5 font-normal" key={column} scope="col">
                {column}
              </th>
            ))}
            {valueColumns.map((column) => (
              <th className="px-2 py-1.5 font-normal" key={column} scope="col">
                {column}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y divide-border">
          {rows.map((row) => (
            <tr key={row.pkKey}>
              <td className={cn("select-none px-2 py-1", marker.className)}>{marker.glyph}</td>
              {pkColumns.map((column) => (
                <td className="px-2 py-1 text-muted-foreground tabular-nums" key={column}>
                  {row.pk[column]}
                </td>
              ))}
              {valueColumns.map((column) => (
                <td className="px-2 py-1 text-foreground" key={column}>
                  <DiffCell base={row.base?.[column] ?? null} bucket={bucket} worktree={row.worktree?.[column] ?? null} />
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
