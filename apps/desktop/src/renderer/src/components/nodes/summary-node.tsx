import type { NodeProps } from "@xyflow/react";

import { DatabaseIcon } from "../icons";
import type { FlowNode, SummaryNodeData } from "./node-data";
import { NodeShell } from "./node-shell";

type SummaryFlowNode = Extract<FlowNode, { type: "summary" }>;

/** Roll-up segments in the table's pill vocabulary, healthiest first; zero-count segments are hidden. */
const SEGMENTS: { label: string; tone: keyof SummaryNodeData["tally"] }[] = [
  { label: "in sync", tone: "green" },
  { label: "pending", tone: "amber" },
  { label: "blocked", tone: "red" },
  { label: "unverified", tone: "muted" },
];

/**
 * The inert stand-in for the topology's single worktree slot: a dashed, unconnected,
 * non-clickable roll-up of every worktree database. Selecting a worktree (table row or
 * restored selection) replaces it with that worktree's real node.
 */
export function SummaryNode({ data }: NodeProps<SummaryFlowNode>) {
  // Plain comma-joined text — NodeShell's subtitle truncates it when it overflows.
  const rollup = SEGMENTS.filter(({ tone }) => data.tally[tone] > 0)
    .map(({ label, tone }) => `${data.tally[tone]} ${label}`)
    .join(", ");

  return (
    <NodeShell
      accent="muted"
      dashed
      footer={<span>0 worktrees selected</span>}
      icon={<DatabaseIcon className="size-5" />}
      interactive={false}
      subtitle={rollup || "cloned from the snapshot per worktree"}
      title={data.dbCount > 0 ? `${data.dbCount} worktree database${data.dbCount === 1 ? "" : "s"}` : "No worktree databases yet"}
    />
  );
}
