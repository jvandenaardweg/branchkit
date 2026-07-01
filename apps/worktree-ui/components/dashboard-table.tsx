"use client";

import { MigrationPill, PromotePill, WorktreeStatusDot } from "@/components/status-pill";
import { cn } from "@/lib/cn";
import type { TopologyGraph } from "@/lib/types";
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
      {behind > 0 ? <span className="text-muted">−{behind}</span> : null}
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

export function DashboardTable({ graph, onSelect, selectedId }: DashboardTableProps) {
  if (graph.worktrees.length === 0) {
    return (
      <div className="rounded-2xl border border-line bg-panel p-8 text-center text-muted text-sm">
        No linked worktrees. Add one with <code className="text-text">git worktree add</code>.
      </div>
    );
  }

  return (
    <div className="rounded-2xl border border-line bg-panel">
      <div className="border-line border-b px-4 py-2.5 font-medium text-sm text-text">Worktrees ({graph.worktrees.length})</div>
      <div className="overflow-x-auto">
        <table className="w-full min-w-[1000px] text-sm">
          <thead>
            <tr className="text-left text-muted text-xs">
              <th className="whitespace-nowrap px-4 py-2 font-normal">Branch</th>
              <th className="whitespace-nowrap px-4 py-2 font-normal">Last commit</th>
              <th className="whitespace-nowrap px-4 py-2 font-normal">vs main</th>
              <th className="whitespace-nowrap px-4 py-2 font-normal">Changes</th>
              <th className="whitespace-nowrap px-4 py-2 font-normal">Database</th>
              <th className="whitespace-nowrap px-4 py-2 font-normal">Migrations</th>
              <th className="whitespace-nowrap px-4 py-2 font-normal">Promote</th>
              <th className="whitespace-nowrap px-4 py-2 font-normal">Size</th>
              <th className="whitespace-nowrap px-4 py-2 font-normal">Last commit message</th>
            </tr>
          </thead>
          <tbody>
            {[...graph.worktrees]
              .sort((a, b) => (b.lastCommitAt ?? 0) - (a.lastCommitAt ?? 0))
              .map((wt) => {
                const id = `wt:${wt.path}`;
                return (
                  <tr
                    className={cn(
                      "cursor-pointer border-line border-t transition-colors hover:bg-panel-2",
                      selectedId === id && "bg-panel-2"
                    )}
                    key={wt.path}
                    onClick={() => onSelect(id)}
                  >
                    <td className="whitespace-nowrap px-4 py-2.5">
                      <div className="flex items-center gap-2">
                        <WorktreeStatusDot connections={wt.connections} dbExists={wt.dbExists} />
                        <span className="text-text">{wt.branch ?? "(detached)"}</span>
                      </div>
                    </td>
                    <td className="whitespace-nowrap px-4 py-2.5 text-muted" title={wt.lastCommitSubject ?? undefined}>
                      {wt.lastCommitRelative ?? "—"}
                    </td>
                    <td className="whitespace-nowrap px-4 py-2.5">
                      <AheadBehind ahead={wt.ahead} behind={wt.behind} />
                    </td>
                    <td className="whitespace-nowrap px-4 py-2.5">
                      <Changes count={wt.dirtyCount} />
                    </td>
                    <td className="whitespace-nowrap px-4 py-2.5 font-mono text-muted text-xs">{wt.dbExists ? wt.dbName : "—"}</td>
                    <td className="whitespace-nowrap px-4 py-2.5">
                      <MigrationPill migrations={wt.migrations} />
                    </td>
                    <td className="whitespace-nowrap px-4 py-2.5">
                      <PromotePill dbExists={wt.dbExists} migrations={wt.migrations} />
                    </td>
                    <td className="whitespace-nowrap px-4 py-2.5 text-muted">{wt.dbExists ? wt.sizeLabel : "—"}</td>
                    <td className="max-w-[280px] truncate px-4 py-2.5 text-muted text-xs" title={wt.lastCommitSubject ?? undefined}>
                      {wt.lastCommitSubject ?? "—"}
                    </td>
                  </tr>
                );
              })}
          </tbody>
        </table>
      </div>
    </div>
  );
}
