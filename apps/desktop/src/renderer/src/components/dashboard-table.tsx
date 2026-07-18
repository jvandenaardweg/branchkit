import { Badge } from "@branchkit/ui/components/badge";
import { Button } from "@branchkit/ui/components/button";
import { EmptyState } from "@branchkit/ui/components/empty-state";
import { cn } from "@branchkit/ui/lib/utils";
import type { OrphanNode, TopologyGraph, WorktreeNode } from "@shared/domain";
import { memo, useMemo, useState } from "react";

import { useNow } from "../hooks/use-now";
import { relativeTimeFromEpochSeconds } from "../lib/relative-time";
import { ArrowDownIcon, ArrowUpIcon, ChevronDownIcon, LockIcon } from "./icons";
import { MigrationPill, PromotePill, WorktreeStatusDot } from "./status-pill";
import type { SelectionId } from "./topology-canvas";

interface DashboardTableProps {
  /** Hoisted to the split layout: collapsing hands the freed space back to the canvas pane. */
  expanded: boolean;
  graph: TopologyGraph;
  onSelect: (id: SelectionId) => void;
  onToggleExpanded: () => void;
  selectedId: SelectionId;
}

function AheadBehind({ ahead, behind }: { ahead: number | null; behind: number | null }) {
  if (ahead === null || behind === null) {
    return <span className="text-faint text-xs">—</span>;
  }
  if (ahead === 0 && behind === 0) {
    return <span className="text-faint text-xs">in sync</span>;
  }
  // Ahead/behind is routine drift, not status — stays muted so green/red keep meaning "healthy"/"blocked".
  return (
    <span className="font-mono text-muted-foreground text-xs tabular-nums">
      {ahead > 0 ? `+${ahead}` : null}
      {ahead > 0 && behind > 0 ? <span className="text-faint"> / </span> : null}
      {behind > 0 ? `−${behind}` : null}
    </span>
  );
}

// Muted, not amber: uncommitted files are routine git dirtiness, not a warning state.
function Changes({ count }: { count: number }) {
  if (count === 0) {
    return <span className="text-faint text-xs">—</span>;
  }
  return <span className="font-mono text-muted-foreground text-xs tabular-nums">{count}</span>;
}

// Header cells stay pinned while rows scroll; the inset shadow stands in for a border,
// which would scroll away with the collapsed table borders.
const HEADER_CELL = "sticky top-0 z-10 whitespace-nowrap bg-background px-4 py-2 font-normal shadow-[inset_0_-1px_0_var(--border)]";

type SortKey = "branch" | "changes" | "lastCommit" | "message";

interface SortState {
  dir: "asc" | "desc";
  key: SortKey;
}

// Comparators return the ascending order; the header flips the sign for a descending sort.
const SORT_COMPARATORS: Record<SortKey, (a: WorktreeNode, b: WorktreeNode) => number> = {
  branch: (a, b) => (a.branch ?? "").localeCompare(b.branch ?? ""),
  changes: (a, b) => a.dirtyCount - b.dirtyCount,
  lastCommit: (a, b) => (a.lastCommitAt ?? 0) - (b.lastCommitAt ?? 0),
  message: (a, b) => (a.lastCommitSubject ?? "").localeCompare(b.lastCommitSubject ?? ""),
};

// The direction a freshly-picked column sorts in: recency/counts read high-first, names A→Z.
const SORT_DEFAULT_DIR: Record<SortKey, "asc" | "desc"> = {
  branch: "asc",
  changes: "desc",
  lastCommit: "desc",
  message: "asc",
};

/** A sortable column header: clicking toggles direction (or activates the column), with `aria-sort` + a direction arrow on the active one. */
function SortHeader({
  label,
  onSort,
  sort,
  sortKey,
}: {
  label: string;
  onSort: (key: SortKey) => void;
  sort: SortState;
  sortKey: SortKey;
}) {
  const active = sort.key === sortKey;
  return (
    <th aria-sort={active ? (sort.dir === "asc" ? "ascending" : "descending") : "none"} className={HEADER_CELL} scope="col">
      <button
        className="-mx-1 flex cursor-pointer items-center gap-1 rounded px-1 outline-none transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
        onClick={() => onSort(sortKey)}
        type="button"
      >
        {label}
        {active ? (
          sort.dir === "asc" ? (
            <ArrowUpIcon aria-hidden className="size-3" />
          ) : (
            <ArrowDownIcon aria-hidden className="size-3" />
          )
        ) : null}
      </button>
    </th>
  );
}

export const DashboardTable = memo(function DashboardTable({
  expanded,
  graph,
  onSelect,
  onToggleExpanded,
  selectedId,
}: DashboardTableProps) {
  const now = useNow();
  const [sort, setSort] = useState<SortState>({ dir: "desc", key: "lastCommit" });
  // Toggle direction when re-clicking the active column; otherwise switch to the new column's natural default.
  const onSort = (key: SortKey) =>
    setSort((prev) => (prev.key === key ? { dir: prev.dir === "asc" ? "desc" : "asc", key } : { dir: SORT_DEFAULT_DIR[key], key }));
  const sorted = useMemo(() => {
    const compare = SORT_COMPARATORS[sort.key];
    const factor = sort.dir === "asc" ? 1 : -1;
    return [...graph.worktrees].sort((a, b) => factor * compare(a, b));
  }, [graph.worktrees, sort]);
  if (graph.worktrees.length === 0 && graph.orphans.length === 0) {
    return (
      <EmptyState
        className="min-h-0 flex-1"
        title={
          <>
            No linked worktrees. Add one with <code className="text-foreground">git worktree add</code>.
          </>
        }
        variant="card"
      />
    );
  }

  return (
    <div className={cn("flex min-h-0 flex-col overflow-hidden bg-card", expanded ? "flex-1" : "shrink-0")}>
      <div className="flex shrink-0 items-center gap-2 border-border border-b px-4 py-1.5">
        <span className="min-w-0 flex-1 truncate font-medium text-foreground text-sm">Worktrees ({graph.worktrees.length})</span>
        <Button
          aria-expanded={expanded}
          aria-label={expanded ? "Collapse worktrees" : "Expand worktrees"}
          className="shrink-0"
          onClick={onToggleExpanded}
          size="sm"
          square
          variant="secondary"
        >
          <ChevronDownIcon className={cn(!expanded && "rotate-180")} />
        </Button>
      </div>
      {expanded ? (
        <div className="min-h-0 flex-1 overflow-auto bg-background">
          {/* role=grid (the ARIA pattern for interactive tables): rows here are selectable,
              and aria-selected is only valid on rows inside a grid, not a plain table. */}
          {/* oxlint-disable-next-line jsx-a11y/no-noninteractive-element-to-interactive-role */}
          <table aria-label="Worktrees" className="w-full min-w-[1000px] text-sm" role="grid">
            <thead>
              <tr className="text-left text-muted-foreground text-xs">
                <SortHeader label="Branch" onSort={onSort} sort={sort} sortKey="branch" />
                <SortHeader label="Last commit" onSort={onSort} sort={sort} sortKey="lastCommit" />
                <th className={HEADER_CELL} scope="col">
                  branch vs main
                </th>
                <SortHeader label="Uncommitted" onSort={onSort} sort={sort} sortKey="changes" />
                <th className={HEADER_CELL} scope="col">
                  Database
                </th>
                <th className={HEADER_CELL} scope="col">
                  Migrations
                </th>
                <th className={HEADER_CELL} scope="col">
                  Promote
                </th>
                <th className={HEADER_CELL} scope="col">
                  Size
                </th>
                <SortHeader label="Last commit message" onSort={onSort} sort={sort} sortKey="message" />
              </tr>
            </thead>
            <tbody>
              {sorted.length === 0 ? (
                <tr className="border-border border-t">
                  <td className="px-4 py-3 text-muted-foreground text-xs" colSpan={9}>
                    No worktrees.
                  </td>
                </tr>
              ) : null}
              {sorted.map((wt, index) => {
                const id = `wt:${wt.path}`;
                const selected = selectedId === id;
                return (
                  <tr
                    aria-selected={selected}
                    className={cn(
                      "cursor-pointer outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
                      // Row separators only between rows — the first row sits flush under the header.
                      index > 0 && "border-border border-t",
                      // Selected reads a step brighter than the hover fill, so it never looks merely hovered —
                      // but at 80% so it doesn't glare against the darkened table body.
                      selected ? "bg-surface-3/80" : "hover:bg-surface-2"
                    )}
                    key={wt.path}
                    onClick={() => onSelect(id)}
                    onKeyDown={(event) => {
                      if (event.key === "Enter" || event.key === " ") {
                        event.preventDefault();
                        onSelect(id);
                      }
                    }}
                    tabIndex={0}
                  >
                    <td className="whitespace-nowrap px-4 py-2.5">
                      <div className="flex items-center gap-2">
                        <WorktreeStatusDot dbExists={wt.dbExists} />
                        <span className="text-foreground">{wt.branch ?? "(detached)"}</span>
                      </div>
                    </td>
                    <td
                      className="whitespace-nowrap px-4 py-2.5 text-muted-foreground tabular-nums"
                      // Absolute time on hover, like every other relative timestamp (the subject has its own column).
                      title={wt.lastCommitAt === null ? undefined : new Date(wt.lastCommitAt * 1000).toLocaleString()}
                    >
                      {wt.lastCommitAt === null ? "—" : relativeTimeFromEpochSeconds(wt.lastCommitAt, now)}
                    </td>
                    <td className="whitespace-nowrap px-4 py-2.5">
                      <AheadBehind ahead={wt.ahead} behind={wt.behind} />
                    </td>
                    <td className="whitespace-nowrap px-4 py-2.5">
                      <Changes count={wt.dirtyCount} />
                    </td>
                    <td className="whitespace-nowrap px-4 py-2.5 font-mono text-muted-foreground text-xs">
                      {wt.dbExists ? (
                        <span className="inline-flex items-center gap-1.5" title={wt.meta.protectedAt ? "Protected" : undefined}>
                          {wt.meta.protectedAt ? <LockIcon className="size-3 shrink-0 text-green" /> : null}
                          {wt.dbName}
                        </span>
                      ) : (
                        "—"
                      )}
                    </td>
                    <td className="whitespace-nowrap px-4 py-2.5">
                      <MigrationPill migrations={wt.migrations} />
                    </td>
                    <td className="whitespace-nowrap px-4 py-2.5">
                      <PromotePill dbExists={wt.dbExists} migrations={wt.migrations} />
                    </td>
                    <td className="whitespace-nowrap px-4 py-2.5 text-muted-foreground tabular-nums">{wt.dbExists ? wt.sizeLabel : "—"}</td>
                    {/* Truncate on an inner div, not the td: overflow:hidden on a border-collapse
                      cell clips its half of the shared border, which reads fainter on hover. */}
                    <td className="px-4 py-2.5 text-muted-foreground text-xs" title={wt.lastCommitSubject ?? undefined}>
                      <div className="max-w-[280px] truncate">{wt.lastCommitSubject ?? "—"}</div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          {graph.orphans.length > 0 ? <OrphansSection onSelect={onSelect} orphans={graph.orphans} selectedId={selectedId} /> : null}
        </div>
      ) : null}
    </div>
  );
});

/**
 * Compact listing of databases no worktree claims. Rows select the orphans node —
 * the detail panel owns the drop/protect actions, matching how backups work.
 */
function OrphansSection({
  onSelect,
  orphans,
  selectedId,
}: {
  onSelect: (id: SelectionId) => void;
  orphans: OrphanNode[];
  selectedId: SelectionId;
}) {
  // Each row selects its own orphan (`orphan:<name>`), which the detail pane scrolls to
  // and highlights; the section header stands for the group node (canvas "orphans").
  return (
    <div className="border-border border-t">
      <div
        className={cn(
          "relative px-4 py-2.5 font-medium text-foreground text-sm",
          (selectedId === "orphans" || selectedId?.startsWith("orphan:")) && "bg-surface-3/80"
        )}
      >
        Orphaned databases ({orphans.length})
      </div>
      {orphans.map((orphan) => (
        <button
          className={cn(
            "flex w-full cursor-pointer items-center gap-3 border-border border-t px-4 py-2.5 text-left outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
            selectedId === `orphan:${orphan.name}` ? "bg-surface-3/80" : "hover:bg-surface-2"
          )}
          key={orphan.name}
          onClick={() => onSelect(`orphan:${orphan.name}`)}
          type="button"
        >
          <span className="min-w-0 truncate font-mono text-muted-foreground text-xs">{orphan.name}</span>
          {orphan.meta.protectedAt ? <Badge tone="green">protected</Badge> : null}
          {orphan.connections > 0 ? <Badge tone="amber">{orphan.connections} conn</Badge> : null}
          <span className="ml-auto whitespace-nowrap text-muted-foreground text-xs">{orphan.sizeLabel}</span>
        </button>
      ))}
    </div>
  );
}
