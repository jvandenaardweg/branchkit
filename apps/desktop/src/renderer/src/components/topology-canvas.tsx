import type { TopologyGraph } from "@shared/domain";
import {
  Background,
  BackgroundVariant,
  Controls,
  type Edge,
  type Node,
  type NodeMouseHandler,
  ReactFlow,
  ReactFlowProvider,
  useReactFlow,
} from "@xyflow/react";
import { memo, useEffect, useMemo, useRef } from "react";
import { useNow } from "../hooks/use-now";
import { relativeTimeFromIso } from "../lib/relative-time";
import { BaseNode } from "./nodes/base-node";
import type { FlowNode } from "./nodes/node-data";
import { OrphansNode } from "./nodes/orphans-node";
import { SummaryNode } from "./nodes/summary-node";
import { WorktreeNode } from "./nodes/worktree-node";
import { snapshotDriftStatus } from "./status-pill";

const NODE_W = 260;
const NODE_H = 96;
const GAP = 48;
const SIDE_GAP = 96;
const ROW_SNAPSHOT_Y = 180;
const ROW_WT_Y = 380;

const EDGE_COLOR = "var(--color-line-strong)";

const nodeTypes = {
  base: BaseNode,
  orphans: OrphansNode,
  worktree: WorktreeNode,
  summary: SummaryNode,
};

export type SelectionId = string | null;

interface TopologyCanvasProps {
  graph: TopologyGraph;
  onSelect: (id: SelectionId) => void;
  selectedId: SelectionId;
  showAll: boolean;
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

function TopologyCanvasInner({ graph, onSelect, selectedId, showAll, snapshotName }: TopologyCanvasProps) {
  const reactFlow = useReactFlow();
  const skipShowAllFit = useRef(true);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const now = useNow();

  const { nodes, edges } = useMemo(() => {
    const lineage = lineageFor(selectedId);
    const dim = (id: string): number => (lineage && !lineage.has(id) ? 0.35 : 1);

    const withDbCount = graph.worktrees.filter((wt) => wt.dbExists).length;
    const noDbCount = graph.worktrees.length - withDbCount;
    const visibleWorktrees = showAll ? graph.worktrees : graph.worktrees.filter((wt) => wt.dbExists);
    const showSummary = graph.reachable && !showAll && withDbCount === 0 && noDbCount > 0;

    const rowItems = Math.max(visibleWorktrees.length + (showSummary ? 1 : 0), 1);
    const rowWidth = rowItems * (NODE_W + GAP) - GAP;
    const cloneSourceX = rowWidth / 2 - NODE_W / 2;
    const baseX = cloneSourceX;

    const flowNodes: Node[] = [];
    const flowEdges: Edge[] = [];

    const selectedWorktree = selectedId?.startsWith("wt:") ? graph.worktrees.find((wt) => `wt:${wt.path}` === selectedId) : undefined;
    const promoteFlowActive = Boolean(selectedWorktree?.dbExists);

    if (graph.base) {
      flowNodes.push({
        id: "base",
        type: "base",
        position: { x: baseX, y: 0 },
        initialWidth: NODE_W,
        initialHeight: NODE_H,
        selected: selectedId === "base",
        style: { opacity: dim("base") },
        data: {
          connections: graph.base.connections,
          name: graph.base.name,
          promoteHighlight: promoteFlowActive,
          role: "base",
          sizeLabel: graph.base.sizeLabel,
          subtitle: "authoritative local data",
        },
      } satisfies FlowNode);
    }

    // A rebuild in flight (or failed) keeps the snapshot node rendered even while the
    // DB is absent from the catalog — first build AND the mid-promote drop window —
    // so the node never flickers to missing and clone edges keep their source.
    const snapshotState = graph.snapshotState ?? null;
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
          connections: graph.snapshot?.connections ?? 0,
          drift: graph.snapshot?.drift ?? null,
          name: graph.snapshot?.name ?? snapshotName,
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
      flowEdges.push(
        flowEdge({
          id: "e-base-snapshot",
          source: "base",
          target: "snapshot",
          color: EDGE_COLOR,
          opacity: dim("snapshot"),
        })
      );
    }

    if (graph.orphans.length > 0) {
      // Right of the snapshot. The dashed edge marks defunct lineage: these were
      // cloned from the snapshot, nothing consumes them anymore.
      flowNodes.push({
        id: "orphans",
        type: "orphans",
        position: { x: cloneSourceX + NODE_W + SIDE_GAP, y: ROW_SNAPSHOT_Y },
        initialWidth: NODE_W,
        initialHeight: NODE_H,
        selected: selectedId === "orphans",
        style: { opacity: dim("orphans") },
        data: {
          count: graph.orphans.length,
          protectedCount: graph.orphans.filter((orphan) => orphan.meta.protectedAt).length,
          totalSizeLabel: `${graph.orphans.length} database${graph.orphans.length === 1 ? "" : "s"}`,
        },
      } satisfies FlowNode);
      flowEdges.push({
        id: "e-snapshot-orphans",
        source: cloneSource,
        sourceHandle: "source-right",
        target: "orphans",
        targetHandle: "target-left",
        type: "smoothstep",
        label: "orphaned",
        style: { stroke: EDGE_COLOR, strokeWidth: 1.5, strokeDasharray: "5 4", opacity: dim("orphans") },
        labelStyle: { fill: "var(--color-muted)", fontSize: 9, opacity: dim("orphans") },
        labelBgStyle: { fill: "var(--color-panel-3)", fillOpacity: 1, opacity: dim("orphans") },
        labelBgPadding: [6, 3],
        labelBgBorderRadius: 9,
      });
    }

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
        data: { worktree: wt },
      } satisfies FlowNode);

      flowEdges.push(
        flowEdge({
          id: `e-clone-${index}`,
          source: cloneSource,
          target: id,
          label: wt.dbExists ? "clone" : "create",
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

    if (promoteFlowActive && selectedWorktree) {
      const selectedIndex = visibleWorktrees.findIndex((wt) => wt.path === selectedWorktree.path);
      const selectedCenterX = selectedIndex >= 0 ? selectedIndex * (NODE_W + GAP) + NODE_W / 2 : cloneSourceX + NODE_W / 2;
      const exitsLeft = selectedCenterX <= cloneSourceX + NODE_W / 2;
      // Static on purpose: this edge shows in a normal resting state (any DB-backed
      // selection), and React Flow's dashdraw animation burns compositor time forever.
      // A `promoteRunning` prop could restore motion for an actually-running promote.
      flowEdges.push({
        id: "e-promote",
        source: `wt:${selectedWorktree.path}`,
        sourceHandle: exitsLeft ? "source-left" : "source-right",
        target: "base",
        targetHandle: exitsLeft ? "target-left" : "target-right",
        type: "smoothstep",
        label: "promote",
        style: { stroke: "var(--color-amber)", strokeWidth: 1.5, strokeDasharray: "5 4" },
        labelStyle: { fill: "#000", fontSize: 9, fontWeight: 600 },
        labelBgStyle: { fill: "var(--color-amber)", fillOpacity: 1 },
        labelBgPadding: [6, 3],
        labelBgBorderRadius: 9,
      });
    }

    return { nodes: flowNodes, edges: flowEdges };
    // `now` only feeds the snapshot's relative label — one ~10-node rebuild per minute.
  }, [graph, selectedId, showAll, now]);

  useEffect(() => {
    if (skipShowAllFit.current) {
      skipShowAllFit.current = false;
      return;
    }
    if (nodes.length === 0) {
      return;
    }
    reactFlow.fitView({ padding: 0.2, maxZoom: 1, duration: 400 });
  }, [showAll, nodes.length, reactFlow]);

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

  return (
    <div className="h-full w-full" ref={containerRef}>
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
        nodeTypes={nodeTypes}
        onNodeClick={handleNodeClick}
        onPaneClick={() => onSelect(null)}
        proOptions={{ hideAttribution: true }}
      >
        <Background color="var(--color-line-strong)" gap={22} size={1} variant={BackgroundVariant.Dots} />
        <Controls fitViewOptions={{ padding: 0.2, maxZoom: 1 }} orientation="horizontal" position="bottom-left" showInteractive={false} />
      </ReactFlow>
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
    // Not animated: the dashed stroke alone conveys "pending" without a perpetual dashdraw.
    style: { stroke: color, strokeWidth: 1.5, opacity, ...(pending ? { strokeDasharray: "5 4" } : {}) },
    ...(label
      ? {
          label,
          labelStyle: { fill: "var(--color-muted)", fontSize: 9, opacity },
          labelBgStyle: { fill: "var(--color-panel-3)", fillOpacity: 1, opacity },
          labelBgPadding: [6, 3] as [number, number],
          labelBgBorderRadius: 9,
        }
      : {}),
  };
}
