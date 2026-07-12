import { Badge } from "@branchkit/ui/components/badge";
import { Button } from "@branchkit/ui/components/button";
import { EmptyState } from "@branchkit/ui/components/empty-state";
import { Notice } from "@branchkit/ui/components/notice";
import { SegmentedControl } from "@branchkit/ui/components/segmented-control";
import { cn } from "@branchkit/ui/lib/utils";
import type { ActionKind, ActionRequest, ProjectSummary, TopologyGraph } from "@shared/domain";
import { memo, type PointerEvent, type ReactNode, type Ref, useCallback, useMemo, useRef, useState } from "react";

import { useActionRunner } from "../hooks/use-action-runner";
import { usePersistedNumber } from "../hooks/use-persisted-number";
import { useTopology } from "../hooks/use-topology";
import { isMac } from "../lib/platform";
import { ActivityLog } from "./activity-log";
import { DashboardTable } from "./dashboard-table";
import { DetailPanel } from "./detail-panel";
import { ErrorBoundary } from "./error-boundary";
import { ChevronRightIcon, RefreshIcon, XIcon } from "./icons";
import { OrphansButton } from "./orphans-button";
import { ProjectAvatar } from "./project-sidebar";
import { ProvisioningExplainer } from "./provisioning-explainer";
import { PruneButton } from "./prune-button";
import { StatusToneIcon } from "./status-pill";
import { type SelectionId, TopologyCanvas } from "./topology-canvas";
import { TopologyViewContext, type TopologyViewContextValue, useTopologyView } from "./topology-view-context";
import { useToast } from "./ui/toast";

/**
 * Fire-and-forget pin toggle shared by the header's orphans popover and the detail pane.
 * Main re-polls and pushes a fresh graph after the write, so success lands via the normal
 * topology update — but a FAILURE must not be silent: the user believes the database is
 * protected while a later sweep would still drop it.
 */
function useSetProtectedHandler(projectId: string) {
  const toast = useToast();
  return useCallback(
    (dbName: string, value: boolean) => {
      window.api.setDbProtected(projectId, dbName, value).catch((err: unknown) => {
        toast({
          description: `${dbName}: ${err instanceof Error ? err.message : "unknown error"}`,
          title: value ? "Could not protect database" : "Could not unprotect database",
          type: "error",
        });
      });
    },
    [projectId, toast]
  );
}

const SPLIT_MIN = 0.25;
const SPLIT_MAX = 0.85;
const SPLIT_DEFAULT = 0.667;
const DETAIL_MIN = 280;
const DETAIL_MAX = 560;
const DETAIL_DEFAULT = 380;

/**
 * The topology layout: the project Header plus a context carrying the live graph +
 * action-runner state, wrapping the child route (`<Outlet/>` → the split panes or the
 * schema-diff screen). It stays mounted across the panes↔diff route change (keyed by
 * project), so selection, the show-all toggle, and the in-memory activity log survive a
 * round-trip to the diff view — the reason it's a pathless layout, not a sibling route.
 */
export function TopologyView({ project, children }: { project: ProjectSummary; children: ReactNode }) {
  const { graph, error, loading, refresh } = useTopology(project.id);
  const [selectedId, setSelectedId] = useState<SelectionId>(null);
  // Canvas filter: false hides DB-less worktrees (the default), true shows every worktree.
  const [showAll, setShowAll] = useState(false);
  const { busy, busyRequest, cancel, clear, events, run } = useActionRunner(project.id, refresh);
  const reachable = graph?.reachable ?? !error;
  const handleSetProtected = useSetProtectedHandler(project.id);

  const contextValue = useMemo<TopologyViewContextValue>(
    () => ({
      busy,
      busyRequest,
      cancel,
      clear,
      error,
      events,
      graph,
      loading,
      project,
      refresh,
      run,
      selectedId,
      setSelectedId,
      setShowAll,
      showAll,
    }),
    [busy, busyRequest, cancel, clear, error, events, graph, loading, project, refresh, run, selectedId, showAll]
  );

  return (
    <div className="flex h-full min-h-0 flex-col">
      <Header
        busy={busy}
        graph={graph}
        loading={loading}
        onAction={run}
        onRefresh={refresh}
        onSetProtected={handleSetProtected}
        project={project}
        reachable={reachable}
        selectedId={selectedId}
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
  onViewChanges,
}: {
  onOpenIntegrations: () => void;
  onViewChanges: (worktreePath: string, view?: "schema" | "data") => void;
}) {
  const {
    busy,
    busyRequest,
    cancel,
    clear,
    error,
    events,
    graph,
    loading,
    project,
    refresh,
    run,
    selectedId,
    setSelectedId,
    setShowAll,
    showAll,
  } = useTopologyView();

  const [topFraction, setTopFraction] = usePersistedNumber("branchkit:topologySplit", SPLIT_DEFAULT, { min: SPLIT_MIN, max: SPLIT_MAX });
  const [dragging, setDragging] = useState(false);
  const splitRef = useRef<HTMLDivElement | null>(null);
  const topPaneRef = useRef<HTMLDivElement | null>(null);
  // The seam's grab area extends a few px above/below the pane edge, so the drag maps the
  // pane edge to the cursor minus where within that band the grab landed.
  const grabOffsetRef = useRef(0);
  // Live value during a drag; committed to state ONCE on pointerup.
  const liveFractionRef = useRef(topFraction);

  // The detail pane is resized the same way: its width persists, and the canvas↔detail
  // seam maps the detail pane's left edge to the cursor (measuring from the top pane's
  // right edge so growing the pane means dragging left).
  const [detailWidth, setDetailWidth] = usePersistedNumber("branchkit:detailWidth", DETAIL_DEFAULT, { min: DETAIL_MIN, max: DETAIL_MAX });
  const [detailDragging, setDetailDragging] = useState(false);
  const detailPaneRef = useRef<HTMLElement | null>(null);
  const detailGrabOffsetRef = useRef(0);
  const liveDetailWidthRef = useRef(detailWidth);

  const reachable = graph?.reachable ?? !error;
  const handleCloseDetail = useCallback(() => setSelectedId(null), [setSelectedId]);

  const handleSetProtected = useSetProtectedHandler(project.id);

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

  const handleDetailMove = (event: PointerEvent<HTMLDivElement>) => {
    if (!detailDragging) {
      return;
    }
    const rect = topPaneRef.current?.getBoundingClientRect();
    if (!rect || rect.width === 0) {
      return;
    }
    const raw = rect.right - event.clientX + detailGrabOffsetRef.current;
    const width = Math.min(DETAIL_MAX, Math.max(DETAIL_MIN, raw));
    liveDetailWidthRef.current = width;
    if (detailPaneRef.current) {
      detailPaneRef.current.style.width = `${width}px`;
    }
    event.currentTarget.setAttribute("aria-valuenow", String(Math.round(width)));
  };

  return (
    <div className={cn("flex min-h-0 flex-1 flex-col", (dragging || detailDragging) && "select-none")}>
      {graph && !graph.reachable ? (
        // The gallery's documented screen-level banner (Notice lg red); Notice's Alert base
        // also carries role=alert, so the banner is announced when it appears.
        <Notice className="shrink-0 rounded-none border-x-0 border-t-0" size="lg" tone="red">
          Postgres unreachable — {graph.error ?? "check the project's connection string."}
        </Notice>
      ) : null}
      <div className="flex shrink-0 flex-col gap-3 p-4 empty:hidden">
        {graph ? <ProvisioningHint graph={graph} onOpenIntegrations={onOpenIntegrations} projectId={project.id} /> : null}
      </div>

      <div className="flex min-h-0 flex-1 flex-col" ref={splitRef}>
        <div className="flex min-h-[180px] shrink-0 grow-0 overflow-hidden" ref={topPaneRef} style={{ flexBasis: `${topFraction * 100}%` }}>
          <div className="relative min-w-0 flex-1">
            <CanvasChrome
              down={!reachable}
              noDbCount={graph ? graph.worktrees.filter((wt) => !wt.dbExists).length : 0}
              onShowAllChange={setShowAll}
              showAll={showAll}
            />
            {graph ? (
              <TopologyCanvas
                baseName={project.naming.baseDbName}
                graph={graph}
                onRefresh={refresh}
                onSelect={setSelectedId}
                selectedId={selectedId}
                showAll={showAll}
                snapshotName={project.naming.snapshotDbName}
              />
            ) : (
              <CanvasFallback error={error} loading={loading} onRetry={refresh} />
            )}
          </div>

          <div
            aria-label="Resize details panel"
            aria-orientation="vertical"
            aria-valuemax={DETAIL_MAX}
            aria-valuemin={DETAIL_MIN}
            aria-valuenow={Math.round(detailWidth)}
            aria-valuetext={`${Math.round(detailWidth)} pixels`}
            className={cn(
              "group relative z-10 w-px shrink-0 cursor-col-resize outline-none transition-colors focus-visible:bg-ring",
              detailDragging ? "bg-ring" : "bg-border hover:bg-border-strong"
            )}
            onDoubleClick={() => setDetailWidth(DETAIL_DEFAULT)}
            onKeyDown={(event) => {
              if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
                event.preventDefault();
                setDetailWidth(detailWidth + (event.key === "ArrowLeft" ? 10 : -10));
              }
            }}
            onPointerDown={(event) => {
              const pane = detailPaneRef.current;
              detailGrabOffsetRef.current = pane ? event.clientX - pane.getBoundingClientRect().left : 0;
              liveDetailWidthRef.current = detailWidth; // seed so a zero-move drag commits the current value
              event.currentTarget.setPointerCapture(event.pointerId);
              setDetailDragging(true);
            }}
            onPointerMove={handleDetailMove}
            onPointerUp={(event) => {
              event.currentTarget.releasePointerCapture(event.pointerId);
              setDetailDragging(false);
              setDetailWidth(liveDetailWidthRef.current);
            }}
            role="separator"
            tabIndex={0}
          >
            <div className="absolute -inset-x-2 inset-y-0" />
          </div>

          {graph ? (
            // Panel-scoped boundary: a render crash in a detail component must not drop
            // the whole window mid-operation (the action keeps running in main).
            <ErrorBoundary variant="panel">
              <DetailPanel
                busy={busy}
                busyWorktreePath={busyRequest?.worktreePath ?? null}
                events={events}
                graph={graph}
                naming={project.naming}
                onAction={run}
                onClose={handleCloseDetail}
                onSetProtected={handleSetProtected}
                onViewChanges={onViewChanges}
                projectId={project.id}
                reachable={reachable}
                ref={detailPaneRef}
                selectedId={selectedId}
                width={detailWidth}
              />
            </ErrorBoundary>
          ) : (
            <DetailPanelPlaceholder error={error} loading={loading} ref={detailPaneRef} width={detailWidth} />
          )}
        </div>

        <div
          aria-label="Resize activity log"
          aria-orientation="horizontal"
          aria-valuemax={85}
          aria-valuemin={25}
          aria-valuenow={Math.round(topFraction * 100)}
          aria-valuetext={`Top pane ${Math.round(topFraction * 100)} percent`}
          className={cn(
            "group relative z-10 h-px shrink-0 cursor-row-resize outline-none transition-colors focus-visible:bg-ring",
            dragging ? "bg-ring" : "bg-border hover:bg-border-strong"
          )}
          onDoubleClick={() => setTopFraction(SPLIT_DEFAULT)}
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
          <div className="absolute inset-x-0 -inset-y-2" />
        </div>

        <div className="flex min-h-0 flex-1 flex-col">
          <ActivityLog busy={busy !== null} events={events} onCancel={cancel} onClear={clear} />
          {graph ? <DashboardTable graph={graph} onSelect={setSelectedId} selectedId={selectedId} /> : null}
        </div>
      </div>
    </div>
  );
}

/** The trailing breadcrumb crumb for the current selection: the selected database's name
 * (worktree clone / base / snapshot), or null when nothing (or a nameless group) is selected. */
function selectionCrumb(selectedId: SelectionId, graph: TopologyGraph | null): string | null {
  if (!selectedId) {
    return null;
  }
  if (selectedId === "base") {
    return graph?.base?.name ?? "base";
  }
  if (selectedId === "snapshot") {
    return graph?.snapshot?.name ?? "snapshot";
  }
  if (selectedId === "orphans") {
    return "orphans";
  }
  if (selectedId.startsWith("orphan:")) {
    return selectedId.slice("orphan:".length);
  }
  if (selectedId.startsWith("wt:")) {
    const wt = graph?.worktrees.find((w) => `wt:${w.path}` === selectedId);
    return wt?.dbName ?? null;
  }
  return null;
}

const Header = memo(function Header({
  busy,
  graph,
  loading,
  onAction,
  onRefresh,
  onSetProtected,
  project,
  reachable,
  selectedId,
}: {
  busy: ActionKind | null;
  graph: TopologyGraph | null;
  loading: boolean;
  onAction: (request: ActionRequest) => void;
  onRefresh: () => void;
  onSetProtected: (dbName: string, value: boolean) => void;
  project: ProjectSummary;
  reachable: boolean;
  selectedId: SelectionId;
}) {
  const crumb = selectionCrumb(selectedId, graph);
  return (
    // app-drag extends the frameless mac title bar; gated like the other drag regions —
    // a framed (Linux) window keeps the WM's own drag surfaces and stays fully clickable.
    <div className={cn(isMac && "app-drag", "flex h-10 shrink-0 items-center justify-between border-border border-b px-4")}>
      <nav aria-label="Breadcrumb" className="flex min-w-0 items-center gap-2 text-sm">
        <ProjectAvatar className="size-4" project={project} />
        <h1 className="truncate font-medium text-muted-foreground">{project.name}</h1>
        {crumb ? (
          <>
            <ChevronRightIcon className="size-3.5 shrink-0 text-faint" />
            <span className="truncate font-medium text-muted-foreground">{crumb}</span>
          </>
        ) : null}
      </nav>

      <div className="app-no-drag flex items-center gap-2">
        {graph && graph.orphans.length > 0 ? (
          <OrphansButton busy={busy} onAction={onAction} onSetProtected={onSetProtected} orphans={graph.orphans} reachable={reachable} />
        ) : null}
        <PruneButton onPruned={onRefresh} projectId={project.id} />
        <Button aria-label="Refresh" disabled={loading} onClick={onRefresh} size="xs" square variant="outline">
          <RefreshIcon className={cn(loading && "animate-spin motion-reduce:animate-none")} />
        </Button>
      </div>
    </div>
  );
});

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
  const storageKey = `branchkit:provisioningHintDismissed:${projectId}`;
  const [dismissed, setDismissed] = useState(() => localStorage.getItem(storageKey) === "1");
  const relevant = graph.reachable && graph.worktrees.length > 0 && graph.worktrees.every((wt) => !wt.dbExists);
  if (!relevant || dismissed || !onOpenIntegrations) {
    return null;
  }
  return (
    <div className="relative shrink-0">
      <ProvisioningExplainer compact onOpenIntegrations={onOpenIntegrations} />
      <Button
        aria-label="Dismiss"
        className="absolute top-2 right-2"
        onClick={() => {
          localStorage.setItem(storageKey, "1");
          setDismissed(true);
        }}
        size="sm"
        square
        variant="ghost"
      >
        <XIcon />
      </Button>
    </div>
  );
}

function CanvasChrome({
  down,
  noDbCount,
  onShowAllChange,
  showAll,
}: {
  down: boolean;
  /** How many worktrees have no database — the "All" option's reason to exist. */
  noDbCount: number;
  onShowAllChange: (value: boolean) => void;
  showAll: boolean;
}) {
  return (
    <div className="pointer-events-none absolute top-4 left-4 z-10 flex items-center gap-2">
      <Badge tone={down ? "red" : "green"}>
        <StatusToneIcon className="size-3" tone={down ? "red" : "green"} />
        {down ? "Postgres unreachable" : "Connected"}
      </Badge>
      {/* Only offered when it changes anything (stays while showAll is on so it can be turned off). */}
      {noDbCount > 0 || showAll ? (
        <SegmentedControl
          className="pointer-events-auto bg-card"
          leading="Show"
          onValueChange={(value) => onShowAllChange(value === "all")}
          options={[
            { label: "With DB", value: "db" },
            { label: `All (+${noDbCount})`, value: "all" },
          ]}
          value={showAll ? "all" : "db"}
        />
      ) : null}
    </div>
  );
}

function DetailPanelPlaceholder({
  error,
  loading,
  ref,
  width,
}: {
  error: string | null;
  loading: boolean;
  ref?: Ref<HTMLElement>;
  width: number;
}) {
  return (
    <aside className="flex shrink-0 flex-col bg-card" ref={ref} style={{ width }}>
      <div className="flex h-[52px] shrink-0 items-center border-border border-b px-4">
        <span className="font-medium text-foreground text-sm">Details</span>
      </div>
      <EmptyState className="flex-1 p-6" title={loading ? "Loading topology…" : (error ?? "No data")} tone={loading ? "muted" : "red"} />
    </aside>
  );
}

function CanvasFallback({ error, loading, onRetry }: { error: string | null; loading: boolean; onRetry: () => void }) {
  return (
    <div className="flex h-full flex-col items-center justify-center gap-3">
      <EmptyState title={loading ? "loading topology…" : (error ?? "no data")} tone={loading ? "muted" : "red"} />
      {loading ? null : (
        <Button onClick={onRetry} size="sm" variant="outline">
          <RefreshIcon data-icon="inline-start" />
          Retry
        </Button>
      )}
    </div>
  );
}
