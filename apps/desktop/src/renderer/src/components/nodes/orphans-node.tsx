import type { NodeProps } from "@xyflow/react";
import { UnlinkIcon } from "../icons";
import type { FlowNode } from "./node-data";
import { NodeShell } from "./node-shell";

type OrphansFlowNode = Extract<FlowNode, { type: "orphans" }>;

export function OrphansNode({ data, selected }: NodeProps<OrphansFlowNode>) {
  return (
    <NodeShell
      accent="muted"
      footer={<span>{data.totalSizeLabel}</span>}
      icon={<UnlinkIcon className="size-5" />}
      selected={selected}
      subtitle={data.protectedCount > 0 ? `no worktree claims these, ${data.protectedCount} protected` : "no worktree claims these"}
      title={`Orphaned (${data.count})`}
    />
  );
}
