"use client";

import { useState } from "react";
import { ActivityLog } from "@/components/activity-log";
import { DashboardTable } from "@/components/dashboard-table";
import { DetailPanel } from "@/components/detail-panel";
import { ChevronDownIcon, LayersIcon, RefreshIcon } from "@/components/icons";
import { PruneButton } from "@/components/prune-button";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/cn";
import type { TopologyGraph } from "@/lib/types";
import type { SelectionId } from "./topology-canvas";
import { TopologyCanvas } from "./topology-canvas";
import { useActionRunner } from "./use-action-runner";
import { useTopology } from "./use-topology";

export function TopologyView() {
  const { graph, error, loading, refresh } = useTopology();
  const [selectedId, setSelectedId] = useState<SelectionId>(null);
  const [showAll, setShowAll] = useState(false);
  const { busy, clear, events, run } = useActionRunner(refresh);

  return (
    <div className="mx-auto flex max-w-[1540px] flex-col gap-4 p-6">
      <Header
        graph={graph}
        loading={loading}
        onRefresh={refresh}
        onSelect={setSelectedId}
        onShowAllChange={setShowAll}
        selectedId={selectedId}
        showAll={showAll}
      />

      <div className="flex h-[560px] overflow-hidden rounded-2xl border border-line bg-panel">
        <div className="relative min-w-0 flex-1">
          <CanvasChrome down={Boolean(error)} />
          {graph ? (
            <TopologyCanvas graph={graph} onSelect={setSelectedId} selectedId={selectedId} showAll={showAll} />
          ) : (
            <CanvasFallback error={error} loading={loading} />
          )}
        </div>
        {graph ? (
          <DetailPanel busy={busy} graph={graph} onAction={run} onClose={() => setSelectedId(null)} selectedId={selectedId} />
        ) : (
          <DetailPanelPlaceholder error={error} loading={loading} />
        )}
      </div>

      <ActivityLog events={events} onClear={clear} />

      {graph ? <DashboardTable graph={graph} onSelect={setSelectedId} selectedId={selectedId} /> : null}
    </div>
  );
}

function Header({
  graph,
  loading,
  onRefresh,
  onSelect,
  onShowAllChange,
  selectedId,
  showAll,
}: {
  graph: TopologyGraph | null;
  loading: boolean;
  onRefresh: () => void;
  onSelect: (id: SelectionId) => void;
  onShowAllChange: (value: boolean) => void;
  selectedId: SelectionId;
  showAll: boolean;
}) {
  return (
    <div className="flex items-center justify-between">
      <div className="flex items-center gap-2.5">
        <div className="flex size-8 items-center justify-center rounded-lg bg-panel-2 text-green">
          <LayersIcon className="size-5" />
        </div>
        <h1 className="font-semibold text-lg text-text">Worktree DB Manager</h1>
      </div>

      <div className="flex items-center gap-2">
        <ShowToggle onChange={onShowAllChange} showAll={showAll} />
        <PruneButton onPruned={onRefresh} />
        <Button disabled={loading} onClick={onRefresh} variant="ghost">
          <RefreshIcon className={cn(loading && "animate-spin")} />
        </Button>
        <WorktreeSelector graph={graph} onSelect={onSelect} selectedId={selectedId} />
      </div>
    </div>
  );
}

function ShowToggle({ onChange, showAll }: { onChange: (value: boolean) => void; showAll: boolean }) {
  return (
    <div className="flex items-center overflow-hidden rounded-lg border border-line bg-panel-2 text-xs">
      <span className="border-line border-r px-3 py-1.5 text-muted">Show</span>
      <button
        className={cn("px-3 py-1.5", showAll ? "text-muted hover:text-text" : "bg-panel-3 text-text")}
        onClick={() => onChange(false)}
        type="button"
      >
        With DB
      </button>
      <button
        className={cn("px-3 py-1.5", showAll ? "bg-panel-3 text-text" : "text-muted hover:text-text")}
        onClick={() => onChange(true)}
        type="button"
      >
        All
      </button>
    </div>
  );
}

function WorktreeSelector({
  graph,
  onSelect,
  selectedId,
}: {
  graph: TopologyGraph | null;
  onSelect: (id: SelectionId) => void;
  selectedId: SelectionId;
}) {
  return (
    <div className="flex items-center overflow-hidden rounded-lg border border-line bg-panel-2">
      <span className="border-line border-r px-3 py-1.5 text-muted text-xs">Worktree</span>
      <div className="relative flex items-center">
        <select
          className="appearance-none bg-transparent py-1.5 pr-8 pl-3 text-sm text-text outline-none"
          onChange={(event) => onSelect(event.target.value || null)}
          value={selectedId ?? ""}
        >
          <option value="">all</option>
          {graph?.worktrees.map((wt) => (
            <option key={wt.path} value={`wt:${wt.path}`}>
              {wt.branch ?? wt.path}
            </option>
          ))}
        </select>
        <ChevronDownIcon className="pointer-events-none absolute right-2 size-4 text-muted" />
      </div>
    </div>
  );
}

function CanvasChrome({ down }: { down: boolean }) {
  return (
    <>
      <div className="pointer-events-none absolute top-4 left-4 z-10 flex items-center gap-2">
        <Badge tone={down ? "red" : "green"}>◐ {down ? "Local · Docker unreachable" : "Local · Docker"}</Badge>
      </div>
      <div className="pointer-events-none absolute right-4 bottom-3 z-10 text-faint text-xs">worktree-db</div>
    </>
  );
}

function DetailPanelPlaceholder({ error, loading }: { error: string | null; loading: boolean }) {
  return (
    <aside className="flex w-[380px] shrink-0 flex-col border-line border-l bg-panel">
      <div className="flex h-[52px] shrink-0 items-center border-line border-b px-4">
        <span className="font-medium text-sm text-text">Details</span>
      </div>
      <div className="flex flex-1 items-center justify-center p-6 text-center text-sm">
        {loading ? <span className="text-muted">Loading topology…</span> : <span className="text-red">{error ?? "No data"}</span>}
      </div>
    </aside>
  );
}

function CanvasFallback({ error, loading }: { error: string | null; loading: boolean }) {
  return (
    <div className="flex h-full items-center justify-center">
      {loading ? (
        <p className="text-muted text-sm">loading topology…</p>
      ) : (
        <p className="max-w-md text-center text-red text-sm">{error ?? "no data"}</p>
      )}
    </div>
  );
}
