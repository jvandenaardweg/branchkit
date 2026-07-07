import { Badge } from "@pg-worktrees/ui/components/badge";
import { Button } from "@pg-worktrees/ui/components/button";
import { Collapsible } from "@pg-worktrees/ui/components/collapsible";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@pg-worktrees/ui/components/dropdown-menu";
import { Notice } from "@pg-worktrees/ui/components/notice";
import type { ActionKind, ActionRequest, CollationMismatch, MigrationDiffCounts, MigrationStatus, WorktreeNode } from "@shared/domain";
import { useState } from "react";
import { useNow } from "../../hooks/use-now";
import { copyText } from "../../lib/copy-text";
import { relativeTimeFromIso } from "../../lib/relative-time";
import { ConnectionField } from "../connection-field";
import { EllipsisIcon } from "../icons";
import {
  connectionsActiveLabel,
  InlineStatus,
  migrationPillLabel,
  migrationSqlSummary,
  migrationSummaryLine,
  NodeMetaLine,
  RoleBadge,
  unmergedMigrationsWarning,
  type WorktreeVerdict,
  worktreeVerdict,
} from "../status-pill";
import { ConfirmDialog } from "../ui/confirm-dialog";
import { useToast } from "../ui/toast";
import { CopyField, Field, PathField } from "./fields";

/** The pane header's title for a worktree: the database name (truncated) plus identity badges. */
export function WorktreeHeaderTitle({ worktree }: { worktree: WorktreeNode }) {
  const pinned = Boolean(worktree.meta.protectedAt);
  return (
    <>
      <span className="min-w-0 truncate font-mono text-foreground text-sm" title={worktree.dbName}>
        {worktree.dbName}
      </span>
      {worktree.isCurrent ? (
        <Badge className="shrink-0" tone="green">
          current
        </Badge>
      ) : null}
      {worktree.dbExists && pinned ? (
        <Badge className="shrink-0" tone="green">
          protected
        </Badge>
      ) : null}
    </>
  );
}

/**
 * The pane header's ⋯ menu for a worktree (protect + drop), with the drop confirm it
 * triggers. Renders nothing without a reachable database — protect/drop have no target.
 */
export function WorktreeHeaderActions({
  busy,
  onAction,
  onSetProtected,
  reachable,
  worktree,
}: {
  busy: ActionKind | null;
  onAction: (request: ActionRequest) => void;
  onSetProtected: (dbName: string, value: boolean) => void;
  reachable: boolean;
  worktree: WorktreeNode;
}) {
  const toast = useToast();
  const [confirmDrop, setConfirmDrop] = useState(false);
  const disabled = busy !== null;
  const pinned = Boolean(worktree.meta.protectedAt);
  // Destructured to consts so the nullable fields narrow inside the copy click handlers.
  const { branch, connectionString, dbExists, dbName, path } = worktree;
  const copy = async (label: string, value: string) => {
    if (await copyText(value)) {
      toast({ title: `Copied ${label}` });
    }
  };
  if (!(reachable && dbExists)) {
    return null;
  }
  // Surface unmerged schema work at the point of no return: migrations applied here but
  // not yet on main are discarded by the drop, on top of the branch-local data.
  const unmerged = unmergedMigrationsWarning(worktree.migrations);
  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger
          render={
            <Button aria-label="More actions" size="sm" square variant="ghost">
              <EllipsisIcon />
            </Button>
          }
        />
        <DropdownMenuContent align="end" className="w-auto min-w-40">
          {connectionString ? (
            <DropdownMenuItem onClick={() => copy("connection string", connectionString)}>Copy connection string</DropdownMenuItem>
          ) : null}
          <DropdownMenuItem onClick={() => copy("worktree path", path)}>Copy worktree path</DropdownMenuItem>
          <DropdownMenuItem onClick={() => copy("database name", dbName)}>Copy database name</DropdownMenuItem>
          {branch ? <DropdownMenuItem onClick={() => copy("branch name", branch)}>Copy branch name</DropdownMenuItem> : null}
          <DropdownMenuSeparator />
          <DropdownMenuItem disabled={disabled} onClick={() => onSetProtected(dbName, !pinned)}>
            {pinned ? "Unprotect database" : "Protect database"}
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem disabled={disabled || pinned} onClick={() => setConfirmDrop(true)} variant="destructive">
            Drop database…
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <ConfirmDialog
        confirmDisabled={disabled}
        confirmLabel="Confirm drop"
        description={
          <>
            <span className="font-mono">{dbName}</span> is dropped. All branch-local data is lost.
          </>
        }
        onConfirm={() => {
          onAction({ kind: "drop", worktreePath: path });
          setConfirmDrop(false);
        }}
        onOpenChange={setConfirmDrop}
        open={confirmDrop}
        title="Drop database?"
        tone="destructive"
      >
        {unmerged ? <Notice tone="amber">{unmerged.text}</Notice> : null}
      </ConfirmDialog>
    </>
  );
}

export function WorktreeDetail({
  baseCollationMismatch,
  busy,
  onAction,
  onViewSchemaChanges,
  reachable,
  snapshotReady,
  worktree,
}: {
  /** Base's collation mismatch (if any) — promote is blocked until it is repaired. */
  baseCollationMismatch: CollationMismatch | null;
  busy: ActionKind | null;
  onAction: (request: ActionRequest) => void;
  /** Open the schema-diff screen for this worktree (by path). */
  onViewSchemaChanges: (worktreePath: string) => void;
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
  const [confirmReclone, setConfirmReclone] = useState(false);
  const disabled = busy !== null;
  const { meta, migrations } = worktree;
  const pinned = Boolean(meta.protectedAt);
  const verdict = worktreeVerdict({
    baseCollationMismatch,
    dbExists: worktree.dbExists,
    migrations,
    reachable,
    slugCollisionBranches: worktree.slugCollisionBranches,
  });
  // When migrations are the blocking verdict (ahead/behind/pending — higher precedence than
  // slug collision / collation), fold that message together with the "View schema changes"
  // entry point into one bordered section instead of the generic top verdict slot.
  const migrationIssue =
    reachable &&
    worktree.dbExists &&
    migrations.guarded &&
    (migrations.ahead.length > 0 || migrations.behind.length > 0 || migrations.pending.length > 0);
  // Point-of-no-return warning: re-cloning also wipes any branch that shares this name.
  const recloneDescription =
    `Re-cloning drops ${worktree.dbName} and replaces it from snapshot. All branch-local data is lost.` +
    (worktree.slugCollisionBranches.length > 0
      ? ` Branches ${worktree.slugCollisionBranches.map((b) => `"${b}"`).join(", ")} map to the same database — their data is lost too.`
      : "");
  // Re-clone drops the DB just like a bare drop, so the same unmerged-migration heads-up applies.
  const unmerged = unmergedMigrationsWarning(migrations);

  return (
    <div className="flex flex-col gap-4">
      <RoleBadge
        info="This git branch's own database, cloned from the snapshot so it starts with the current schema and data. It's isolated from base and other branches — promoting it makes its schema and data the new base."
        label="branch"
        tone="purple"
      />
      {migrationIssue ? (
        <MigrationSection
          counts={worktree.migrationDiffCounts}
          explanation={verdict.explanation}
          migrations={migrations}
          onView={() => onViewSchemaChanges(worktree.path)}
        />
      ) : (
        <VerdictBlock verdict={verdict} />
      )}

      {reachable && worktree.dbExists ? (
        <NodeMetaLine connections={worktree.connections} sizeLabel={worktree.sizeLabel}>
          {meta.clonedAt ? (
            <span title={new Date(meta.clonedAt).toLocaleString()}>cloned {relativeTimeFromIso(meta.clonedAt, now)}</span>
          ) : null}
        </NodeMetaLine>
      ) : null}

      {worktree.connectionString ? <ConnectionField value={worktree.connectionString} /> : null}

      {reachable ? (
        <div className="flex flex-col gap-2">
          {worktree.dbExists ? (
            <PromoteControl
              branch={worktree.branch ?? ""}
              busy={busy}
              onConfirm={() => onAction({ kind: "promote", worktreePath: worktree.path })}
              promoteAllowed={verdict.promoteAllowed}
              unverified={!migrations.guarded}
            />
          ) : null}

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
            <p className="text-faint text-xs">
              Waiting for snapshot… clones are created from the snapshot DB, which is being rebuilt right now.
            </p>
          )}
          <ConfirmDialog
            // snapshotReady too: a tray-initiated rebuild can start while this
            // dialog is open (local busy can't see it) — don't let the confirm
            // race a mid-restore snapshot.
            confirmDisabled={disabled || !snapshotReady}
            confirmLabel="Confirm re-clone"
            description={recloneDescription}
            onConfirm={() => {
              onAction({ kind: "create", worktreePath: worktree.path });
              setConfirmReclone(false);
            }}
            onOpenChange={setConfirmReclone}
            open={confirmReclone}
            title="Re-clone from snapshot?"
            tone="snapshot"
          >
            {unmerged ? <Notice tone="amber">{unmerged.text}</Notice> : null}
          </ConfirmDialog>

          {worktree.dbExists && pinned ? <p className="text-faint text-xs">Protected — unprotect to re-clone or drop.</p> : null}
        </div>
      ) : null}

      {/* Full-bleed divider (cancels the panel's p-4) so metadata reads as its own section. */}
      <div className="-mx-4 border-border border-t" />

      <Collapsible label="Details">
        <CopyField label="database" value={worktree.dbName} />
        <PathField label="path" value={worktree.path} />
        {worktree.dbExists ? (
          <>
            <Field label="migrations" value={migrationPillLabel(migrations).text} />
            <Field label="connections" value={worktree.connections > 0 ? connectionsActiveLabel(worktree.connections) : "0 active"} />
          </>
        ) : null}
      </Collapsible>

      {meta.clonedFrom || meta.clonedAt || meta.lastPromotedAt ? (
        <Collapsible label="History">
          {meta.clonedFrom ? (
            <Field
              label="cloned from"
              value={
                <span title={meta.clonedAt ? new Date(meta.clonedAt).toLocaleString() : undefined}>
                  <span className="font-mono">{meta.clonedFrom}</span>
                  {meta.clonedAt ? ` · ${relativeTimeFromIso(meta.clonedAt, now)}` : null}
                </span>
              }
            />
          ) : meta.clonedAt ? (
            <Field
              label="cloned"
              value={<span title={new Date(meta.clonedAt).toLocaleString()}>{relativeTimeFromIso(meta.clonedAt, now)}</span>}
            />
          ) : null}
          {meta.lastPromotedAt ? (
            <Field
              label="last promoted"
              value={<span title={new Date(meta.lastPromotedAt).toLocaleString()}>{relativeTimeFromIso(meta.lastPromotedAt, now)}</span>}
            />
          ) : null}
        </Collapsible>
      ) : null}
    </div>
  );
}

/**
 * The blocking-migration verdict folded together with the schema-diff entry point: the
 * arrow summary (e.g. "▲ 7 not on main · ▼ 2 missing"), the verdict explanation, a
 * destructive/warn counts badge, and the "View schema changes" button — all in one
 * full-bleed bordered section so the message and its action read as a unit. Inspection
 * only: it reads nothing into promote safety (that stays with the verdict/promote gate).
 */
function MigrationSection({
  counts,
  explanation,
  migrations,
  onView,
}: {
  counts: MigrationDiffCounts | null;
  explanation: string | null;
  migrations: MigrationStatus;
  onView: () => void;
}) {
  const line = migrationSummaryLine(migrations);
  const summary = migrationSqlSummary(counts);
  const showBadge = counts !== null && (counts.destructive > 0 || counts.warn > 0);
  // ahead/behind block a promote (red); pending-only is a softer amber.
  const tone: "amber" | "red" = migrations.ahead.length > 0 || migrations.behind.length > 0 ? "red" : "amber";
  return (
    // -mx-4 cancels the pane's p-4 so the divider rules span the full pane width.
    <div className="-mx-4 flex flex-col gap-3 border-border border-t border-b px-4 py-4">
      <Notice className="flex flex-col gap-1.5" tone={tone}>
        <p className="font-medium">{line.text}</p>
        {explanation ? <p>{explanation}</p> : null}
      </Notice>
      <div className="flex flex-wrap items-center gap-2">
        {showBadge ? <Badge tone={summary.tone}>{summary.short}</Badge> : null}
        <Button className="self-start" onClick={onView} size="sm" variant="outline">
          View schema changes
        </Button>
      </div>
    </div>
  );
}

/**
 * The pane's single verdict slot. Red/amber verdicts render as a Notice (design-system
 * rule 4: no hand-built callouts); green/muted verdicts recede into a calm InlineStatus
 * line (tone-tinted glyph + muted text) with the explanation demoted beneath it. The blocking migration names are no
 * longer listed here — the schema-changes summary + diff screen cover them.
 */
function VerdictBlock({ verdict }: { verdict: WorktreeVerdict }) {
  if (verdict.tone === "red" || verdict.tone === "amber") {
    return (
      <Notice className="flex flex-col gap-1.5" tone={verdict.tone}>
        <p className="font-medium">{verdict.headline}</p>
        {verdict.explanation ? <p>{verdict.explanation}</p> : null}
      </Notice>
    );
  }
  return (
    <div>
      <InlineStatus tone={verdict.tone}>{verdict.headline}</InlineStatus>
      {verdict.explanation ? <p className="pl-4 text-muted-foreground text-xs">{verdict.explanation}</p> : null}
    </div>
  );
}

// Echoed at the point of no return inside the promote confirm dialog when the project
// has no migration adapter — the persistent pre-button notice is gone (verdict row 9
// carries the standing warning), but the confirm still restates it.
const UNVERIFIED_PROMOTE_NOTE = "No migration adapter — schema safety can't be verified, but promote is allowed.";

function PromoteControl({
  branch,
  busy,
  onConfirm,
  promoteAllowed,
  unverified,
}: {
  branch: string;
  busy: ActionKind | null;
  onConfirm: () => void;
  /** From the verdict — false ⇒ the button stays visible but disabled (the verdict is the reason). */
  promoteAllowed: boolean;
  unverified?: boolean;
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button disabled={busy !== null || !promoteAllowed} onClick={() => setOpen(true)} variant="snapshot">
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
    </>
  );
}
