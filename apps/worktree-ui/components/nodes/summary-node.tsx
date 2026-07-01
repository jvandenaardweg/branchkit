import type { NodeProps } from "@xyflow/react";
import { BranchIcon } from "@/components/icons";
import type { FlowNode } from "./node-data";
import { NodeShell } from "./node-shell";

type SummaryFlowNode = Extract<FlowNode, { type: "summary" }>;

export function SummaryNode({ data, selected }: NodeProps<SummaryFlowNode>) {
  return (
    <NodeShell
      accent="muted"
      footer={<span>see table below</span>}
      icon={<BranchIcon className="size-5" />}
      selected={selected}
      subtitle="share base · no dedicated database"
      title={`${data.count} worktree${data.count === 1 ? "" : "s"}`}
    />
  );
}
