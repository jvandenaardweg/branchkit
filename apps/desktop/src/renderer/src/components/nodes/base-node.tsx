import { Spinner } from "@branchkit/ui/components/spinner";
import type { NodeProps } from "@xyflow/react";

import { DownloadIcon, LayersIcon } from "../icons";
import {
  collationStatus,
  connectionsActiveLabel,
  mainCheckoutDriftStatus,
  StatusDot,
  type StatusTone,
  snapshotDriftStatus,
} from "../status-pill";
import type { FlowNode } from "./node-data";
import { NodeShell } from "./node-shell";

type BaseFlowNode = Extract<FlowNode, { type: "base" }>;

function baseLikeStatus(data: BaseFlowNode["data"]): { status: string; tone: StatusTone } {
  const collation = collationStatus(data.collationMismatch ?? null);

  if (data.role === "snapshot") {
    // A live rebuild outranks drift: mid-rebuild the catalog row is stale or missing.
    if (data.runState?.status === "rebuilding") {
      return { status: "rebuilding from base", tone: "muted" };
    }

    if (data.runState?.status === "failed") {
      return { status: data.runState.error, tone: "red" };
    }

    // A mismatch (repairable by refreshing from base) outranks drift, matching the detail panel.
    if (collation) {
      return { status: `collation version mismatch (${collation.label})`, tone: collation.tone };
    }

    const drift = snapshotDriftStatus(data.drift ?? null, data.dataFreshness ?? null);

    return { status: drift.summary, tone: drift.tone };
  }

  if (collation) {
    return { status: `collation version mismatch (${collation.label})`, tone: collation.tone };
  }

  const originDrift = mainCheckoutDriftStatus(data.mainCheckoutDrift ?? null);

  if (originDrift.pullNeeded) {
    return { status: originDrift.label, tone: originDrift.tone };
  }

  if (data.pendingMigrations && data.pendingMigrations > 0) {
    return { status: `${data.pendingMigrations} pending migration${data.pendingMigrations === 1 ? "" : "s"}`, tone: "amber" };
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
      promoteHighlight={data.promoteHighlight}
      selected={selected}
      subtitle={data.subtitle}
      title={data.name}
      titleRight={
        data.receivingPromote ? (
          <DownloadIcon className="size-3.5 animate-pulse text-amber motion-reduce:animate-none" />
        ) : data.runState?.status === "rebuilding" ? (
          <Spinner className="size-3.5 text-muted-foreground" />
        ) : (
          <StatusDot title={status} tone={tone} />
        )
      }
    />
  );
}
