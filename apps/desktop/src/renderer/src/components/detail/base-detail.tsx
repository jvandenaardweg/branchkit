import { Badge } from "@branchkit/ui/components/badge";
import { Button } from "@branchkit/ui/components/button";
import { Collapsible } from "@branchkit/ui/components/collapsible";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@branchkit/ui/components/dropdown-menu";
import { Notice } from "@branchkit/ui/components/notice";
import type {
  ActionKind,
  ActionRequest,
  BackupNode,
  BaseLikeNode,
  BaseMigrationStatus,
  CollationMismatch,
  MainCheckoutStatus,
  OriginFetchAttempt,
} from "@shared/domain";
import { useState } from "react";

import { useNow } from "../../hooks/use-now";
import { copyText } from "../../lib/copy-text";
import { relativeTimeFromIso } from "../../lib/relative-time";
import { ConnectionField } from "../connection-field";
import { EllipsisIcon, WarningIcon } from "../icons";
import {
  collationStatus,
  fetchAgeLabel,
  InlineStatus,
  mainCheckoutDriftStatus,
  NodeMetaLine,
  RoleBadge,
  snapshotDriftStatus,
} from "../status-pill";
import { ConfirmDialog } from "../ui/confirm-dialog";
import { useToast } from "../ui/toast";
import { BackupsSection } from "./backups-section";
import { DetailRow } from "./fields";

const NO_BACKUPS: BackupNode[] = [];

/** The pane header's ⋯ menu for a base-like DB: copy the connection string or database name. */
export function BaseLikeHeaderActions({ node }: { node: BaseLikeNode }) {
  const toast = useToast();
  const copy = async (label: string, value: string) => {
    if (await copyText(value)) {
      toast({ title: `Copied ${label}` });
    }
  };
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button aria-label="More actions" size="sm" square variant="ghost">
            <EllipsisIcon />
          </Button>
        }
      />
      <DropdownMenuContent align="end" className="w-auto min-w-40">
        <DropdownMenuItem onClick={() => copy("connection string", node.connectionString)}>Copy connection string</DropdownMenuItem>
        <DropdownMenuItem onClick={() => copy("database name", node.name)}>Copy database name</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export function BaseLikeDetail({
  backups = NO_BACKUPS,
  baseMigrationStatus,
  busy,
  mainCheckoutStatus,
  node,
  onAction,
  originFetch,
  projectId,
  rebuilding = false,
  variant,
}: {
  backups?: BackupNode[];
  baseMigrationStatus?: BaseMigrationStatus | null;
  busy: ActionKind | null;
  mainCheckoutStatus?: MainCheckoutStatus | null;
  node: BaseLikeNode;
  originFetch?: OriginFetchAttempt | null;
  onAction: (request: ActionRequest) => void;
  projectId: string;
  /** True while any surface rebuilds the snapshot — local `busy` can't see tray-initiated runs. */
  rebuilding?: boolean;
  variant: "base" | "snapshot";
}) {
  const now = useNow();
  // Provenance disclosure (promote/restore lineage), styled like the other detail-pane
  // collapsibles — bare, not Card-wrapped. On base it's grouped with Backups at the bottom;
  // on snapshot it stays near the top.
  const history =
    node.meta.promotedFrom || node.meta.restoredFrom ? (
      <Collapsible label="History">
        {node.meta.promotedFrom ? (
          <ProvenanceField at={node.meta.promotedAt} label="promoted from" name={node.meta.promotedFrom} now={now} />
        ) : null}
        {node.meta.restoredFrom ? (
          <ProvenanceField at={node.meta.restoredAt} label="restored from" name={node.meta.restoredFrom} now={now} />
        ) : null}
      </Collapsible>
    ) : null;
  return (
    <div className="flex flex-col gap-4">
      <RoleBadge
        info={
          variant === "base"
            ? "Your real local dev database — the accumulated source of truth. Every worktree database is derived from it, and it's what a promote overwrites. Avoid developing against it directly."
            : "An idle, point-in-time snapshot of base. New worktree databases are cloned from this (instant CREATE DATABASE … TEMPLATE), so your running base is never touched while you spin up worktrees."
        }
        label={variant === "base" ? "base" : "snapshot"}
        tone={variant === "base" ? "green" : "amber"}
      />
      {variant === "snapshot" ? <SnapshotDriftStatus node={node} /> : null}
      <NodeMetaLine connections={node.connections} sizeLabel={node.sizeLabel}>
        {node.collationMismatch ? <span className="text-amber">{collationStatus(node.collationMismatch)?.label}</span> : null}
        {variant === "snapshot" && node.meta.snapshotAt ? (
          <span title={new Date(node.meta.snapshotAt).toLocaleString()}>
            snapshot taken {relativeTimeFromIso(node.meta.snapshotAt, now)}
          </span>
        ) : null}
      </NodeMetaLine>
      {variant === "snapshot" ? history : null}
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
      {variant === "base" ? (
        <OriginFreshnessSection busy={busy} onAction={onAction} originFetch={originFetch ?? null} status={mainCheckoutStatus ?? null} />
      ) : null}
      {variant === "base" && baseMigrationStatus ? (
        <BaseMigrationSection busy={busy} onAction={onAction} status={baseMigrationStatus} />
      ) : null}
      {variant === "base" ? <BaseBackupActions busy={busy} onAction={onAction} /> : null}
      {variant === "base" ? (
        <>
          {/* Full-bleed divider (cancels the panel's p-4) so history + backups read as their own section. */}
          <div className="-mx-4 border-border border-t" />
          {history}
          <BackupsSection backups={backups} busy={busy} onAction={onAction} projectId={projectId} />
        </>
      ) : null}
      {variant === "snapshot" ? <SnapshotDriftActions busy={busy} node={node} onAction={onAction} rebuilding={rebuilding} /> : null}
    </div>
  );
}

/**
 * Base-only, whenever origin state is tracked: the loud amber notice when origin's
 * default branch (as last fetched) has migrations the local main checkout lacks
 * (same copy the banner and tray use, via core's mainCheckoutDriftStatus), plus a
 * quiet always-present freshness row — last-good fetch age, a "Fetch now" button,
 * and a faint hint (git's error on hover) when the last app-run attempt failed.
 */
function OriginFreshnessSection({
  busy,
  onAction,
  originFetch,
  status,
}: {
  busy: ActionKind | null;
  onAction: (request: ActionRequest) => void;
  originFetch: OriginFetchAttempt | null;
  status: MainCheckoutStatus | null;
}) {
  if (!status) {
    return null;
  }
  const drift = mainCheckoutDriftStatus(status.drift);
  const fetchAge = fetchAgeLabel(status.lastFetchedAt, Date.now());
  return (
    <div className="flex flex-col gap-2">
      {drift.pullNeeded ? (
        <Notice tone="amber">
          {drift.label} — promotes are refused until the main checkout pulls from {status.defaultBranch}.
        </Notice>
      ) : null}
      <div className="flex items-center gap-2">
        <span className="flex-1 text-muted-foreground text-xs">{fetchAge ?? "origin never fetched"}</span>
        <Button
          disabled={busy !== null}
          loading={busy === "fetchOrigin"}
          onClick={() => onAction({ kind: "fetchOrigin" })}
          size="sm"
          variant="outline"
        >
          Fetch now
        </Button>
      </div>
      {originFetch?.ok === false ? (
        <p className="text-faint text-xs" title={originFetch.error ?? undefined}>
          last fetch attempt failed
        </p>
      ) : null}
    </div>
  );
}

/** History row: mono database name plus a relative timestamp (absolute on hover). */
function ProvenanceField({ at, label, name, now }: { at?: string; label: string; name: string; now: number }) {
  return (
    <DetailRow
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
      <Button disabled={busy !== null} loading={busy === "repairCollation"} onClick={() => setConfirm(true)} variant="snapshot">
        {busy === "repairCollation" ? "Repairing…" : "Repair collation"}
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

function BaseBackupActions({ busy, onAction }: { busy: ActionKind | null; onAction: (request: ActionRequest) => void }) {
  return (
    <div className="flex flex-col gap-2">
      <Button disabled={busy !== null} loading={busy === "backup"} onClick={() => onAction({ kind: "backup" })}>
        {busy === "backup" ? "Backing up…" : "Create backup"}
      </Button>
      <p className="text-faint text-xs">A full copy of base, also taken automatically before every promote.</p>
    </div>
  );
}

/**
 * The snapshot's freshness verdict, rendered below the role badge like the branch node's
 * verdict: in sync recedes into a calm InlineStatus line, drift stays a loud amber Badge.
 */
function SnapshotDriftStatus({ node }: { node: BaseLikeNode }) {
  const drift = snapshotDriftStatus(node.drift);
  if (!drift.known) {
    return null;
  }
  return drift.inSync ? (
    <InlineStatus tone="green">{drift.summary}</InlineStatus>
  ) : (
    <Badge className="self-start" tone={drift.tone}>
      <WarningIcon aria-hidden className="size-3" />
      {drift.summary}
    </Badge>
  );
}

function BaseMigrationSection({
  busy,
  onAction,
  status,
}: {
  busy: ActionKind | null;
  onAction: (request: ActionRequest) => void;
  status: BaseMigrationStatus;
}) {
  const [confirm, setConfirm] = useState(false);
  const count = status.pending.length;
  if (count === 0) {
    return <InlineStatus tone="green">migrations up to date</InlineStatus>;
  }
  const label = `${count} migration${count === 1 ? "" : "s"} committed on the default branch but not applied`;
  if (!status.canMigrate) {
    return <Notice tone="amber">{label}. Configure a migration strategy in project settings to run them from here.</Notice>;
  }
  if (!status.defaultBranchWorktreePath) {
    return (
      <div className="flex flex-col gap-2">
        <Notice tone="amber">{label}.</Notice>
        <Button disabled>Run migrations</Button>
        <p className="text-faint text-xs">Check out the default branch in a worktree to run migrations.</p>
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-2">
      <Notice tone="amber">{label}.</Notice>
      <Button disabled={busy !== null} loading={busy === "migrateBase"} onClick={() => setConfirm(true)} variant="snapshot">
        {busy === "migrateBase" ? "Running migrations…" : "Run migrations"}
      </Button>
      <ConfirmDialog
        confirmDisabled={busy !== null}
        confirmLabel="Run migrations"
        description="Runs the configured migration command against the base database in the default-branch worktree, then refreshes the snapshot so new clones pick up the changes."
        onConfirm={() => {
          if (status.defaultBranchWorktreePath) {
            onAction({ kind: "migrateBase", worktreePath: status.defaultBranchWorktreePath });
          }
          setConfirm(false);
        }}
        onOpenChange={setConfirm}
        open={confirm}
        title={`Apply ${count} pending migration${count === 1 ? "" : "s"}?`}
        tone="snapshot"
      />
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
      <Button disabled={busy !== null || rebuilding} loading={busy === "refresh"} onClick={() => onAction({ kind: "refresh" })}>
        {busy === "refresh"
          ? "Refreshing…"
          : drift.known && !drift.inSync
            ? `Refresh snapshot (${drift.short})`
            : "Refresh snapshot from base"}
      </Button>
      <p className="text-faint text-xs">Re-snapshots base into the snapshot DB so new worktrees clone the latest data.</p>
    </div>
  );
}
