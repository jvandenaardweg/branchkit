import { Badge } from "@branchkit/ui/components/badge";
import { Button } from "@branchkit/ui/components/button";
import { Card } from "@branchkit/ui/components/card";
import { EmptyState } from "@branchkit/ui/components/empty-state";
import type { ActionKind, ActionRequest, NamingSettings, TopologyGraph } from "@shared/domain";
import type { ReactNode } from "react";

import { useNow } from "../hooks/use-now";
import { relativeTimeFromIso } from "../lib/relative-time";
import type { SelectionId } from "../lib/selection";
import { OrphansDetail } from "./detail/orphans-detail";
import { WarningIcon } from "./icons";
import { ProvisioningExplainer } from "./provisioning-explainer";
import { collationStatus, InlineStatus, NodeMetaLine, snapshotDriftStatus } from "./status-pill";

/**
 * The detail pane's no-selection body: base + snapshot at a glance (each header opens
 * the full node detail), the orphans list, and — for a project with zero worktrees —
 * the `git worktree add` education block, so the overview doubles as the empty state.
 */
export function ProjectOverview({
  busy,
  graph,
  naming,
  onAction,
  onOpenIntegrations,
  onSelect,
  onSetProtected,
  reachable,
}: {
  busy: ActionKind | null;
  graph: TopologyGraph;
  naming: NamingSettings;
  onAction: (request: ActionRequest) => void;
  onOpenIntegrations: () => void;
  /** Opens a node's full detail (base/snapshot), same as clicking its canvas node. */
  onSelect: (id: SelectionId) => void;
  onSetProtected: (dbName: string, value: boolean) => void;
  reachable: boolean;
}) {
  return (
    <div className="@container flex flex-col gap-4 p-4">
      {graph.worktrees.length === 0 ? (
        <>
          <EmptyState
            className="shrink-0"
            title={
              <>
                No linked worktrees. Add one with <code className="text-foreground">git worktree add</code>.
              </>
            }
            variant="card"
          />
          <ProvisioningExplainer compact onOpenIntegrations={onOpenIntegrations} />
        </>
      ) : null}
      <div className="grid grid-cols-1 items-start gap-4 @2xl:grid-cols-2">
        <BaseOverviewCard busy={busy} graph={graph} naming={naming} onAction={onAction} onSelect={onSelect} reachable={reachable} />
        <SnapshotOverviewCard busy={busy} graph={graph} naming={naming} onAction={onAction} onSelect={onSelect} reachable={reachable} />
        {graph.orphans.length > 0 || graph.unclaimed.length > 0 || !reachable ? (
          <Card className="@2xl:col-span-2" variant="inset">
            <OrphansDetail
              busy={busy}
              onAction={onAction}
              onSetProtected={onSetProtected}
              orphans={graph.orphans}
              reachable={reachable}
              unclaimed={graph.unclaimed}
            />
          </Card>
        ) : null}
      </div>
    </div>
  );
}

/** Card header: role label + mono database name, clicking opens the node's full detail. */
function NodeCardHeader({ label, name, onOpen }: { label: string; name: string; onOpen: () => void }) {
  return (
    <button
      className="group flex min-w-0 cursor-pointer items-center gap-2 self-start rounded text-left outline-none focus-visible:ring-2 focus-visible:ring-ring"
      onClick={onOpen}
      type="button"
    >
      <span className="shrink-0 font-medium text-foreground text-sm group-hover:underline">{label}</span>
      <span className="min-w-0 truncate font-mono text-muted-foreground text-xs" title={name}>
        {name}
      </span>
    </button>
  );
}

function UnknownStateLine(): ReactNode {
  return <p className="text-faint text-xs">state unknown — Postgres is unreachable.</p>;
}

function BaseOverviewCard({
  busy,
  graph,
  naming,
  onAction,
  onSelect,
  reachable,
}: {
  busy: ActionKind | null;
  graph: TopologyGraph;
  naming: NamingSettings;
  onAction: (request: ActionRequest) => void;
  onSelect: (id: SelectionId) => void;
  reachable: boolean;
}) {
  const base = graph.base;
  const pending = graph.baseMigrationStatus?.pending.length ?? 0;

  return (
    <Card variant="inset">
      <NodeCardHeader label="Base" name={base?.name ?? naming.baseDbName} onOpen={() => onSelect("base")} />
      {base ? (
        <>
          <NodeMetaLine connections={base.connections} sizeLabel={base.sizeLabel} />
          {base.collationMismatch ? <p className="text-amber text-xs">{collationStatus(base.collationMismatch)?.label}</p> : null}
          {pending > 0 ? (
            <p className="text-amber text-xs">
              {pending} migration{pending === 1 ? "" : "s"} committed on the default branch but not applied
            </p>
          ) : null}
          <Button
            className="self-start"
            disabled={busy !== null}
            loading={busy === "backup"}
            onClick={() => onAction({ kind: "backup" })}
            size="sm"
          >
            {busy === "backup" ? "Backing up…" : "Create backup"}
          </Button>
        </>
      ) : reachable ? (
        <p className="text-faint text-xs">no base database yet</p>
      ) : (
        <UnknownStateLine />
      )}
    </Card>
  );
}

function SnapshotOverviewCard({
  busy,
  graph,
  naming,
  onAction,
  onSelect,
  reachable,
}: {
  busy: ActionKind | null;
  graph: TopologyGraph;
  naming: NamingSettings;
  onAction: (request: ActionRequest) => void;
  onSelect: (id: SelectionId) => void;
  reachable: boolean;
}) {
  const now = useNow();
  const snapshot = graph.snapshot;
  const rebuilding = graph.snapshotState?.status === "rebuilding";
  const drift = snapshotDriftStatus(snapshot?.drift ?? null, snapshot?.dataFreshness ?? null);

  return (
    <Card variant="inset">
      <NodeCardHeader label="Snapshot" name={snapshot?.name ?? naming.snapshotDbName} onOpen={() => onSelect("snapshot")} />
      {snapshot ? (
        <>
          <NodeMetaLine connections={snapshot.connections} sizeLabel={snapshot.sizeLabel}>
            {snapshot.meta.snapshotAt ? (
              <span title={new Date(snapshot.meta.snapshotAt).toLocaleString()}>
                snapshot taken {relativeTimeFromIso(snapshot.meta.snapshotAt, now)}
              </span>
            ) : null}
          </NodeMetaLine>
          {drift.known ? (
            drift.inSync ? (
              <InlineStatus tone="green">{drift.summary}</InlineStatus>
            ) : (
              <Badge className="self-start" tone={drift.tone}>
                <WarningIcon aria-hidden className="size-3" />
                {drift.summary}
              </Badge>
            )
          ) : null}
        </>
      ) : reachable ? (
        <p className="text-faint text-xs">{rebuilding ? "creating snapshot…" : "no snapshot yet"}</p>
      ) : (
        <UnknownStateLine />
      )}
      {reachable ? (
        <Button
          className="self-start"
          disabled={busy !== null || rebuilding}
          loading={busy === "refresh"}
          onClick={() => onAction({ kind: "refresh" })}
          size="sm"
        >
          {busy === "refresh" ? "Refreshing…" : "Rebuild snapshot"}
        </Button>
      ) : null}
    </Card>
  );
}
