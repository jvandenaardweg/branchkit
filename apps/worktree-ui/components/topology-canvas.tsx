"use client";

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
import { useEffect, useMemo, useRef } from "react";
import { snapshotDriftStatus } from "@/components/status-pill";
import type { TopologyGraph } from "@/lib/types";
import { BackupsNode } from "./nodes/backups-node";
import { BaseNode } from "./nodes/base-node";
import type { FlowNode } from "./nodes/node-data";
import { SummaryNode } from "./nodes/summary-node";
import { WorktreeNode } from "./nodes/worktree-node";

const NODE_W = 260;
// Approximate rendered height (header + footer). Seeded as initialWidth/Height on
// every node so React Flow can compute a correct fitView on the first synchronous
// render instead of snapping after async measurement (which looked like a slide-in).
const NODE_H = 96;
const GAP = 48;
// Wider than the standard GAP so the base -> backups side-attachment reads as a
// distinct, secondary relationship rather than a tight row neighbor.
const BACKUPS_GAP = 96;
const ROW_SNAPSHOT_Y = 180;
const ROW_WT_Y = 380;

const EDGE_COLOR = "var(--color-line-strong)";

// The promote edge runs from the worktree row up to base, straight through the
// snapshot row in between. Exiting/entering from the top/bottom center — directly
// through snapshot's column — made the line look like it cut through the node. It
// exits and enters from whichever side (left/right) sits further from snapshot's
// column instead, so the whole path bows around snapshot rather than through it.
const nodeTypes = {
  base: BaseNode,
  backups: BackupsNode,
  worktree: WorktreeNode,
  summary: SummaryNode,
};

export type SelectionId = string | null;

interface TopologyCanvasProps {
  graph: TopologyGraph;
  onSelect: (id: SelectionId) => void;
  selectedId: SelectionId;
  showAll: boolean;
}

function lineageFor(selectedId: SelectionId): Set<string> | null {
  if (selectedId?.startsWith("wt:")) {
    return new Set([selectedId, "snapshot", "base"]);
  }
  return null;
}

export function TopologyCanvas(props: TopologyCanvasProps) {
  return (
    <ReactFlowProvider>
      <TopologyCanvasInner {...props} />
    </ReactFlowProvider>
  );
}

function TopologyCanvasInner({ graph, onSelect, selectedId, showAll }: TopologyCanvasProps) {
  const reactFlow = useReactFlow();
  const skipShowAllFit = useRef(true);

  const { nodes, edges } = useMemo(() => {
    const lineage = lineageFor(selectedId);
    const dim = (id: string): number => (lineage && !lineage.has(id) ? 0.35 : 1);

    const withDbCount = graph.worktrees.filter((wt) => wt.dbExists).length;
    const noDbCount = graph.worktrees.length - withDbCount;
    // The topology is DB-centric: by default only show worktrees with their own
    // database. When none have a DB yet, collapse the rest into one summary node;
    // once any worktree has a DB, show those individually and hide the summary.
    const visibleWorktrees = showAll ? graph.worktrees : graph.worktrees.filter((wt) => wt.dbExists);
    const showSummary = !showAll && withDbCount === 0 && noDbCount > 0;

    const rowItems = Math.max(visibleWorktrees.length + (showSummary ? 1 : 0), 1);
    const rowWidth = rowItems * (NODE_W + GAP) - GAP;
    // The worktree row forks from `cloneSource` (snapshot if it exists, else base),
    // so that node must sit centered directly above the worktree row. Base then sits
    // directly above the clone source (its only child in this vertical chain), so the
    // base -> snapshot edge is a clean straight line. Backups attaches to base's right
    // as a side note rather than another row in the vertical chain.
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

    const cloneSource = graph.snapshot ? "snapshot" : "base";

    if (graph.snapshot) {
      const snapshotSubtitleDrift = snapshotDriftStatus(graph.snapshot.drift);
      flowNodes.push({
        id: "snapshot",
        type: "base",
        position: { x: cloneSourceX, y: ROW_SNAPSHOT_Y },
        initialWidth: NODE_W,
        initialHeight: NODE_H,
        selected: selectedId === "snapshot",
        style: { opacity: dim("snapshot") },
        data: {
          connections: graph.snapshot.connections,
          drift: graph.snapshot.drift,
          name: graph.snapshot.name,
          role: "snapshot",
          sizeLabel: graph.snapshot.sizeLabel,
          subtitle:
            snapshotSubtitleDrift.known && !snapshotSubtitleDrift.inSync
              ? snapshotSubtitleDrift.short
              : graph.snapshot.meta.snapshotAt
                ? `refreshed ${relativeTime(graph.snapshot.meta.snapshotAt)}`
                : "clone source",
        },
      } satisfies FlowNode);
      flowEdges.push(
        flowEdge({
          id: "e-base-snapshot",
          source: "base",
          target: "snapshot",
          label: "refresh",
          color: EDGE_COLOR,
          opacity: dim("snapshot"),
        })
      );
    }

    if (graph.base) {
      flowNodes.push({
        id: "backups",
        type: "backups",
        position: { x: baseX + NODE_W + BACKUPS_GAP, y: 0 },
        initialWidth: NODE_W,
        initialHeight: NODE_H,
        selected: selectedId === "backups",
        style: { opacity: dim("backups") },
        data: {
          count: graph.backups.length,
          latestLabel: graph.backups[0]?.createdAt ? relativeTime(graph.backups[0].createdAt) : null,
          totalSizeLabel: `${graph.backups.length} database${graph.backups.length === 1 ? "" : "s"}`,
        },
      } satisfies FlowNode);
      flowEdges.push({
        id: "e-base-backups",
        source: "base",
        sourceHandle: "source-right",
        target: "backups",
        targetHandle: "target-left",
        type: "smoothstep",
        label: "backup",
        style: { stroke: EDGE_COLOR, strokeWidth: 1.5, opacity: dim("backups") },
        labelStyle: { fill: "var(--color-muted)", fontSize: 9, opacity: dim("backups") },
        labelBgStyle: { fill: "var(--color-panel-3)", fillOpacity: 1, opacity: dim("backups") },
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

      // Existing clone: solid. Not-yet-created: dashed + animated flowing
      // snapshot -> worktree, signalling it can be created from snapshot.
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

    // Promote flows up from the selected worktree to base — only meaningful once
    // the worktree actually has a database.
    if (promoteFlowActive && selectedWorktree) {
      const selectedIndex = visibleWorktrees.findIndex((wt) => wt.path === selectedWorktree.path);
      const selectedCenterX = selectedIndex >= 0 ? selectedIndex * (NODE_W + GAP) + NODE_W / 2 : cloneSourceX + NODE_W / 2;
      // Exit/enter from whichever side sits further from snapshot's column, so the
      // path bows around it instead of running straight through its footprint.
      const exitsLeft = selectedCenterX <= cloneSourceX + NODE_W / 2;
      flowEdges.push({
        id: "e-promote",
        source: `wt:${selectedWorktree.path}`,
        sourceHandle: exitsLeft ? "source-left" : "source-right",
        target: "base",
        targetHandle: exitsLeft ? "target-left" : "target-right",
        type: "smoothstep",
        animated: true,
        label: "promote",
        style: { stroke: "var(--color-amber)", strokeWidth: 1.5, strokeDasharray: "5 4" },
        // Amber badge background (matching the line) with dark text for contrast,
        // instead of the neutral panel background used by every other edge label.
        labelStyle: { fill: "#000", fontSize: 9, fontWeight: 600 },
        labelBgStyle: { fill: "var(--color-amber)", fillOpacity: 1 },
        labelBgPadding: [6, 3],
        labelBgBorderRadius: 9,
      });
    }

    return { nodes: flowNodes, edges: flowEdges };
  }, [graph, selectedId, showAll]);

  // Initial centering is handled by the `fitView` prop (React Flow waits for the
  // nodes to be measured, then fits with no animation). Here we only animate a
  // refit when the user toggles With DB / All; the initial run is skipped.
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

  const handleNodeClick: NodeMouseHandler = (_event, node) => {
    if (node.type === "summary") {
      return;
    }
    onSelect(node.id);
  };

  return (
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
  );
}

interface EdgeOptions {
  color: string;
  id: string;
  label: string;
  opacity: number;
  /** Dashed + animated, to signal a not-yet-materialized flow (e.g. pending create). */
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
    label,
    animated: pending,
    style: { stroke: color, strokeWidth: 1.5, opacity, ...(pending ? { strokeDasharray: "5 4" } : {}) },
    labelStyle: { fill: "var(--color-muted)", fontSize: 9, opacity },
    // fillOpacity overrides React Flow's default 0.75 so the line can't show through the pill.
    labelBgStyle: { fill: "var(--color-panel-3)", fillOpacity: 1, opacity },
    labelBgPadding: [6, 3],
    labelBgBorderRadius: 9,
  };
}

function relativeTime(iso: string): string {
  const diffMs = Date.now() - new Date(iso).getTime();
  const mins = Math.round(diffMs / 60_000);
  if (mins < 1) {
    return "just now";
  }
  if (mins < 60) {
    return `${mins}m ago`;
  }
  const hours = Math.round(mins / 60);
  if (hours < 24) {
    return `${hours}h ago`;
  }
  return `${Math.round(hours / 24)}d ago`;
}
