import type { CollationMismatch, SnapshotDrift, SnapshotRunState, WorktreeNode } from "@shared/domain";
import type { Node } from "@xyflow/react";

export interface BaseLikeNodeData {
  /** Base role only: turns the status dot amber while the mismatch is unrepaired. */
  collationMismatch?: CollationMismatch | null;
  connections: number;
  drift?: SnapshotDrift | null;
  name: string;
  /** Promote-flow accent while a DB-backed worktree is selected: gold when promotable, neutral gray when blocked. */
  promoteHighlight?: "amber" | "neutral";
  role: "base" | "snapshot";
  /** Live rebuild state (snapshot role only) — outranks drift for status/spinner. */
  runState?: SnapshotRunState | null;
  sizeLabel: string;
  subtitle: string;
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

export type FlowNode = Node<BaseLikeNodeData, "base"> | Node<WorktreeNodeData, "worktree"> | Node<SummaryNodeData, "summary">;
