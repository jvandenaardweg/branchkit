import type { ActionKind, ActionRequest, BackupNode, BaseLikeNode, CollationMismatch, NamingSettings } from "@shared/domain";
import { useState } from "react";
import { useNow } from "../../hooks/use-now";
import { relativeTimeFromIso } from "../../lib/relative-time";
import { ConnectionField } from "../connection-field";
import { InfoIcon } from "../icons";
import { collationStatus, connectionsActiveLabel, StatusDot, snapshotDriftStatus } from "../status-pill";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Card } from "../ui/card";
import { Collapsible } from "../ui/collapsible";
import { ConfirmDialog } from "../ui/confirm-dialog";
import { Notice } from "../ui/notice";
import { SectionTitle } from "../ui/section-header";
import { Tooltip } from "../ui/tooltip";
import { BackupsSection } from "./backups-section";
import { Field } from "./fields";

export function BaseLikeDetail({
  backups = [],
  busy,
  naming,
  node,
  onAction,
  projectId,
  rebuilding = false,
  variant,
}: {
  backups?: BackupNode[];
  busy: ActionKind | null;
  naming: NamingSettings;
  node: BaseLikeNode;
  onAction: (request: ActionRequest) => void;
  projectId: string;
  /** True while any surface rebuilds the snapshot — local `busy` can't see tray-initiated runs. */
  rebuilding?: boolean;
  variant: "base" | "snapshot";
}) {
  const now = useNow();
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-1.5">
        <SectionTitle>{node.name}</SectionTitle>
        <div className="flex items-center gap-1.5">
          <Badge tone={variant === "base" ? "green" : "amber"}>{variant === "base" ? "authoritative" : "clone source"}</Badge>
          <Tooltip
            content={
              variant === "base"
                ? "Your real local dev database — the accumulated source of truth. Every worktree database is derived from it, and it's what a promote overwrites. Avoid developing against it directly."
                : "An idle, point-in-time snapshot of base. New worktree databases are cloned from this (instant CREATE DATABASE … TEMPLATE), so your running base is never touched while you spin up worktrees."
            }
          >
            <InfoIcon className="size-3.5 text-faint hover:text-muted" />
          </Tooltip>
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-muted text-xs">
        <StatusDot title={node.connections > 0 ? "running" : "idle"} tone="green" />
        <span>{node.connections > 0 ? "running" : "idle"}</span>
        <span>{node.sizeLabel}</span>
        {node.connections > 0 ? <span>{connectionsActiveLabel(node.connections)}</span> : null}
        {node.collationMismatch ? <span className="text-amber">{collationStatus(node.collationMismatch)?.label}</span> : null}
        {variant === "snapshot" && node.meta.snapshotAt ? (
          <span title={new Date(node.meta.snapshotAt).toLocaleString()}>
            snapshot taken {relativeTimeFromIso(node.meta.snapshotAt, now)}
          </span>
        ) : null}
      </div>
      {node.meta.promotedFrom || node.meta.restoredFrom ? (
        <Card variant="inset">
          <Collapsible label="history">
            {node.meta.promotedFrom ? (
              <ProvenanceField at={node.meta.promotedAt} label="promoted from" name={node.meta.promotedFrom} now={now} />
            ) : null}
            {node.meta.restoredFrom ? (
              <ProvenanceField at={node.meta.restoredAt} label="restored from" name={node.meta.restoredFrom} now={now} />
            ) : null}
          </Collapsible>
        </Card>
      ) : null}
      <ConnectionField value={node.connectionString} />
      {node.collationMismatch ? (
        variant === "base" ? (
          <CollationRepairSection busy={busy} mismatch={node.collationMismatch} onAction={onAction} />
        ) : (
          <Notice tone="amber">
            Collation version mismatch — created under collation library {node.collationMismatch.recorded}, the server now provides{" "}
            {node.collationMismatch.actual}. Refresh the snapshot from base (below) to rebuild it.
          </Notice>
        )
      ) : null}
      {variant === "base" ? <BaseBackupActions busy={busy} naming={naming} onAction={onAction} /> : null}
      {variant === "base" ? (
        <>
          {/* Full-bleed divider (cancels the panel's p-4) so backups read as their own section. */}
          <div className="-mx-4 border-line border-t" />
          <BackupsSection backups={backups} busy={busy} onAction={onAction} projectId={projectId} />
        </>
      ) : null}
      {variant === "snapshot" ? <SnapshotDriftActions busy={busy} node={node} onAction={onAction} rebuilding={rebuilding} /> : null}
    </div>
  );
}

/** History row: mono database name plus a relative timestamp (absolute on hover). */
function ProvenanceField({ at, label, name, now }: { at?: string; label: string; name: string; now: number }) {
  return (
    <Field
      label={label}
      value={
        <span title={at ? new Date(at).toLocaleString() : undefined}>
          <span className="font-mono">{name}</span>
          {at ? ` · ${relativeTimeFromIso(at, now)}` : null}
        </span>
      }
    />
  );
}

/**
 * Base-only: the collation-mismatch notice plus the one-click repair (REINDEX +
 * REFRESH COLLATION VERSION). Amber ConfirmDialog, no typeToConfirm — the repair
 * is non-destructive, but it rewrites every index so it should not fire on a
 * stray click.
 */
function CollationRepairSection({
  busy,
  mismatch,
  onAction,
}: {
  busy: ActionKind | null;
  mismatch: CollationMismatch;
  onAction: (request: ActionRequest) => void;
}) {
  const [confirm, setConfirm] = useState(false);
  return (
    <div className="flex flex-col gap-2">
      <Notice tone="amber">
        Collation version mismatch — created under collation library {mismatch.recorded}, the server now provides {mismatch.actual}. Backup,
        promote, and snapshot refresh will fail until repaired.
      </Notice>
      <Button disabled={busy !== null} onClick={() => setConfirm(true)} variant="snapshot">
        {busy === "repairCollation" ? "running…" : "Repair collation"}
      </Button>
      <ConfirmDialog
        confirmDisabled={busy !== null}
        confirmLabel="Repair collation"
        description="Rebuilds every index in the base database (REINDEX), then refreshes its recorded collation version. This can take a while on large databases and briefly locks each table while its indexes rebuild."
        onConfirm={() => {
          onAction({ kind: "repairCollation" });
          setConfirm(false);
        }}
        onOpenChange={setConfirm}
        open={confirm}
        title="Repair collation?"
        tone="snapshot"
      />
    </div>
  );
}

function BaseBackupActions({
  busy,
  naming,
  onAction,
}: {
  busy: ActionKind | null;
  naming: NamingSettings;
  onAction: (request: ActionRequest) => void;
}) {
  return (
    <div className="flex flex-col gap-2">
      <Button disabled={busy !== null} onClick={() => onAction({ kind: "backup" })} variant="default">
        {busy === "backup" ? "running…" : "Create backup"}
      </Button>
      <p className="text-faint text-xs">
        Full snapshot of base to{" "}
        <span className="font-mono">
          {naming.baseDbName}
          {naming.backupInfix}*
        </span>
        . Also happens automatically before promote.
      </p>
    </div>
  );
}

function SnapshotDriftActions({
  busy,
  node,
  onAction,
  rebuilding,
}: {
  busy: ActionKind | null;
  node: BaseLikeNode;
  onAction: (request: ActionRequest) => void;
  rebuilding: boolean;
}) {
  const drift = snapshotDriftStatus(node.drift);
  return (
    <div className="flex flex-col gap-2">
      {drift.known ? (
        <Badge className="self-start" tone={drift.tone}>
          {drift.inSync ? `✓ ${drift.summary}` : `▲ ${drift.summary}`}
        </Badge>
      ) : null}
      <Button disabled={busy !== null || rebuilding} onClick={() => onAction({ kind: "refresh" })} variant="default">
        {busy === "refresh"
          ? "running…"
          : drift.known && !drift.inSync
            ? `Refresh snapshot (${drift.short})`
            : "Refresh snapshot from base"}
      </Button>
      <p className="text-faint text-xs">Re-snapshots base into the snapshot DB so new worktrees clone the latest data.</p>
    </div>
  );
}
