import type { NodeProps } from "@xyflow/react";
import { ArchiveIcon } from "@/components/icons";
import type { FlowNode } from "./node-data";
import { NodeShell } from "./node-shell";

type BackupsFlowNode = Extract<FlowNode, { type: "backups" }>;

export function BackupsNode({ data, selected }: NodeProps<BackupsFlowNode>) {
  return (
    <NodeShell
      accent="muted"
      footer={<span>{data.totalSizeLabel}</span>}
      icon={<ArchiveIcon className="size-5" />}
      selected={selected}
      subtitle={data.latestLabel ? `latest ${data.latestLabel}` : "no backups yet"}
      title={`Backups (${data.count})`}
    />
  );
}
