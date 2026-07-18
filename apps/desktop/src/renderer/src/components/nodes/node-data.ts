import type { CollationMismatch, SnapshotDrift, SnapshotRunState, WorktreeNode } from "@shared/domain";
import type { Node } from "@xyflow/react";

export interface BaseLikeNodeData {
  /** Base role only: number of origin-committed migrations the main checkout lacks (pull needed). */
  behindOriginMigrations?: number;
  /** Base role only: turns the status dot amber while the mismatch is unrepaired. */
  collationMismatch?: CollationMismatch | null;
  connections: number;
  drift?: SnapshotDrift | null;
  name: string;
  /** Base role only: number of migrations committed on the default branch but not applied. */
  pendingMigrations?: number;
  /**
   * Promote-flow accent while a DB-backed worktree is selected: gold when promotable
   * (base + snapshot), neutral gray when blocked (base only).
   */
  promoteHighlight?: "amber" | "neutral";
  /** Base role only: a promote is replacing this DB right now — show the receiving state. */
  receivingPromote?: boolean;
  role: "base" | "snapshot";
  /** Live rebuild state (snapshot role only) — outranks drift for status/spinner. */
  runState?: SnapshotRunState | null;
  sizeLabel: string;
  subtitle: string;
  [key: string]: unknown;
}

export interface WorktreeNodeData {
  /** This worktree's DB is being promoted into base right now — show the sending state. */
  promoting?: boolean;
  worktree: WorktreeNode;
  [key: string]: unknown;
}

export interface SummaryNodeData {
  count: number;
  [key: string]: unknown;
}

export type FlowNode = Node<BaseLikeNodeData, "base"> | Node<WorktreeNodeData, "worktree"> | Node<SummaryNodeData, "summary">;
