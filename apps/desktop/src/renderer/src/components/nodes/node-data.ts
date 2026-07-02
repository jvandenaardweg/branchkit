import type { SnapshotDrift, SnapshotRunState, WorktreeNode } from "@shared/domain";
import type { Node } from "@xyflow/react";

export interface BaseLikeNodeData {
  connections: number;
  drift?: SnapshotDrift | null;
  name: string;
  promoteHighlight?: boolean;
  role: "base" | "snapshot";
  /** Live rebuild state (snapshot role only) — outranks drift for status/spinner. */
  runState?: SnapshotRunState | null;
  sizeLabel: string;
  subtitle: string;
  [key: string]: unknown;
}

export interface OrphansNodeData {
  count: number;
  protectedCount: number;
  totalSizeLabel: string;
  [key: string]: unknown;
}

export interface WorktreeNodeData {
  worktree: WorktreeNode;
  [key: string]: unknown;
}

export interface SummaryNodeData {
  count: number;
  [key: string]: unknown;
}

export type FlowNode =
  | Node<BaseLikeNodeData, "base">
  | Node<OrphansNodeData, "orphans">
  | Node<WorktreeNodeData, "worktree">
  | Node<SummaryNodeData, "summary">;
