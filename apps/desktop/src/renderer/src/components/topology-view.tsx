import type { ProjectSummary, TopologyGraph } from "@shared/domain";
import { useState } from "react";
import { useActionRunner } from "../hooks/use-action-runner";
import { useTopology } from "../hooks/use-topology";
import { cn } from "../lib/cn";
import { ActivityLog } from "./activity-log";
import { DashboardTable } from "./dashboard-table";
import { DetailPanel } from "./detail-panel";
import { ChevronDownIcon, RefreshIcon } from "./icons";
import { PruneButton } from "./prune-button";
import { type SelectionId, TopologyCanvas } from "./topology-canvas";
import { Badge } from "./ui/badge";
import { Button } from "./ui/button";

export function TopologyView({ project }: { project: ProjectSummary }) {
  const { graph, error, loading, refresh } = useTopology(project.id);
  const [selectedId, setSelectedId] = useState<SelectionId>(null);
  const [showAll, setShowAll] = useState(false);
  const { busy, clear, events, run } = useActionRunner(project.id, refresh);

  const reachable = graph?.reachable ?? !error;

  return (
    <div className="flex h-full flex-col gap-4 overflow-y-auto p-6">
      <Header
        graph={graph}
        loading={loading}
        onRefresh={refresh}
        onSelect={setSelectedId}
        onShowAllChange={setShowAll}
        project={project}
        selectedId={selectedId}
        showAll={showAll}
      />

      {graph && !graph.reachable ? (
        <div className="rounded-xl border border-red/30 bg-red-soft px-4 py-2.5 text-red text-sm">
          Postgres unreachable — {graph.error ?? "check the project's connection string."}
        </div>
      ) : null}

      <div className="flex h-[560px] shrink-0 overflow-hidden rounded-2xl border border-line bg-panel">
        <div className="relative min-w-0 flex-1">
          <CanvasChrome down={!reachable} project={project} />
          {graph ? (
            <TopologyCanvas graph={graph} onSelect={setSelectedId} selectedId={selectedId} showAll={showAll} />
          ) : (
            <CanvasFallback error={error} loading={loading} />
          )}
        </div>
        {graph ? (
          <DetailPanel busy={busy} graph={graph} naming={project.naming} onAction={run} onClose={() => setSelectedId(null)} selectedId={selectedId} />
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
  project,
  selectedId,
  showAll,
}: {
  graph: TopologyGraph | null;
  loading: boolean;
  onRefresh: () => void;
  onSelect: (id: SelectionId) => void;
  onShowAllChange: (value: boolean) => void;
  project: ProjectSummary;
  selectedId: SelectionId;
  showAll: boolean;
}) {
  return (
    <div className="flex items-center justify-between">
      <div className="flex items-center gap-2.5">
        <h1 className="font-semibold text-lg text-text">{project.name}</h1>
      </div>

      <div className="flex items-center gap-2">
        <ShowToggle onChange={onShowAllChange} showAll={showAll} />
        <PruneButton onPruned={onRefresh} projectId={project.id} />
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
      <button className={cn("px-3 py-1.5", showAll ? "text-muted hover:text-text" : "bg-panel-3 text-text")} onClick={() => onChange(false)} type="button">
        With DB
      </button>
      <button className={cn("px-3 py-1.5", showAll ? "bg-panel-3 text-text" : "text-muted hover:text-text")} onClick={() => onChange(true)} type="button">
        All
      </button>
    </div>
  );
}

function WorktreeSelector({ graph, onSelect, selectedId }: { graph: TopologyGraph | null; onSelect: (id: SelectionId) => void; selectedId: SelectionId }) {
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

function CanvasChrome({ down, project }: { down: boolean; project: ProjectSummary }) {
  return (
    <>
      <div className="pointer-events-none absolute top-4 left-4 z-10 flex items-center gap-2">
        <Badge tone={down ? "red" : "green"}>◐ {down ? "Postgres unreachable" : "Connected"}</Badge>
      </div>
      <div className="pointer-events-none absolute right-4 bottom-3 z-10 text-faint text-xs">{project.name}</div>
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
