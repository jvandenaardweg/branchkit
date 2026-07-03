import type { ActionKind, ActionRequest, BackupNode, BaseLikeNode, CollationMismatch, NamingSettings } from "@shared/domain";
import { useState } from "react";
import { ConnectionField } from "../connection-field";
import { collationStatus, snapshotDriftStatus } from "../status-pill";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Card } from "../ui/card";
import { ConfirmDialog } from "../ui/confirm-dialog";
import { Notice } from "../ui/notice";
import { SectionTitle } from "../ui/section-header";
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
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-1.5">
        <SectionTitle>{node.name}</SectionTitle>
        <Badge className="self-start" tone={variant === "base" ? "green" : "amber"}>
          {variant === "base" ? "authoritative" : "clone source"}
        </Badge>
        <p className="text-muted text-xs leading-relaxed">
          {variant === "base"
            ? "Your real local dev database — the accumulated source of truth. Every worktree database is derived from it, and it's what a promote overwrites. Avoid developing against it directly."
            : "An idle, point-in-time snapshot of base. New worktree databases are cloned from this (instant CREATE DATABASE … TEMPLATE), so your running base is never touched while you spin up worktrees."}
        </p>
      </div>
      <Card variant="inset">
        <Field label="size" value={node.sizeLabel} />
        <Field label="connections" value={node.connections} />
        {node.collationMismatch ? (
          <Field label="collation" value={<span className="text-amber">{collationStatus(node.collationMismatch)?.label}</span>} />
        ) : null}
        {node.meta.snapshotAt ? <Field label="snapshot" value={new Date(node.meta.snapshotAt).toLocaleString()} /> : null}
        {node.meta.promotedFrom ? <Field label="promoted from" mono value={node.meta.promotedFrom} /> : null}
        {node.meta.restoredFrom ? <Field label="restored from" mono value={node.meta.restoredFrom} /> : null}
      </Card>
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
