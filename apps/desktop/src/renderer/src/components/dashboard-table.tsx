import { Badge } from "@pg-worktrees/ui/components/badge";
import { EmptyState } from "@pg-worktrees/ui/components/empty-state";
import { cn } from "@pg-worktrees/ui/lib/utils";
import type { OrphanNode, TopologyGraph } from "@shared/domain";
import { memo, useMemo } from "react";
import { useNow } from "../hooks/use-now";
import { relativeTimeFromEpochSeconds } from "../lib/relative-time";
import { LockIcon } from "./icons";
import { MigrationPill, PromotePill, WorktreeStatusDot } from "./status-pill";
import type { SelectionId } from "./topology-canvas";

interface DashboardTableProps {
  graph: TopologyGraph;
  onSelect: (id: SelectionId) => void;
  selectedId: SelectionId;
}

function AheadBehind({ ahead, behind }: { ahead: number | null; behind: number | null }) {
  if (ahead === null || behind === null) {
    return <span className="text-faint text-xs">—</span>;
  }
  if (ahead === 0 && behind === 0) {
    return <span className="text-faint text-xs">in sync</span>;
  }
  return (
    <span className="font-mono text-xs">
      {ahead > 0 ? <span className="text-amber">+{ahead}</span> : null}
      {ahead > 0 && behind > 0 ? <span className="text-faint"> / </span> : null}
      {behind > 0 ? <span className="text-muted-foreground">−{behind}</span> : null}
    </span>
  );
}

function Changes({ count }: { count: number }) {
  if (count === 0) {
    return <span className="text-faint text-xs">—</span>;
  }
  return (
    <span className="inline-flex items-center gap-1 text-amber text-xs">
      <span className="inline-block size-1.5 rounded-full bg-amber" />
      {count}
    </span>
  );
}

// Header cells stay pinned while rows scroll; the inset shadow stands in for a border,
// which would scroll away with the collapsed table borders.
const HEADER_CELL = "sticky top-0 z-10 whitespace-nowrap bg-card px-4 py-2 font-normal shadow-[inset_0_-1px_0_var(--border)]";

export const DashboardTable = memo(function DashboardTable({ graph, onSelect, selectedId }: DashboardTableProps) {
  const now = useNow();
  const sorted = useMemo(() => [...graph.worktrees].sort((a, b) => (b.lastCommitAt ?? 0) - (a.lastCommitAt ?? 0)), [graph.worktrees]);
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
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden bg-card">
      <div className="shrink-0 border-border border-b px-4 py-2.5 font-medium text-foreground text-sm">
        Worktrees ({graph.worktrees.length})
      </div>
      <div className="min-h-0 flex-1 overflow-auto">
        <table className="w-full min-w-[1000px] text-sm">
          <thead>
            <tr className="text-left text-muted-foreground text-xs">
              <th className={HEADER_CELL}>Branch</th>
              <th className={HEADER_CELL}>Last commit</th>
              <th className={HEADER_CELL}>vs main</th>
              <th className={HEADER_CELL}>Changes</th>
              <th className={HEADER_CELL}>Database</th>
              <th className={HEADER_CELL}>Migrations</th>
              <th className={HEADER_CELL}>Promote</th>
              <th className={HEADER_CELL}>Size</th>
              <th className={HEADER_CELL}>Last commit message</th>
            </tr>
          </thead>
          <tbody>
            {sorted.map((wt) => {
              const id = `wt:${wt.path}`;
              return (
                <tr
                  className={cn(
                    "cursor-pointer border-border border-t transition-colors hover:bg-surface-2",
                    selectedId === id && "bg-surface-2"
                  )}
                  key={wt.path}
                  onClick={() => onSelect(id)}
                >
                  <td className="whitespace-nowrap px-4 py-2.5">
                    <div className="flex items-center gap-2">
                      <WorktreeStatusDot dbExists={wt.dbExists} />
                      <span className="text-foreground">{wt.branch ?? "(detached)"}</span>
                    </div>
                  </td>
                  <td className="whitespace-nowrap px-4 py-2.5 text-muted-foreground" title={wt.lastCommitSubject ?? undefined}>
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
                  <td className="whitespace-nowrap px-4 py-2.5 text-muted-foreground">{wt.dbExists ? wt.sizeLabel : "—"}</td>
                  <td
                    className="max-w-[280px] truncate px-4 py-2.5 text-muted-foreground text-xs"
                    title={wt.lastCommitSubject ?? undefined}
                  >
                    {wt.lastCommitSubject ?? "—"}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        {graph.orphans.length > 0 ? <OrphansSection onSelect={onSelect} orphans={graph.orphans} selectedId={selectedId} /> : null}
      </div>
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
  return (
    <div className="border-border border-t">
      <div className="px-4 py-2.5 font-medium text-foreground text-sm">Orphaned databases ({orphans.length})</div>
      {orphans.map((orphan) => (
        <button
          className={cn(
            "flex w-full cursor-pointer items-center gap-3 border-border border-t px-4 py-2.5 text-left transition-colors hover:bg-surface-2",
            selectedId === "orphans" && "bg-surface-2"
          )}
          key={orphan.name}
          onClick={() => onSelect("orphans")}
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
