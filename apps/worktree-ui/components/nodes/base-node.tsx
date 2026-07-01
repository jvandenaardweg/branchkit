import type { NodeProps } from "@xyflow/react";
import { LayersIcon } from "@/components/icons";
import { connectionsActiveLabel, StatusDot, type StatusTone, snapshotDriftStatus } from "@/components/status-pill";
import type { FlowNode } from "./node-data";
import { NodeShell } from "./node-shell";

type BaseFlowNode = Extract<FlowNode, { type: "base" }>;

/**
 * Snapshot's status reflects drift vs base (both directions). Base only renders when its
 * database exists (see graph.base in lib/topology.ts), so it's always "up" here — an
 * idle DB with 0 active connections is not the same as a down/missing one.
 */
function baseLikeStatus(data: BaseFlowNode["data"]): { status: string; tone: StatusTone } {
  if (data.role === "snapshot") {
    const drift = snapshotDriftStatus(data.drift ?? null);
    return { status: drift.summary, tone: drift.tone };
  }
  return { status: "up", tone: "green" };
}

export function BaseNode({ data, selected }: NodeProps<BaseFlowNode>) {
  const { status, tone } = baseLikeStatus(data);
  return (
    <NodeShell
      accent={data.role === "base" ? "green" : "amber"}
      footer={
        <div className="flex w-full items-center justify-between gap-2">
          <span>{connectionsActiveLabel(data.connections)}</span>
          <span>{data.sizeLabel}</span>
        </div>
      }
      icon={<LayersIcon className="size-5" />}
      promoteHighlight={data.role === "base" && Boolean(data.promoteHighlight)}
      selected={selected}
      subtitle={data.subtitle}
      title={data.name}
      titleRight={<StatusDot title={status} tone={tone} />}
    />
  );
}
