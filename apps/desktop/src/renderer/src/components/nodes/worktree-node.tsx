import type { NodeProps } from "@xyflow/react";

import { BranchIcon, LockIcon, UploadIcon } from "../icons";
import { connectionsActiveLabel, PromoteCount, WorktreeStatusDot } from "../status-pill";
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
      icon={worktree.dbExists && worktree.meta.protectedAt ? <LockIcon className="size-5" /> : <BranchIcon className="size-5" />}
      selected={selected}
      // Gold selection whenever this worktree is in the promote flow (DB-backed),
      // blocked or not — matching the gold promote edge, whose label says "disabled".
      selectedTone={worktree.dbExists ? "amber" : "default"}
      subtitle={<span className="font-mono">{worktree.dbExists ? worktree.dbName : "no database"}</span>}
      title={worktree.branch ?? "(detached)"}
      titleRight={
        data.promoting ? (
          <UploadIcon className="size-3.5 animate-pulse text-amber motion-reduce:animate-none" />
        ) : (
          <WorktreeStatusDot dbExists={worktree.dbExists} />
        )
      }
    />
  );
}
