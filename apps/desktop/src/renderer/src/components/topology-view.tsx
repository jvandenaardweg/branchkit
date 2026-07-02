import type { ProjectSummary, TopologyGraph } from "@shared/domain";
import { memo, type PointerEvent, useCallback, useEffect, useRef, useState } from "react";
import { useActionRunner } from "../hooks/use-action-runner";
import { usePersistedNumber } from "../hooks/use-persisted-number";
import { useTopology } from "../hooks/use-topology";
import { cn } from "../lib/cn";
import { ActivityLog } from "./activity-log";
import { DashboardTable } from "./dashboard-table";
import { DetailPanel } from "./detail-panel";
import { ChevronDownIcon, RefreshIcon } from "./icons";
import { ProvisioningExplainer } from "./provisioning-explainer";
import { PruneButton } from "./prune-button";
import { type SelectionId, TopologyCanvas } from "./topology-canvas";
import { Badge } from "./ui/badge";
import { Button } from "./ui/button";

const SPLIT_MIN = 0.25;
const SPLIT_MAX = 0.85;

export function TopologyView({
  autoStartRefresh = false,
  onAutoRefreshStarted,
  onOpenIntegrations,
  project,
}: {
  /** Kick a snapshot refresh on mount — the setup screen's handoff for a freshly created project. */
  autoStartRefresh?: boolean;
  onAutoRefreshStarted?: () => void;
  onOpenIntegrations?: () => void;
  project: ProjectSummary;
}) {
  const { graph, error, loading, refresh } = useTopology(project.id);
  const [selectedId, setSelectedId] = useState<SelectionId>(null);
  const [showAll, setShowAll] = useState(false);
  const { busy, clear, events, run } = useActionRunner(project.id, refresh);

  // Ref guard, not just the effect deps: StrictMode double-invokes effects and
  // useActionRunner's busy guard is state-based, so without it two refreshes launch.
  const autoStarted = useRef(false);
  useEffect(() => {
    if (!autoStartRefresh || autoStarted.current) {
      return;
    }
    autoStarted.current = true;
    onAutoRefreshStarted?.();
    void run({ kind: "refresh" });
  }, [autoStartRefresh, onAutoRefreshStarted, run]);
  const [topFraction, setTopFraction] = usePersistedNumber("pgwt:topologySplit", 0.667, { min: SPLIT_MIN, max: SPLIT_MAX });
  const [dragging, setDragging] = useState(false);
  const splitRef = useRef<HTMLDivElement | null>(null);
  const topPaneRef = useRef<HTMLDivElement | null>(null);
  // The grabbed divider sits below the top pane's edge (flex gap + handle height), so the
  // drag maps the pane edge to the cursor minus where on/near the handle the grab landed.
  const grabOffsetRef = useRef(0);
  // Live value during a drag; committed to state ONCE on pointerup.
  const liveFractionRef = useRef(topFraction);

  const reachable = graph?.reachable ?? !error;

  // During the drag the DOM is mutated directly (flexBasis + aria-valuenow) — one
  // setState + one localStorage write per drag instead of per move. Safe against
  // concurrent re-renders (e.g. a topology push): React only writes style/aria when
  // the rendered value changes, and the committed state doesn't change mid-drag.
  const handleDividerMove = (event: PointerEvent<HTMLDivElement>) => {
    if (!dragging) {
      return;
    }
    const rect = splitRef.current?.getBoundingClientRect();
    if (!rect || rect.height === 0) {
      return;
    }
    const raw = (event.clientY - grabOffsetRef.current - rect.top) / rect.height;
    const fraction = Math.min(SPLIT_MAX, Math.max(SPLIT_MIN, raw));
    liveFractionRef.current = fraction;
    if (topPaneRef.current) {
      topPaneRef.current.style.flexBasis = `${fraction * 100}%`;
    }
    event.currentTarget.setAttribute("aria-valuenow", String(Math.round(fraction * 100)));
  };

  const handleCloseDetail = useCallback(() => setSelectedId(null), []);

  // Fire-and-forget: main re-polls and pushes a fresh graph after the write, so the
  // pin state lands via the normal topology update. A failure leaves the graph
  // unchanged, which is the truthful UI.
  const handleSetProtected = useCallback(
    (dbName: string, value: boolean) => {
      window.api.setDbProtected(project.id, dbName, value).catch(() => {});
    },
    [project.id]
  );

  return (
    <div className="flex h-full min-h-0 flex-col">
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

      <div className="flex min-h-0 flex-1 flex-col gap-4 p-6">
        {graph && !graph.reachable ? (
          <div className="shrink-0 rounded-xl border border-red/30 bg-red-soft px-4 py-2.5 text-red text-sm">
            Postgres unreachable — {graph.error ?? "check the project's connection string."}
          </div>
        ) : null}

        {graph ? <ProvisioningHint graph={graph} onOpenIntegrations={onOpenIntegrations} projectId={project.id} /> : null}

        <div className={cn("flex min-h-0 flex-1 flex-col gap-3", dragging && "select-none")} ref={splitRef}>
          <div
            className="flex min-h-[180px] shrink-0 grow-0 overflow-hidden rounded-2xl border border-line bg-panel"
            ref={topPaneRef}
            style={{ flexBasis: `${topFraction * 100}%` }}
          >
            <div className="relative min-w-0 flex-1">
              <CanvasChrome down={!reachable} project={project} />
              {graph ? (
                <TopologyCanvas
                  graph={graph}
                  onSelect={setSelectedId}
                  selectedId={selectedId}
                  showAll={showAll}
                  snapshotName={project.naming.snapshotDbName}
                />
              ) : (
                <CanvasFallback error={error} loading={loading} />
              )}
            </div>
            {graph ? (
              <DetailPanel
                busy={busy}
                events={events}
                graph={graph}
                naming={project.naming}
                onAction={run}
                onClose={handleCloseDetail}
                onSetProtected={handleSetProtected}
                projectId={project.id}
                reachable={reachable}
                selectedId={selectedId}
              />
            ) : (
              <DetailPanelPlaceholder error={error} loading={loading} />
            )}
          </div>

          <div
            aria-orientation="horizontal"
            aria-valuemax={85}
            aria-valuemin={25}
            aria-valuenow={Math.round(topFraction * 100)}
            className="group flex h-1.5 shrink-0 cursor-row-resize items-center justify-center"
            onKeyDown={(event) => {
              if (event.key === "ArrowUp" || event.key === "ArrowDown") {
                event.preventDefault();
                setTopFraction(topFraction + (event.key === "ArrowUp" ? -0.02 : 0.02));
              }
            }}
            onPointerDown={(event) => {
              const topPane = splitRef.current?.firstElementChild;
              grabOffsetRef.current = topPane ? event.clientY - topPane.getBoundingClientRect().bottom : 0;
              liveFractionRef.current = topFraction; // seed so a zero-move drag commits the current value
              event.currentTarget.setPointerCapture(event.pointerId);
              setDragging(true);
            }}
            onPointerMove={handleDividerMove}
            onPointerUp={(event) => {
              event.currentTarget.releasePointerCapture(event.pointerId);
              setDragging(false);
              setTopFraction(liveFractionRef.current);
            }}
            role="separator"
            tabIndex={0}
          >
            <div
              className={cn("h-1 w-16 rounded-full bg-line transition-colors group-hover:bg-line-strong", dragging && "bg-line-selected")}
            />
          </div>

          <div className="flex min-h-0 flex-1 flex-col gap-3">
            <ActivityLog busy={busy !== null} events={events} onClear={clear} />
            {graph ? <DashboardTable graph={graph} onSelect={setSelectedId} selectedId={selectedId} /> : null}
          </div>
        </div>
      </div>
    </div>
  );
}

const Header = memo(function Header({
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
    <div className="app-drag flex h-14 shrink-0 items-center justify-between border-line border-b px-6">
      <div className="flex items-center gap-2.5">
        <h1 className="font-semibold text-lg text-text">{project.name}</h1>
      </div>

      <div className="app-no-drag flex items-center gap-2">
        <ShowToggle onChange={onShowAllChange} showAll={showAll} />
        <PruneButton onPruned={onRefresh} projectId={project.id} />
        <Button disabled={loading} onClick={onRefresh} variant="ghost">
          <RefreshIcon className={cn(loading && "animate-spin")} />
        </Button>
        <WorktreeSelector graph={graph} onSelect={onSelect} selectedId={selectedId} />
      </div>
    </div>
  );
});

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

/**
 * Empty-state education: worktrees exist but none has a database yet — the exact
 * moment zero-click provisioning would have helped. Dismissal is remembered per
 * project; the hint also disappears on its own once any worktree DB exists.
 */
function ProvisioningHint({
  graph,
  onOpenIntegrations,
  projectId,
}: {
  graph: TopologyGraph;
  onOpenIntegrations?: () => void;
  projectId: string;
}) {
  const storageKey = `pgwt:provisioningHintDismissed:${projectId}`;
  const [dismissed, setDismissed] = useState(() => localStorage.getItem(storageKey) === "1");
  const relevant = graph.reachable && graph.worktrees.length > 0 && graph.worktrees.every((wt) => !wt.dbExists);
  if (!relevant || dismissed || !onOpenIntegrations) {
    return null;
  }
  return (
    <div className="relative shrink-0">
      <ProvisioningExplainer compact onOpenIntegrations={onOpenIntegrations} />
      <button
        aria-label="Dismiss"
        className="absolute top-3 right-3 text-faint text-xs hover:text-text"
        onClick={() => {
          localStorage.setItem(storageKey, "1");
          setDismissed(true);
        }}
        type="button"
      >
        ✕
      </button>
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
