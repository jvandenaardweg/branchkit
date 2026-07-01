import type { Node } from "@xyflow/react";
import type { SnapshotDrift, WorktreeNode } from "@/lib/types";

export interface BaseLikeNodeData {
  connections: number;
  /** Snapshot only: drift vs base in both directions. null = unknown. */
  drift?: SnapshotDrift | null;
  name: string;
  /** Base only: amber border when a worktree with a DB is selected (promote target). */
  promoteHighlight?: boolean;
  role: "base" | "snapshot";
  sizeLabel: string;
  subtitle: string;
  [key: string]: unknown;
}

export interface BackupsNodeData {
  count: number;
  latestLabel: string | null;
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
  | Node<BackupsNodeData, "backups">
  | Node<WorktreeNodeData, "worktree">
  | Node<SummaryNodeData, "summary">;
