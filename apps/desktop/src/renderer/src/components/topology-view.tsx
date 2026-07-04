import type { ActionKind, ActionRequest, ActionResult, ProjectSummary, TopologyGraph } from "@shared/domain";
import {
  createContext,
  memo,
  type PointerEvent,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { type ActivityEntry, useActionRunner } from "../hooks/use-action-runner";
import { usePersistedNumber } from "../hooks/use-persisted-number";
import { useTopology } from "../hooks/use-topology";
import { cn } from "../lib/cn";
import { ActivityLog } from "./activity-log";
import { DashboardTable } from "./dashboard-table";
import { DetailPanel } from "./detail-panel";
import { RefreshIcon } from "./icons";
import { ProvisioningExplainer } from "./provisioning-explainer";
import { PruneButton } from "./prune-button";
import { type SelectionId, TopologyCanvas } from "./topology-canvas";
import { Badge } from "./ui/badge";
import { Button } from "./ui/button";
import { Card } from "./ui/card";
import { EmptyState } from "./ui/empty-state";
import { Notice } from "./ui/notice";
import { SectionHeader } from "./ui/section-header";
import { SegmentedControl } from "./ui/segmented-control";
import { Select } from "./ui/select";

const SPLIT_MIN = 0.25;
const SPLIT_MAX = 0.85;

interface TopologyViewContextValue {
  busy: ActionKind | null;
  clear: () => void;
  error: string | null;
  events: ActivityEntry[];
  graph: TopologyGraph | null;
  loading: boolean;
  project: ProjectSummary;
  refresh: () => void;
  run: (request: ActionRequest) => Promise<ActionResult | null>;
  selectedId: SelectionId;
  setSelectedId: (id: SelectionId) => void;
  showAll: boolean;
}

const TopologyViewContext = createContext<TopologyViewContextValue | null>(null);

/** The live topology + action-runner state the diff sub-route and panes share. */
export function useTopologyView(): TopologyViewContextValue {
  const ctx = useContext(TopologyViewContext);
  if (!ctx) {
    throw new Error("useTopologyView must be used within a TopologyView");
  }
  return ctx;
}

/**
 * The topology layout: the project Header plus a context carrying the live graph +
 * action-runner state, wrapping the child route (`<Outlet/>` → the split panes or the
 * schema-diff screen). It stays mounted across the panes↔diff route change (keyed by
 * project), so selection, the show-all toggle, and the in-memory activity log survive a
 * round-trip to the diff view — the reason it's a pathless layout, not a sibling route.
 */
export function TopologyView({
  autoStartRefresh = false,
  onAutoRefreshStarted,
  project,
  children,
}: {
  /** Kick a snapshot refresh on mount — the setup screen's handoff for a freshly created project. */
  autoStartRefresh?: boolean;
  onAutoRefreshStarted?: () => void;
  project: ProjectSummary;
  children: ReactNode;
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

  const contextValue = useMemo<TopologyViewContextValue>(
    () => ({ busy, clear, error, events, graph, loading, project, refresh, run, selectedId, setSelectedId, showAll }),
    [busy, clear, error, events, graph, loading, project, refresh, run, selectedId, showAll]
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
      <TopologyViewContext.Provider value={contextValue}>{children}</TopologyViewContext.Provider>
    </div>
  );
}

/**
 * The split-panes body (canvas + detail over the activity log + dashboard), rendered by
 * the topology index route. Reads the live graph/action state from `useTopologyView`;
 * navigation (open integrations, view a worktree's schema changes) is injected by the
 * route so this stays presentation-only. The split fraction persists to localStorage, so
 * it survives this component unmounting on a trip to the diff route.
 */
export function TopologyPanes({
  onOpenIntegrations,
  onViewSchemaChanges,
}: {
  onOpenIntegrations: () => void;
  onViewSchemaChanges: (worktreePath: string) => void;
}) {
  const { busy, clear, error, events, graph, loading, project, run, selectedId, setSelectedId, showAll } = useTopologyView();

  const [topFraction, setTopFraction] = usePersistedNumber("pgwt:topologySplit", 0.667, { min: SPLIT_MIN, max: SPLIT_MAX });
  const [dragging, setDragging] = useState(false);
  const splitRef = useRef<HTMLDivElement | null>(null);
  const topPaneRef = useRef<HTMLElement | null>(null);
  // The grabbed divider sits below the top pane's edge (flex gap + handle height), so the
  // drag maps the pane edge to the cursor minus where on/near the handle the grab landed.
  const grabOffsetRef = useRef(0);
  // Live value during a drag; committed to state ONCE on pointerup.
  const liveFractionRef = useRef(topFraction);

  const reachable = graph?.reachable ?? !error;
  const handleCloseDetail = useCallback(() => setSelectedId(null), [setSelectedId]);

  // Fire-and-forget: main re-polls and pushes a fresh graph after the write, so the pin
  // state lands via the normal topology update. A failure leaves the graph unchanged, which
  // is the truthful UI. Local to the panes (its only consumer) — no need to sit in context.
  const handleSetProtected = useCallback(
    (dbName: string, value: boolean) => {
      window.api.setDbProtected(project.id, dbName, value).catch(() => {});
    },
    [project.id]
  );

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

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-4 p-6">
      {graph && !graph.reachable ? (
        <Notice className="shrink-0" size="md" tone="red">
          Postgres unreachable — {graph.error ?? "check the project's connection string."}
        </Notice>
      ) : null}

      {graph ? <ProvisioningHint graph={graph} onOpenIntegrations={onOpenIntegrations} projectId={project.id} /> : null}

      <div className={cn("flex min-h-0 flex-1 flex-col gap-3", dragging && "select-none")} ref={splitRef}>
        <Card
          className="flex min-h-[180px] shrink-0 grow-0 overflow-hidden"
          ref={topPaneRef}
          style={{ flexBasis: `${topFraction * 100}%` }}
          variant="shell"
        >
          <div className="relative min-w-0 flex-1">
            <CanvasChrome down={!reachable} project={project} />
            {graph ? (
              <TopologyCanvas
                baseName={project.naming.baseDbName}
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
              onViewSchemaChanges={onViewSchemaChanges}
              projectId={project.id}
              reachable={reachable}
              selectedId={selectedId}
            />
          ) : (
            <DetailPanelPlaceholder error={error} loading={loading} />
          )}
        </Card>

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
        <SectionHeader title={project.name} />
      </div>

      <div className="app-no-drag flex items-center gap-2">
        <ShowToggle onChange={onShowAllChange} showAll={showAll} />
        <PruneButton onPruned={onRefresh} projectId={project.id} />
        <Button aria-label="Refresh" disabled={loading} onClick={onRefresh} square variant="outline">
          <RefreshIcon className={cn(loading && "animate-spin")} />
        </Button>
        <WorktreeSelector graph={graph} onSelect={onSelect} selectedId={selectedId} />
      </div>
    </div>
  );
});

function ShowToggle({ onChange, showAll }: { onChange: (value: boolean) => void; showAll: boolean }) {
  return (
    <SegmentedControl
      leading="Show"
      onValueChange={(value) => onChange(value === "all")}
      options={[
        { label: "With DB", value: "db" },
        { label: "All", value: "all" },
      ]}
      value={showAll ? "all" : "db"}
    />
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
    <div className="flex h-8 items-stretch overflow-hidden rounded-lg border border-line bg-panel-2">
      <span className="flex items-center border-line border-r px-3 text-muted text-xs">Worktree</span>
      <Select
        mono={false}
        onValueChange={(value) => onSelect(value || null)}
        options={[
          { label: "all", value: "" },
          ...(graph?.worktrees.map((wt) => ({ label: wt.branch ?? wt.path, value: `wt:${wt.path}` })) ?? []),
        ]}
        value={selectedId?.startsWith("wt:") ? selectedId : ""}
        variant="inline"
      />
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
      <EmptyState className="flex-1 p-6" title={loading ? "Loading topology…" : (error ?? "No data")} tone={loading ? "muted" : "red"} />
    </aside>
  );
}

function CanvasFallback({ error, loading }: { error: string | null; loading: boolean }) {
  return <EmptyState className="h-full" title={loading ? "loading topology…" : (error ?? "no data")} tone={loading ? "muted" : "red"} />;
}
