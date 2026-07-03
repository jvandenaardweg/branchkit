import type { ActionKind, ActionRequest, CollationMismatch, WorktreeNode } from "@shared/domain";
import type { ReactNode } from "react";
import { useState } from "react";
import { useNow } from "../../hooks/use-now";
import { relativeTimeFromEpochSeconds } from "../../lib/relative-time";
import { ConnectionField } from "../connection-field";
import { MigrationPill } from "../status-pill";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Card } from "../ui/card";
import { ConfirmDialog } from "../ui/confirm-dialog";
import { Notice } from "../ui/notice";
import { SectionTitle } from "../ui/section-header";
import { Field, MigrationList, PathField } from "./fields";

export function WorktreeDetail({
  baseCollationMismatch,
  busy,
  onAction,
  onSetProtected,
  reachable,
  snapshotReady,
  worktree,
}: {
  /** Base's collation mismatch (if any) — promote is blocked until it is repaired. */
  baseCollationMismatch: CollationMismatch | null;
  busy: ActionKind | null;
  onAction: (request: ActionRequest) => void;
  onSetProtected: (dbName: string, value: boolean) => void;
  reachable: boolean;
  /**
   * False only while a rebuild is actively running — cloning then races the restore.
   * A merely-absent snapshot must NOT gate create: core self-heals it
   * (syncSnapshotBeforeClone builds a missing snapshot before cloning).
   */
  snapshotReady: boolean;
  worktree: WorktreeNode;
}) {
  const now = useNow();
  const [confirmDrop, setConfirmDrop] = useState(false);
  const [confirmReclone, setConfirmReclone] = useState(false);
  const disabled = busy !== null;
  const { migrations } = worktree;
  const pinned = Boolean(worktree.meta.protectedAt);

  return (
    <div className="flex flex-col gap-4">
      <div>
        <div className="flex items-center gap-2">
          <SectionTitle>{worktree.branch ?? "(detached)"}</SectionTitle>
          {worktree.isCurrent ? <Badge tone="green">current</Badge> : null}
          {worktree.dbExists && pinned ? <Badge tone="green">protected</Badge> : null}
        </div>
        <span className="font-mono text-faint text-xs">
          {/* Unreachable ⇒ dbExists is unknown (the poll saw no databases), so show the naming-derived name without an existence claim. */}
          {reachable ? (worktree.dbExists ? worktree.dbName : "no database") : worktree.dbName}
        </span>
      </div>

      <Card variant="inset">
        <Field label="status" value={reachable ? (worktree.connections > 0 ? "running" : "idle") : "unknown"} />
        {reachable ? <Field label="migrations" value={<MigrationPill migrations={migrations} />} /> : null}
        {worktree.lastCommitAt === null ? null : (
          <Field
            label="last commit"
            value={<span title={worktree.lastCommitSubject ?? undefined}>{relativeTimeFromEpochSeconds(worktree.lastCommitAt, now)}</span>}
          />
        )}
        {worktree.ahead !== null && worktree.behind !== null ? (
          <Field label="vs main" value={`+${worktree.ahead} / −${worktree.behind}`} />
        ) : null}
        <Field label="uncommitted" value={worktree.dirtyCount > 0 ? `${worktree.dirtyCount} file(s)` : "none"} />
        {worktree.dbExists ? <Field label="size" value={worktree.sizeLabel} /> : null}
        {worktree.meta.clonedFrom ? <Field label="cloned from" mono value={worktree.meta.clonedFrom} /> : null}
        {worktree.meta.clonedAt ? <Field label="cloned" value={new Date(worktree.meta.clonedAt).toLocaleString()} /> : null}
        {worktree.meta.lastPromotedAt ? (
          <Field label="last promoted" value={new Date(worktree.meta.lastPromotedAt).toLocaleString()} />
        ) : null}
        <PathField label="path" value={worktree.path} />
      </Card>

      {worktree.connectionString ? <ConnectionField value={worktree.connectionString} /> : null}

      {worktree.dbExists || !reachable ? null : (
        <Card variant="inset">
          <p className="text-muted text-xs">
            No database yet. Create it from snapshot to start working in this worktree — the clone already includes the current schema.
          </p>
        </Card>
      )}

      {worktree.slugCollisionBranches.length > 0 ? (
        <Notice tone="amber">
          Slug collision — branches {worktree.slugCollisionBranches.map((b) => `"${b}"`).join(", ")} map to the same database (
          {worktree.dbName}). Creating or re-cloning here overwrites their data.
        </Notice>
      ) : null}

      {worktree.dbExists && migrations.pending.length > 0 ? (
        <MigrationList
          items={migrations.pending}
          title={`${migrations.pending.length} pending migration(s) — on disk, not applied. Apply migrations in this worktree.`}
          tone="amber"
        />
      ) : null}

      {reachable ? (
        <>
          <PromoteSection
            baseCollationMismatch={baseCollationMismatch}
            busy={busy}
            onConfirm={() => onAction({ kind: "promote", worktreePath: worktree.path })}
            worktree={worktree}
          />

          <div className="flex flex-col gap-2">
            <Button
              disabled={disabled || pinned || !snapshotReady}
              onClick={() => (worktree.dbExists ? setConfirmReclone(true) : onAction({ kind: "create", worktreePath: worktree.path }))}
              // With a DB, Promote is the primary action — keep re-clone quieter so only
              // one filled button competes. Without a DB, create *is* the primary action.
              variant={worktree.dbExists ? "outline" : "snapshot"}
            >
              {busy === "create" ? "running…" : worktree.dbExists ? "Re-clone from snapshot" : "Create from snapshot"}
            </Button>
            {snapshotReady ? null : (
              <Card variant="inset">
                <p className="text-muted text-xs">
                  Waiting for snapshot… clones are created from the snapshot DB, which is being rebuilt right now.
                </p>
              </Card>
            )}
            <ConfirmDialog
              // snapshotReady too: a tray-initiated rebuild can start while this
              // dialog is open (local busy can't see it) — don't let the confirm
              // race a mid-restore snapshot.
              confirmDisabled={disabled || !snapshotReady}
              confirmLabel="Confirm re-clone"
              description={`Re-cloning drops ${worktree.dbName} and replaces it from snapshot. All branch-local data is lost.`}
              onConfirm={() => {
                onAction({ kind: "create", worktreePath: worktree.path });
                setConfirmReclone(false);
              }}
              onOpenChange={setConfirmReclone}
              open={confirmReclone}
              title="Re-clone from snapshot?"
              tone="snapshot"
            />

            {worktree.dbExists ? (
              <>
                <Button disabled={disabled} onClick={() => onSetProtected(worktree.dbName, !pinned)} variant="outline">
                  {pinned ? "Unprotect database" : "Protect database"}
                </Button>
                {pinned ? <p className="text-faint text-xs">Protected — unprotect to re-clone or drop.</p> : null}
              </>
            ) : null}

            {worktree.dbExists ? (
              <>
                <Button disabled={disabled || pinned} onClick={() => setConfirmDrop(true)} variant="destructive">
                  Drop database
                </Button>
                <ConfirmDialog
                  confirmDisabled={disabled}
                  confirmLabel="Confirm drop"
                  description={
                    <>
                      <span className="font-mono">{worktree.dbName}</span> is dropped. All branch-local data is lost.
                    </>
                  }
                  onConfirm={() => {
                    onAction({ kind: "drop", worktreePath: worktree.path });
                    setConfirmDrop(false);
                  }}
                  onOpenChange={setConfirmDrop}
                  open={confirmDrop}
                  title="Drop database?"
                  tone="destructive"
                />
              </>
            ) : null}
          </div>
        </>
      ) : (
        <Card variant="inset">
          <p className="text-muted text-xs">
            Database state unknown — Postgres is unreachable. Actions are disabled until the connection is back.
          </p>
        </Card>
      )}
    </div>
  );
}

function PromoteDisabledNotice({ ahead, behind, pending }: { ahead: string[]; behind: string[]; pending: string[] }) {
  if (ahead.length > 0) {
    return (
      <PromoteDisabled
        explanation={
          <>
            {ahead.length} migration{ahead.length === 1 ? "" : "s"} applied in this database but missing from the main checkout. Merge
            {ahead.length === 1 ? " it" : " them"} into main first, then promote.
          </>
        }
        items={ahead}
      />
    );
  }

  if (behind.length > 0) {
    return (
      <PromoteDisabled
        explanation={
          <>
            {behind.length} migration{behind.length === 1 ? "" : "s"} on the main checkout {behind.length === 1 ? "is" : "are"} missing from
            this worktree entirely — promoting would regress the schema. Merge or rebase from main first, then promote.
          </>
        }
        items={behind}
      />
    );
  }

  return (
    <PromoteDisabled
      explanation={
        pending.length > 0
          ? `${pending.length} pending migration(s) on disk but not applied — apply migrations in this worktree first.`
          : "migration status unknown — cannot promote safely."
      }
    />
  );
}

function PromoteDisabled({ explanation, items }: { explanation: ReactNode; items?: string[] }) {
  return (
    <Notice className="flex flex-col gap-1.5" tone="red">
      <p className="font-medium">Promote disabled</p>
      <p>{explanation}</p>
      {items?.length ? (
        <ul className="flex flex-col gap-0.5 font-mono opacity-90">
          {items.map((name) => (
            <li className="truncate" key={name} title={name}>
              {name}
            </li>
          ))}
        </ul>
      ) : null}
    </Notice>
  );
}

// Deliberately shown twice when there's no migration guard: as a persistent panel
// warning and echoed at the point of no return inside the confirm dialog.
const UNVERIFIED_PROMOTE_NOTE = "No migration adapter — schema safety can't be verified, but promote is allowed.";

function PromoteControl({
  branch,
  busy,
  onConfirm,
  unverified,
}: {
  branch: string;
  busy: ActionKind | null;
  onConfirm: () => void;
  unverified?: boolean;
}) {
  const [open, setOpen] = useState(false);
  return (
    <div className="flex flex-col gap-2">
      {unverified ? <Notice tone="amber">{UNVERIFIED_PROMOTE_NOTE}</Notice> : null}
      <Button disabled={busy !== null} onClick={() => setOpen(true)} variant="snapshot">
        {busy === "promote" ? "promoting…" : "Promote to base"}
      </Button>
      <ConfirmDialog
        confirmDisabled={busy !== null}
        confirmLabel="Promote to base"
        description={
          <>
            The data and schema from {branch ? <span className="font-mono">{branch}</span> : "this branch"} become the new base, and the
            snapshot is rebuilt from it, so main and new branches start from them. The current base is saved as a backup first.
          </>
        }
        onConfirm={() => {
          onConfirm();
          setOpen(false);
        }}
        onOpenChange={setOpen}
        open={open}
        title="Promote to base?"
        tone="snapshot"
      >
        {unverified ? <Notice tone="amber">{UNVERIFIED_PROMOTE_NOTE}</Notice> : null}
      </ConfirmDialog>
    </div>
  );
}

/**
 * The promote area for a worktree: nothing without a DB, an "unverified" control
 * when there's no migration guard, a blocked notice when migrations are out of
 * sync or base needs a collation repair, or the confirm control when it's safe
 * to promote.
 */
function PromoteSection({
  baseCollationMismatch,
  busy,
  onConfirm,
  worktree,
}: {
  baseCollationMismatch: CollationMismatch | null;
  busy: ActionKind | null;
  onConfirm: () => void;
  worktree: WorktreeNode;
}) {
  if (!worktree.dbExists) {
    return null;
  }
  const { migrations } = worktree;
  if (migrations.guarded && !migrations.promotable) {
    return <PromoteDisabledNotice ahead={migrations.ahead} behind={migrations.behind} pending={migrations.pending} />;
  }
  // Promote's first step (the preservation backup) would hard-fail on the mismatch,
  // so replace the button with the pointer to the fix. Amber, not red — repairable.
  if (baseCollationMismatch) {
    return <Notice tone="amber">Base has a collation version mismatch — repair it from the base panel first, then promote.</Notice>;
  }
  return <PromoteControl branch={worktree.branch ?? ""} busy={busy} onConfirm={onConfirm} unverified={!migrations.guarded} />;
}
