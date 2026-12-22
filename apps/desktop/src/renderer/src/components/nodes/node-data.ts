import type {
  CollationMismatch,
  MainCheckoutDrift,
  SnapshotDataFreshness,
  SnapshotDrift,
  SnapshotRunState,
  WorktreeNode,
} from "@shared/domain";
import type { Node } from "@xyflow/react";

export interface BaseLikeNodeData {
  /** Base role only: turns the status dot amber while the mismatch is unrepaired. */
  collationMismatch?: CollationMismatch | null;
  connections: number;
  /** Snapshot role only: base rows written since the snapshot was taken. */
  dataFreshness?: SnapshotDataFreshness | null;
  drift?: SnapshotDrift | null;
  /** Base role only: local main checkout vs origin (null when origin state is unknown). */
  mainCheckoutDrift?: MainCheckoutDrift | null;
  name: string;
  /** Base role only: number of migrations committed on the default branch but not applied. */
  pendingMigrations?: number;
  /** Promote-flow accent (base + snapshot): gold while a DB-backed worktree is selected, blocked or not. */
  promoteHighlight?: boolean;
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
  /** Worktree databases that exist, also bucketed by migration-pill tone in `tally`. */
  dbCount: number;
  /** Roll-up by the same pill tones the table shows (green in sync / amber pending / red blocked / muted unverified). */
  tally: { amber: number; green: number; muted: number; red: number };
  [key: string]: unknown;
}

export type FlowNode = Node<BaseLikeNodeData, "base"> | Node<WorktreeNodeData, "worktree"> | Node<SummaryNodeData, "summary">;
