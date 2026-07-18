import { Button } from "@branchkit/ui/components/button";
import { ButtonGroup } from "@branchkit/ui/components/button-group";
import type { TopologyGraph } from "@shared/domain";
import {
  Background,
  BackgroundVariant,
  type BuiltInEdge,
  type Edge,
  MarkerType,
  type Node,
  type NodeMouseHandler,
  Panel,
  ReactFlow,
  ReactFlowProvider,
  useReactFlow,
} from "@xyflow/react";
import { type KeyboardEvent, memo, useEffect, useMemo, useRef, useState } from "react";

import { useNow } from "../hooks/use-now";
import { relativeTimeFromIso } from "../lib/relative-time";
import { FitViewIcon, RefreshIcon, ZoomInIcon, ZoomOutIcon } from "./icons";
import { BaseNode } from "./nodes/base-node";
import type { FlowNode } from "./nodes/node-data";
import { SummaryNode } from "./nodes/summary-node";
import { WorktreeNode } from "./nodes/worktree-node";
import { promoteSafety, snapshotDriftStatus } from "./status-pill";

const NODE_W = 260;
const NODE_H = 96;
const GAP = 48;
const ROW_SNAPSHOT_Y = 144;
const ROW_WT_Y = 300;

// `--edge` (styles/globals.css): ≥3:1 against the canvas so lineage edges read as data, not decoration.
const EDGE_COLOR = "var(--edge)";

/** Gold arrowhead for the promote-flow edges — makes the worktree → base → snapshot direction explicit. */
const PROMOTE_ARROW = { type: MarkerType.ArrowClosed, color: "var(--amber)", width: 14, height: 14 } as const;

/**
 * Gray sibling for the blocked promote edge — same direction story, disabled tone.
 * Solid `--edge` gray, not the translucent `--border-selected`: with an alpha color the
 * grid dots bleed through the dashes and the ArrowClosed marker (fill + stroke of the
 * same color) compounds its own alpha where they overlap, so the arrowhead reads hollow.
 */
const PROMOTE_ARROW_DISABLED = { type: MarkerType.ArrowClosed, color: EDGE_COLOR, width: 14, height: 14 } as const;

/**
 * Horizontal clearance between the promote edge's vertical run and the node column it
 * exits from. Wide enough that the mid-edge label ("promote disabled" is the longest)
 * clears the node cards, which render above edges.
 */
const PROMOTE_EDGE_OFFSET = 56;

const nodeTypes = {
  base: BaseNode,
  worktree: WorktreeNode,
  summary: SummaryNode,
};

export type SelectionId = string | null;

interface TopologyCanvasProps {
  /** Naming-derived base DB name — the node's title while the DB is absent mid-promote. */
  baseName: string;
  graph: TopologyGraph;
  /** Re-poll the topology; wired to the empty/unreachable overlay's retry button. */
  onRefresh: () => void;
  onSelect: (id: SelectionId) => void;
  selectedId: SelectionId;
  /** Naming-derived snapshot DB name — the node's title while the DB doesn't exist yet (first build / mid-promote drop). */
  snapshotName: string;
}

function lineageFor(selectedId: SelectionId): Set<string> | null {
  if (selectedId?.startsWith("wt:")) {
    return new Set([selectedId, "snapshot", "base"]);
  }
  return null;
}

export const TopologyCanvas = memo(function TopologyCanvas(props: TopologyCanvasProps) {
  return (
    <ReactFlowProvider>
      <TopologyCanvasInner {...props} />
    </ReactFlowProvider>
  );
});

function TopologyCanvasInner({ baseName, graph, onRefresh, onSelect, selectedId, snapshotName }: TopologyCanvasProps) {
  const reactFlow = useReactFlow();
  // Reduced-motion: the dashed promote edges use React Flow's JS-driven dashdraw (not a CSS
  // animation the global stylesheet can suppress), so gate it here and fall back to a static edge.
  const [reducedMotion, setReducedMotion] = useState(() => window.matchMedia("(prefers-reduced-motion: reduce)").matches);
  useEffect(() => {
    const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
    const onChange = () => setReducedMotion(mq.matches);
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, []);
  // The last node-count we animated a fit for. Idempotent by design: a
  // one-shot "skip first" boolean is unsafe because StrictMode double-invokes the
  // mount effect — the first run would consume the skip and the second would fire an
  // animated fit while the viewport is still at its top-left origin (nodes aren't
  // DOM-measured yet, so the instant `fitView` prop hasn't framed them).
  const lastFitSignature = useRef<string | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const now = useNow();

  const { nodes, edges } = useMemo(() => {
    const lineage = lineageFor(selectedId);
    const dim = (id: string): number => (lineage && !lineage.has(id) ? 0.35 : 1);

    // The canvas shows only DB-backed worktrees; the table below lists every worktree.
    const withDbCount = graph.worktrees.filter((wt) => wt.dbExists).length;
    const noDbCount = graph.worktrees.length - withDbCount;
    const visibleWorktrees = graph.worktrees.filter((wt) => wt.dbExists);
    // The summary collapses several base-sharing worktrees into one aggregate node. A
    // lone no-DB worktree isn't worth a placeholder — it already shows in the table below.
    const showSummary = graph.reachable && withDbCount === 0 && noDbCount > 1;

    const rowItems = Math.max(visibleWorktrees.length + (showSummary ? 1 : 0), 1);
    const rowWidth = rowItems * (NODE_W + GAP) - GAP;
    const cloneSourceX = rowWidth / 2 - NODE_W / 2;
    const baseX = cloneSourceX;

    const flowNodes: Node[] = [];
    const flowEdges: Edge[] = [];

    const selectedWorktree = selectedId?.startsWith("wt:") ? graph.worktrees.find((wt) => `wt:${wt.path}` === selectedId) : undefined;
    const promoteFlowActive = Boolean(selectedWorktree?.dbExists);
    // Same verdict as the detail panel + tray — always from core's promote-presentation.
    const promotable =
      promoteFlowActive && selectedWorktree ? promoteSafety(selectedWorktree.migrations, selectedWorktree.dbExists).safe : false;

    // A live promote (any surface): the source worktree "uploads", base "downloads",
    // and the promote edge animates between them.
    const snapshotState = graph.snapshotState ?? null;
    const promoteRun = snapshotState?.status === "rebuilding" && snapshotState.kind === "promote" ? snapshotState : null;
    const promoteSourceId = promoteRun?.sourceWorktreePath ? `wt:${promoteRun.sourceWorktreePath}` : null;

    // Mid-promote base is dropped + recreated (dump/restore), so keep the node
    // rendered from the run state — same reasoning as the snapshot node below.
    if (graph.base || promoteRun) {
      flowNodes.push({
        id: "base",
        type: "base",
        position: { x: baseX, y: 0 },
        initialWidth: NODE_W,
        initialHeight: NODE_H,
        selected: selectedId === "base",
        style: { opacity: dim("base") },
        data: {
          behindOriginMigrations: graph.mainCheckoutStatus?.drift.originOnly.length ?? 0,
          collationMismatch: graph.base?.collationMismatch,
          connections: graph.base?.connections ?? 0,
          name: graph.base?.name ?? baseName,
          pendingMigrations: graph.baseMigrationStatus?.pending.length ?? 0,
          promoteHighlight: promoteFlowActive ? (promotable ? ("amber" as const) : ("neutral" as const)) : undefined,
          receivingPromote: promoteRun !== null,
          role: "base",
          sizeLabel: graph.base?.sizeLabel ?? "—",
          subtitle: promoteRun ? "receiving promote…" : "authoritative local data",
        },
      } satisfies FlowNode);
    }

    // A rebuild in flight (or failed) keeps the snapshot node rendered even while the
    // DB is absent from the catalog — first build AND the mid-promote drop window —
    // so the node never flickers to missing and clone edges keep their source.
    const showSnapshotNode = Boolean(graph.snapshot) || snapshotState !== null;
    const cloneSource = showSnapshotNode ? "snapshot" : "base";

    if (showSnapshotNode) {
      const snapshotSubtitleDrift = snapshotDriftStatus(graph.snapshot?.drift ?? null);
      flowNodes.push({
        id: "snapshot",
        type: "base",
        position: { x: cloneSourceX, y: ROW_SNAPSHOT_Y },
        initialWidth: NODE_W,
        initialHeight: NODE_H,
        selected: selectedId === "snapshot",
        style: { opacity: dim("snapshot") },
        data: {
          collationMismatch: graph.snapshot?.collationMismatch,
          connections: graph.snapshot?.connections ?? 0,
          drift: graph.snapshot?.drift ?? null,
          name: graph.snapshot?.name ?? snapshotName,
          // Joins the gold promote flow only when promote is actually possible —
          // blocked promotes keep the snapshot neutral.
          promoteHighlight: promoteFlowActive && promotable ? ("amber" as const) : undefined,
          role: "snapshot",
          runState: snapshotState,
          sizeLabel: graph.snapshot?.sizeLabel ?? "—",
          subtitle:
            snapshotState?.status === "rebuilding"
              ? // "creating" when the DB isn't in the catalog yet — covers the first
                // build AND the mid-promote drop window, without inspecting the kind.
                graph.snapshot
                ? "refreshing snapshot…"
                : "creating snapshot…"
              : snapshotState?.status === "failed"
                ? "snapshot refresh failed"
                : snapshotSubtitleDrift.known && !snapshotSubtitleDrift.inSync
                  ? snapshotSubtitleDrift.short
                  : graph.snapshot?.meta.snapshotAt
                    ? `refreshed ${relativeTimeFromIso(graph.snapshot.meta.snapshotAt, now)}`
                    : "clone source",
        },
      } satisfies FlowNode);
      // No label: the snapshot's subtitle already carries freshness/drift, and
      // "refresh" (the action name) read as a UI verb rather than a relationship.
      // The snapshot is part of the promote flow (it's rebuilt from the promoted
      // base), so the edge changes with it: animated gold while a promote runs,
      // static gold while a promotable worktree is selected, dashed disabled-gray
      // while the selection is blocked, plain gray otherwise.
      const promoteState = promoteRun ? "running" : promoteFlowActive ? (promotable ? "resting" : "blocked") : null;
      flowEdges.push(
        promoteState
          ? {
              id: "e-base-snapshot",
              source: "base",
              sourceHandle: "source-bottom",
              target: "snapshot",
              targetHandle: "target-top",
              type: "smoothstep",
              animated: promoteState === "running" && !reducedMotion,
              markerEnd: promoteState === "blocked" ? PROMOTE_ARROW_DISABLED : PROMOTE_ARROW,
              style: {
                stroke: promoteState === "blocked" ? EDGE_COLOR : "var(--amber)",
                strokeWidth: 1.5,
                strokeDasharray: "5 4",
                opacity: dim("snapshot"),
              },
            }
          : flowEdge({
              id: "e-base-snapshot",
              source: "base",
              target: "snapshot",
              color: EDGE_COLOR,
              opacity: dim("snapshot"),
            })
      );
    }

    // Orphaned databases are deliberately NOT drawn on the canvas — they're defunct
    // lineage, not part of the live graph. The dashboard table lists them and its
    // rows select "orphans", which opens the drop/sweep detail panel.

    visibleWorktrees.forEach((wt, index) => {
      const id = `wt:${wt.path}`;
      flowNodes.push({
        id,
        type: "worktree",
        position: { x: index * (NODE_W + GAP), y: ROW_WT_Y },
        initialWidth: NODE_W,
        initialHeight: NODE_H,
        selected: selectedId === id,
        style: { opacity: dim(id) },
        data: { promoting: id === promoteSourceId, worktree: wt },
      } satisfies FlowNode);

      flowEdges.push(
        flowEdge({
          id: `e-clone-${index}`,
          source: cloneSource,
          target: id,
          // No label on existing clones — the edge itself says it; "create" stays on
          // pending (dashed) edges where the DB doesn't exist yet.
          label: wt.dbExists ? undefined : "create",
          color: EDGE_COLOR,
          opacity: dim(id),
          pending: !wt.dbExists,
        })
      );
    });

    if (showSummary) {
      flowNodes.push({
        id: "summary",
        type: "summary",
        position: { x: visibleWorktrees.length * (NODE_W + GAP), y: ROW_WT_Y },
        initialWidth: NODE_W,
        initialHeight: NODE_H,
        selected: false,
        style: { opacity: lineage ? 0.35 : 1 },
        data: { count: noDbCount },
      } satisfies FlowNode);
    }

    /** The gold worktree → base edge, positioned from the source's row slot. */
    // BuiltInEdge (not Edge): the smoothstep variant is what carries `pathOptions`.
    const promoteEdge = (sourcePath: string, opts: { animated: boolean; gold: boolean; label: string }): BuiltInEdge => {
      const sourceIndex = visibleWorktrees.findIndex((wt) => wt.path === sourcePath);
      const sourceCenterX = sourceIndex >= 0 ? sourceIndex * (NODE_W + GAP) + NODE_W / 2 : cloneSourceX + NODE_W / 2;
      const exitsLeft = sourceCenterX <= cloneSourceX + NODE_W / 2;
      const { gold } = opts;
      return {
        id: "e-promote",
        source: `wt:${sourcePath}`,
        sourceHandle: exitsLeft ? "source-left" : "source-right",
        target: "base",
        targetHandle: exitsLeft ? "target-left" : "target-right",
        type: "smoothstep",
        // dashdraw flows the dashes worktree → base while the edge is visible (only
        // during a run or a DB-backed selection, so the compositor cost is bounded).
        animated: opts.animated,
        label: opts.label,
        markerEnd: gold ? PROMOTE_ARROW : PROMOTE_ARROW_DISABLED,
        pathOptions: { offset: PROMOTE_EDGE_OFFSET },
        style: { stroke: gold ? "var(--amber)" : EDGE_COLOR, strokeWidth: 1.5, strokeDasharray: "5 4" },
        // --primary-foreground is the token for text on a filled tone (pure black), matching the snapshot button.
        labelStyle: { fill: gold ? "var(--primary-foreground)" : "var(--muted-foreground)", fontSize: 10, fontWeight: 600 },
        labelBgStyle: { fill: gold ? "var(--amber)" : "var(--surface-3)", fillOpacity: 1 },
        labelBgPadding: [6, 3],
        labelBgBorderRadius: 9,
      };
    };

    if (promoteRun?.sourceWorktreePath && visibleWorktrees.some((wt) => wt.path === promoteRun.sourceWorktreePath)) {
      // A promote is running: the live edge outranks the selection-driven one.
      flowEdges.push(promoteEdge(promoteRun.sourceWorktreePath, { animated: !reducedMotion, gold: true, label: "promoting…" }));
    } else if (promoteFlowActive && selectedWorktree) {
      // Resting selection edge is static — motion is reserved for an actually-running
      // promote (above). Blocked promotes render in the solid lineage-edge gray; the
      // dash + "promote disabled" label carry the disabled meaning.
      flowEdges.push(
        promoteEdge(selectedWorktree.path, {
          animated: false,
          gold: promotable,
          label: promotable ? "promote" : "promote disabled",
        })
      );
    }

    return { nodes: flowNodes, edges: flowEdges };
    // `now` only feeds the snapshot's relative label — one ~10-node rebuild per minute.
  }, [graph, selectedId, now, baseName, snapshotName, reducedMotion]);

  useEffect(() => {
    if (nodes.length === 0) {
      return;
    }
    const signature = `${nodes.length}`;
    const previous = lastFitSignature.current;
    lastFitSignature.current = signature;
    // The first framing with nodes present is left to the instant `fitView` prop, so
    // the graph never slides in from the top-left on load. Only reframe with an
    // animation once the signature actually changes (a worktree appearing/disappearing).
    // Re-running the effect with an unchanged signature (e.g. StrictMode's second mount
    // invocation) is a no-op.
    if (previous !== null && previous !== signature) {
      reactFlow.fitView({ padding: 0.2, maxZoom: 1, duration: 280 });
    }
  }, [nodes.length, reactFlow]);

  // Reframe when the pane resizes (window or split divider), so the graph scales to fit.
  // The first observation fires on mount, which the initial fitView already covers.
  useEffect(() => {
    const container = containerRef.current;
    if (!container) {
      return;
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    let skipInitial = true;
    const observer = new ResizeObserver(() => {
      if (skipInitial) {
        skipInitial = false;
        return;
      }
      clearTimeout(timer);
      timer = setTimeout(() => reactFlow.fitView({ padding: 0.2, maxZoom: 1 }), 120);
    });
    observer.observe(container);
    return () => {
      clearTimeout(timer);
      observer.disconnect();
    };
  }, [reactFlow]);

  const handleNodeClick: NodeMouseHandler = (_event, node) => {
    if (node.type === "summary") {
      return;
    }
    onSelect(node.id);
  };

  // React Flow makes each node's wrapper the tab stop (nodesFocusable); Enter/Space on the
  // focused node selects it, mirroring a click. The summary node stays inert, like onNodeClick.
  // Escape deselects — the keyboard counterpart of the pane-click deselect.
  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Escape") {
      onSelect(null);
      return;
    }
    if (event.key !== "Enter" && event.key !== " ") {
      return;
    }
    const nodeEl = (document.activeElement as HTMLElement | null)?.closest(".react-flow__node") as HTMLElement | null;
    const id = nodeEl?.dataset.id;
    const node = id ? nodes.find((candidate) => candidate.id === id) : undefined;
    if (!node || node.type === "summary") {
      return;
    }
    event.preventDefault();
    onSelect(node.id);
  };

  // The canvas is blank (just dots) when Postgres is unreachable or nothing resolved to a node —
  // offer a message + retry instead of an empty grid.
  const showOverlay = !graph.reachable || nodes.length === 0;

  return (
    <div className="relative h-full w-full" onKeyDown={handleKeyDown} ref={containerRef}>
      <ReactFlow
        edges={edges}
        edgesFocusable={false}
        fitView
        fitViewOptions={{ padding: 0.2, maxZoom: 1 }}
        maxZoom={1.5}
        minZoom={0.4}
        nodes={nodes}
        nodesConnectable={false}
        nodesDraggable={false}
        nodesFocusable
        nodeTypes={nodeTypes}
        onNodeClick={handleNodeClick}
        onPaneClick={() => onSelect(null)}
        proOptions={{ hideAttribution: true }}
      >
        <Background color="var(--grid-dot)" gap={22} size={1} variant={BackgroundVariant.Dots} />
        <Panel position="bottom-left">
          <ButtonGroup aria-label="Canvas controls">
            <Button aria-label="Zoom out" onClick={() => reactFlow.zoomOut()} size="xs" square variant="outline">
              <ZoomOutIcon />
            </Button>
            <Button
              aria-label="Fit view"
              onClick={() => reactFlow.fitView({ maxZoom: 1, padding: 0.2 })}
              size="xs"
              square
              variant="outline"
            >
              <FitViewIcon />
            </Button>
            <Button aria-label="Zoom in" onClick={() => reactFlow.zoomIn()} size="xs" square variant="outline">
              <ZoomInIcon />
            </Button>
          </ButtonGroup>
        </Panel>
      </ReactFlow>
      {showOverlay ? (
        <div className="absolute inset-0 z-20 flex flex-col items-center justify-center gap-3 bg-background p-6 text-center">
          <p className="text-muted-foreground text-sm">
            {graph.reachable ? "Nothing to show here yet." : "Postgres unreachable — the topology can't be drawn."}
          </p>
          <Button onClick={onRefresh} size="sm" variant="outline">
            <RefreshIcon data-icon="inline-start" />
            Retry
          </Button>
        </div>
      ) : null}
    </div>
  );
}

interface EdgeOptions {
  color: string;
  id: string;
  label?: string;
  opacity: number;
  pending?: boolean;
  source: string;
  target: string;
}

function flowEdge({ color, id, label, opacity, pending = false, source, target }: EdgeOptions): Edge {
  return {
    id,
    source,
    sourceHandle: "source-bottom",
    target,
    targetHandle: "target-top",
    type: "smoothstep",
    // Every edge points the way the data flows (base → snapshot → worktree).
    markerEnd: { type: MarkerType.ArrowClosed, color, width: 14, height: 14 },
    // Not animated: the dashed stroke alone conveys "pending" without a perpetual dashdraw.
    style: { stroke: color, strokeWidth: 1.5, opacity, ...(pending ? { strokeDasharray: "5 4" } : {}) },
    ...(label
      ? {
          label,
          labelStyle: { fill: "var(--muted-foreground)", fontSize: 10, opacity },
          labelBgStyle: { fill: "var(--surface-3)", fillOpacity: 1, opacity },
          labelBgPadding: [6, 3] as [number, number],
          labelBgBorderRadius: 9,
        }
      : {}),
  };
}
