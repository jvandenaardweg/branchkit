import type { NodeProps } from "@xyflow/react";
import { BranchIcon } from "@/components/icons";
import { connectionsActiveLabel, PromoteCount, WorktreeStatusDot } from "@/components/status-pill";
import type { FlowNode } from "./node-data";
import { NodeShell } from "./node-shell";

type WorktreeFlowNode = Extract<FlowNode, { type: "worktree" }>;

export function WorktreeNode({ data, selected }: NodeProps<WorktreeFlowNode>) {
  const { worktree } = data;

  return (
    <NodeShell
      accent="purple"
      footer={
        worktree.dbExists ? (
          <div className="flex w-full items-center justify-between gap-2">
            <span>{`${connectionsActiveLabel(worktree.connections)} · ${worktree.sizeLabel}`}</span>
            <PromoteCount dbExists={worktree.dbExists} migrations={worktree.migrations} />
          </div>
        ) : undefined
      }
      icon={<BranchIcon className="size-5" />}
      selected={selected}
      selectedTone={worktree.dbExists ? "amber" : "default"}
      subtitle={<span className="font-mono">{worktree.dbExists ? worktree.dbName : "no database"}</span>}
      title={worktree.branch ?? "(detached)"}
      titleRight={<WorktreeStatusDot connections={worktree.connections} dbExists={worktree.dbExists} />}
    />
  );
}
