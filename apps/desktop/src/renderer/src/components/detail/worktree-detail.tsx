import { dataDiffSummaryLine } from "@branchkit/core/promote-presentation";
import { Badge } from "@branchkit/ui/components/badge";
import { Button } from "@branchkit/ui/components/button";
import { Card } from "@branchkit/ui/components/card";
import { Collapsible } from "@branchkit/ui/components/collapsible";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@branchkit/ui/components/dropdown-menu";
import { Notice } from "@branchkit/ui/components/notice";
import { cn } from "@branchkit/ui/lib/utils";
import type { DataDiffPayload } from "@shared/api";
import type { ActionKind, ActionRequest, MigrationDiffCounts, MigrationStatus, TableDataDiff, WorktreeNode } from "@shared/domain";
import { useEffect, useState } from "react";

import { useNow } from "../../hooks/use-now";
import { copyText } from "../../lib/copy-text";
import { relativeTime, relativeTimeFromEpochSeconds, relativeTimeFromIso } from "../../lib/relative-time";
import { ConnectionField } from "../connection-field";
import { EllipsisIcon, LockIcon, RefreshIcon } from "../icons";
import {
  blockingMigrationCount,
  connectionsActiveLabel,
  InlineStatus,
  migrationPillLabel,
  migrationSqlSummary,
  migrationSummaryLine,
  NodeMetaLine,
  promoteSafety,
  RoleBadge,
  StatusDot,
  unmergedMigrationsWarning,
  type WorktreeVerdict,
} from "../status-pill";
import { ConfirmDialog } from "../ui/confirm-dialog";
import { SectionTitle } from "../ui/section-header";
import { useToast } from "../ui/toast";
import { CopyField, DetailRow, PathField } from "./fields";

/**
 * The pane header's title for a worktree: verdict dot + branch + database identity,
 * with the current/protected badges. The dot carries the same core verdict as the
 * sidebar row and the Promote gate — computed once by the DetailPanel.
 */
export function WorktreeHeaderTitle({ verdict, worktree }: { verdict: WorktreeVerdict; worktree: WorktreeNode }) {
  const pinned = Boolean(worktree.meta.protectedAt);

  return (
    <>
      <StatusDot title={verdict.headline} tone={verdict.tone} />
      <span className="min-w-0 truncate font-medium text-foreground text-sm" title={worktree.branch ?? undefined}>
        {worktree.branch ?? "(detached)"}
      </span>
      <span className="min-w-0 truncate font-mono text-muted-foreground text-xs" title={worktree.dbName}>
        {worktree.dbName}
      </span>
      {worktree.dbExists ? <span className="shrink-0 text-muted-foreground text-xs tabular-nums">{worktree.sizeLabel}</span> : null}
      {worktree.isCurrent ? (
        <Badge className="shrink-0" tone="green">
          current
        </Badge>
      ) : null}
      {worktree.dbExists && pinned ? (
        <Badge className="shrink-0" tone="green">
          <LockIcon aria-hidden className="size-3" />
          <span className="sr-only">Protected</span>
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
            <span className="font-mono">{dbName}</span> will be dropped. All branch-local data will be lost.
          </>
        }
        onConfirm={() => {
          onAction({ kind: "drop", dbName, worktreePath: path });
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
  busy,
  busyWorktreePath,
  onAction,
  onOpenTab,
  projectId,
  reachable,
  snapshotReady,
  verdict,
  worktree,
}: {
  busy: ActionKind | null;
  /** The in-flight action's target worktree (if any) — busy labels only show when it is THIS worktree. */
  busyWorktreePath: string | null;
  onAction: (request: ActionRequest) => void;
  /** Switch the pane to the schema/data diff tab (the full views live there now). */
  onOpenTab: (tab: "data" | "schema") => void;
  /** For the on-demand data diff (cached in main per project + worktree). */
  projectId: string;
  reachable: boolean;
  /**
   * False only while a rebuild is actively running — cloning then races the restore.
   * A merely-absent snapshot must NOT gate create: core self-heals it
   * (syncSnapshotBeforeClone builds a missing snapshot before cloning).
   */
  snapshotReady: boolean;
  /** Computed ONCE by the DetailPanel and shared with the header dot + Promote gate. */
  verdict: WorktreeVerdict;
  worktree: WorktreeNode;
}) {
  const now = useNow();
  const [confirmReclone, setConfirmReclone] = useState(false);
  const disabled = busy !== null;
  // Another worktree's run still disables the buttons, but must not claim to be running HERE.
  const busyHere = busyWorktreePath === worktree.path;
  const cloning = busyHere && (busy === "create" || busy === "ensure");
  const { meta, migrations } = worktree;
  const pinned = Boolean(meta.protectedAt);
  // When migrations are the blocking verdict (ahead/behind/behind-origin/pending — higher precedence than
  // slug collision / collation), fold that message together with the "View schema changes"
  // entry point into one full-width section instead of the generic top verdict slot.
  const migrationIssue = reachable && worktree.dbExists && migrations.guarded && blockingMigrationCount(migrations) > 0;

  // Point-of-no-return warning: re-cloning also wipes any branch that shares this name.
  const recloneDescription = `Re-cloning will drop ${worktree.dbName} and replace it from snapshot. All branch-local data will be lost.${
    worktree.slugCollisionBranches.length > 0
      ? ` Branches ${worktree.slugCollisionBranches.map((b) => `"${b}"`).join(", ")} map to the same database — their data will be lost too.`
      : ""
  }`;

  // Re-clone drops the DB just like a bare drop, so the same unmerged-migration heads-up applies.
  const unmerged = unmergedMigrationsWarning(migrations);

  return (
    <div className="@container flex flex-col gap-4 p-4">
      {migrationIssue ? (
        <MigrationSection
          counts={worktree.migrationDiffCounts}
          explanation={verdict.explanation}
          migrations={migrations}
          onView={() => onOpenTab("schema")}
        />
      ) : (
        <VerdictBlock verdict={verdict} />
      )}

      {/* Row-major card grid: single-column order stays sensible (status → actions → data → details → history). */}
      <div className="grid grid-cols-1 items-start gap-4 @2xl:grid-cols-2">
        <Card variant="inset">
          <SectionTitle>Status</SectionTitle>
          <RoleBadge
            info="This git branch's own database, cloned from the snapshot so it starts with the current schema and data. It's isolated from base and other branches — promoting it makes its schema and data the new base."
            label="branch"
            tone="purple"
          />
          {reachable && worktree.dbExists ? (
            <NodeMetaLine connections={worktree.connections} sizeLabel={worktree.sizeLabel}>
              {meta.clonedAt ? (
                <span title={new Date(meta.clonedAt).toLocaleString()}>cloned {relativeTimeFromIso(meta.clonedAt, now)}</span>
              ) : null}
            </NodeMetaLine>
          ) : null}
          {worktree.lastCommitAt === null ? null : (
            <p className="text-muted-foreground text-xs tabular-nums">
              <span title={new Date(worktree.lastCommitAt * 1000).toLocaleString()}>
                last commit {relativeTimeFromEpochSeconds(worktree.lastCommitAt, now)}
              </span>
            </p>
          )}
          {worktree.lastCommitSubject ? (
            <p className="truncate text-muted-foreground text-xs" title={worktree.lastCommitSubject}>
              {worktree.lastCommitSubject}
            </p>
          ) : null}
        </Card>

        {reachable ? (
          <Card variant="inset">
            <SectionTitle>Actions</SectionTitle>
            <Button
              disabled={disabled || pinned || !snapshotReady}
              loading={cloning}
              // ensure, as in the tray: a hook can have made the database since the last poll, and create would drop it.
              onClick={() => (worktree.dbExists ? setConfirmReclone(true) : onAction({ kind: "ensure", worktreePath: worktree.path }))}
              // With a DB, Promote (in the pane header) is the primary action — keep
              // re-clone quieter. Without a DB, create *is* the primary action.
              variant={worktree.dbExists ? "outline" : "snapshot"}
            >
              {cloning ? "Cloning…" : worktree.dbExists ? "Re-clone from snapshot" : "Create from snapshot"}
            </Button>
            {snapshotReady ? null : (
              <p className="text-faint text-xs">
                Waiting for snapshot… clones are created from the snapshot DB, which is being rebuilt right now.
              </p>
            )}
            {worktree.dbExists && pinned ? <p className="text-faint text-xs">Protected — unprotect to re-clone or drop.</p> : null}
            <ConfirmDialog
              // snapshotReady too: a tray-initiated rebuild can start while this
              // dialog is open (local busy can't see it) — don't let the confirm
              // race a mid-restore snapshot.
              confirmDisabled={disabled || !snapshotReady}
              confirmLabel="Confirm re-clone"
              description={recloneDescription}
              onConfirm={() => {
                onAction({ kind: "create", dbName: worktree.dbName, worktreePath: worktree.path });
                setConfirmReclone(false);
              }}
              onOpenChange={setConfirmReclone}
              open={confirmReclone}
              title="Re-clone from snapshot?"
              tone="snapshot"
            >
              {unmerged ? <Notice tone="amber">{unmerged.text}</Notice> : null}
            </ConfirmDialog>
          </Card>
        ) : null}

        {reachable && worktree.dbExists ? (
          <Card variant="inset">
            <DataVsBaseSection onOpenTab={onOpenTab} projectId={projectId} worktree={worktree} />
          </Card>
        ) : null}

        <Card variant="inset">
          <SectionTitle>Details</SectionTitle>
          {worktree.connectionString ? <ConnectionField value={worktree.connectionString} /> : null}
          <CopyField label="database" value={worktree.dbName} />
          <PathField label="path" value={worktree.path} />
          {worktree.dbExists ? (
            <>
              <DetailRow label="migrations" value={migrationPillLabel(migrations).text} />
              <DetailRow label="connections" value={worktree.connections > 0 ? connectionsActiveLabel(worktree.connections) : "0 active"} />
            </>
          ) : null}
        </Card>

        {meta.clonedFrom || meta.clonedAt || meta.lastPromotedAt ? (
          <Card variant="inset">
            <SectionTitle>History</SectionTitle>
            {meta.clonedFrom ? (
              <DetailRow
                label="cloned from"
                value={
                  <span title={meta.clonedAt ? new Date(meta.clonedAt).toLocaleString() : undefined}>
                    <span className="font-mono">{meta.clonedFrom}</span>
                    {meta.clonedAt ? ` · ${relativeTimeFromIso(meta.clonedAt, now)}` : null}
                  </span>
                }
              />
            ) : meta.clonedAt ? (
              <DetailRow
                label="cloned"
                value={<span title={new Date(meta.clonedAt).toLocaleString()}>{relativeTimeFromIso(meta.clonedAt, now)}</span>}
              />
            ) : null}
            {meta.lastPromotedAt ? (
              <DetailRow
                label="last promoted"
                value={<span title={new Date(meta.lastPromotedAt).toLocaleString()}>{relativeTimeFromIso(meta.lastPromotedAt, now)}</span>}
              />
            ) : null}
          </Card>
        ) : null}
      </div>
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
  // Core's verdict tone: ahead/behind/behind-origin are red, pending-only a softer amber.
  const tone = promoteSafety(migrations, true).tone === "red" ? "red" : "amber";

  return (
    <div className="flex flex-col gap-3">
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

const DIFF_TONE_TEXT = { amber: "text-amber", green: "text-green", red: "text-red" } as const;

/** Shared shape for the two on-demand data-diff consumers below. */
interface DataDiffFetch {
  error?: string;
  payload: DataDiffPayload | null;
  state: "error" | "loading" | "ready";
}

/**
 * Fetch the worktree's data diff vs base while `active` — served from main's cache
 * when a sibling surface (diff screen, promote dialog, detail section) already
 * computed it. Cleanup cancels this waiter; main only aborts the compute when the
 * last interested surface leaves.
 */
function useDataDiff(active: boolean, projectId: string, worktreePath: string, refreshKey = 0): DataDiffFetch {
  const [fetch, setFetch] = useState<DataDiffFetch>({ payload: null, state: "loading" });

  useEffect(() => {
    if (!active) {
      return;
    }

    let cancelled = false;

    setFetch((prior) => ({ payload: prior.payload, state: "loading" }));
    const handle = window.api.dataDiff(projectId, worktreePath, { refresh: refreshKey > 0 });

    handle.done.then(
      (result) => {
        if (!cancelled) {
          // null = the run was cancelled in main (an action invalidated it mid-compute).
          setFetch(result ? { payload: result, state: "ready" } : { payload: null, state: "error" });
        }
      },
      (error: unknown) => {
        if (!cancelled) {
          setFetch({ error: error instanceof Error ? error.message : String(error), payload: null, state: "error" });
        }
      }
    );

    return () => {
      cancelled = true;
      handle.cancel();
    };
  }, [active, projectId, worktreePath, refreshKey]);

  return fetch;
}

/** Compact `+a ~c −r` counts for one differing table (detail-pane density, no badges). */
function TableCountsInline({ table }: { table: TableDataDiff }) {
  if (table.status === "new") {
    return <span className="shrink-0 text-green">new</span>;
  }

  if (table.status === "dropped") {
    return <span className="shrink-0 text-red">only in base</span>;
  }

  if (!table.counts) {
    return <span className="shrink-0 text-faint">counts only</span>;
  }

  return (
    <span className="flex shrink-0 gap-1.5 tabular-nums">
      {table.counts.added > 0 ? <span className="text-green">+{table.counts.added.toLocaleString("en-US")}</span> : null}
      {table.counts.changed > 0 ? <span className="text-amber">~{table.counts.changed.toLocaleString("en-US")}</span> : null}
      {table.counts.removed > 0 ? <span className="text-red">−{table.counts.removed.toLocaleString("en-US")}</span> : null}
    </span>
  );
}

/**
 * Lazy "Data vs base" disclosure: nothing is computed until first expand (the diff
 * scans both databases), then the summary line, the top differing tables, and the
 * entry point into the full Data view.
 */
function DataVsBaseSection({
  onOpenTab,
  projectId,
  worktree,
}: {
  onOpenTab: (tab: "data" | "schema") => void;
  projectId: string;
  worktree: WorktreeNode;
}) {
  const now = useNow(30_000);
  const [opened, setOpened] = useState(false);
  const [refreshKey, setRefreshKey] = useState(0);
  const { error, payload, state } = useDataDiff(opened, projectId, worktree.path, refreshKey);
  const line = payload ? dataDiffSummaryLine(payload.summary) : null;
  const topTables = payload ? payload.summary.tables.filter((table) => table.status !== "identical").slice(0, 5) : [];

  return (
    <Collapsible label="Data vs base" onOpenChange={(open) => setOpened((prior) => prior || open)}>
      {state === "loading" ? <p className="text-faint text-xs">Comparing with base…</p> : null}
      {state === "error" ? <p className="text-faint text-xs">Data comparison unavailable{error ? `: ${error}` : "."}</p> : null}
      {payload && line ? (
        <>
          <p className={cn("text-xs", DIFF_TONE_TEXT[line.tone])}>{line.text}</p>
          {topTables.length > 0 ? (
            <div className="flex flex-col gap-1 text-xs">
              {topTables.map((table) => (
                <div className="flex items-center justify-between gap-2" key={`${table.ref.schema}.${table.ref.table}`}>
                  <span className="min-w-0 truncate font-mono text-muted-foreground" title={table.ref.table}>
                    {table.ref.table}
                  </span>
                  <TableCountsInline table={table} />
                </div>
              ))}
              {payload.summary.totals.tablesDiffering > topTables.length ? (
                <span className="text-faint">…{payload.summary.totals.tablesDiffering - topTables.length} more</span>
              ) : null}
            </div>
          ) : null}
          <p className="flex items-center gap-1 text-faint text-xs" title={new Date(payload.computedAtMs).toLocaleString()}>
            computed {relativeTime(payload.computedAtMs, now)}
            <Button
              aria-label="Refresh data comparison"
              disabled={state === "loading"}
              onClick={() => setRefreshKey((key) => key + 1)}
              size="icon-xs"
              variant="ghost"
            >
              <RefreshIcon aria-hidden />
            </Button>
          </p>
          <Button className="self-start" onClick={() => onOpenTab("data")} size="sm" variant="outline">
            Open full diff
          </Button>
        </>
      ) : null}
    </Collapsible>
  );
}

/**
 * The Promote button + its confirm dialog (data-diff advisory, unverified note).
 * Lives in the worktree pane's HEADER row — exported for the DetailPanel; the verdict
 * gate (`promoteAllowed`) is computed there alongside the header dot.
 */
export function PromoteControl({
  baseDbName,
  branch,
  busy,
  busyHere,
  onConfirm,
  onReviewDiff,
  projectId,
  promoteAllowed,
  snapshotReady,
  unverified,
  worktreePath,
}: {
  /** Named in the confirm so the user sees exactly which database gets overwritten. */
  baseDbName: string;
  branch: string;
  busy: ActionKind | null;
  /** True when the in-flight action targets THIS worktree — gates the "promoting…" label. */
  busyHere: boolean;
  onConfirm: () => void;
  /** Close the dialog and open the review-changes screen on the Data view. */
  onReviewDiff: () => void;
  projectId: string;
  /** From the verdict — false ⇒ the button stays visible but disabled (the verdict is the reason). */
  promoteAllowed: boolean;
  /** False while any surface rebuilds the snapshot — a promote confirmed mid-rebuild races the restore (mirrors the re-clone guard). */
  snapshotReady: boolean;
  unverified?: boolean;
  worktreePath: string;
}) {
  const [open, setOpen] = useState(false);
  // Computed (or served from main's cache) while the dialog is open. Advisory only:
  // it never gates the confirm button — the automatic backup is the safety net.
  const { payload, state } = useDataDiff(open, projectId, worktreePath);
  const line = payload ? dataDiffSummaryLine(payload.summary) : null;

  return (
    <>
      <Button
        disabled={busy !== null || !promoteAllowed || !snapshotReady}
        loading={busy === "promote" && busyHere}
        onClick={() => setOpen(true)}
        size="sm"
        variant="snapshot"
      >
        {busy === "promote" && busyHere ? "Promoting…" : "Promote to base"}
      </Button>
      <ConfirmDialog
        // snapshotReady too: a tray-initiated rebuild can start while this dialog is open
        // (local busy can't see it) — don't let the confirm race a mid-restore snapshot.
        confirmDisabled={busy !== null || !snapshotReady}
        confirmLabel="Promote to base"
        description={
          <>
            The data and schema from {branch ? <span className="font-mono">{branch}</span> : "this branch"} will overwrite the base database{" "}
            <span className="font-mono">{baseDbName}</span>, and the snapshot will be rebuilt from it, so main and new branches start from
            them. The current base is saved as a backup first.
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
        <div className="flex flex-col items-start gap-2">
          {state === "loading" ? <p className="text-faint text-xs">Comparing data with base…</p> : null}
          {state === "error" ? <p className="text-faint text-xs">Data comparison unavailable.</p> : null}
          {line ? (
            line.tone === "red" ? (
              <Notice className="w-full" tone="red">
                {line.text}
              </Notice>
            ) : (
              <p className={cn("text-xs", DIFF_TONE_TEXT[line.tone])}>{line.text}</p>
            )
          ) : null}
          {line ? (
            <Button
              onClick={() => {
                setOpen(false);
                onReviewDiff();
              }}
              size="sm"
              variant="outline"
            >
              Review data diff
            </Button>
          ) : null}
          {unverified ? (
            <Notice className="w-full" tone="amber">
              {UNVERIFIED_PROMOTE_NOTE}
            </Notice>
          ) : null}
        </div>
      </ConfirmDialog>
    </>
  );
}
