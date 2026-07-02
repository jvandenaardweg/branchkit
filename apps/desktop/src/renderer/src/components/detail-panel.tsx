import {
  type ActionKind,
  type ActionRequest,
  type BackupNode,
  type BaseLikeNode,
  type NamingSettings,
  type OrphanNode,
  type SnapshotRebuildKind,
  type SnapshotRunState,
  snapshotRebuildKind,
  type TopologyGraph,
  type WorktreeNode,
} from "@shared/domain";
import type { ReactNode } from "react";
import { memo, useEffect, useState } from "react";
import type { ActivityEntry } from "../hooks/use-action-runner";
import { useNow } from "../hooks/use-now";
import { cn } from "../lib/cn";
import { relativeTimeFromEpochSeconds } from "../lib/relative-time";
import { reveal } from "../lib/reveal";
import { ActivityLine } from "./activity-log";
import { ConnectionField } from "./connection-field";
import { MigrationPill, snapshotDriftStatus } from "./status-pill";
import type { SelectionId } from "./topology-canvas";
import { Badge } from "./ui/badge";
import { Button } from "./ui/button";

interface DetailPanelProps {
  busy: ActionKind | null;
  /** This window's streamed action log — the snapshot detail tails it while it owns the rebuild. */
  events: ActivityEntry[];
  graph: TopologyGraph;
  naming: NamingSettings;
  onAction: (request: ActionRequest) => void;
  onClose: () => void;
  /** Pin/unpin a worktree database; main pushes a fresh topology afterwards. */
  onSetProtected: (dbName: string, value: boolean) => void;
  /** For on-demand lookups scoped to the project (e.g. a backup's behind-main hint). */
  projectId: string;
  /** False when the last topology poll could not reach Postgres — DB state is then unknown, not absent. */
  reachable: boolean;
  selectedId: SelectionId;
}

export const DetailPanel = memo(function DetailPanel({
  busy,
  events,
  graph,
  naming,
  onAction,
  onClose,
  onSetProtected,
  projectId,
  reachable,
  selectedId,
}: DetailPanelProps) {
  const snapshotRebuilding = graph.snapshotState?.status === "rebuilding";
  let body: ReactNode = null;
  if (selectedId === "base" && graph.base) {
    body = (
      <BaseLikeDetail
        backups={graph.backups}
        busy={busy}
        naming={naming}
        node={graph.base}
        onAction={onAction}
        projectId={projectId}
        variant="base"
      />
    );
  } else if (selectedId === "snapshot" && graph.snapshotState) {
    body = (
      <SnapshotRunDetail
        busy={busy}
        events={events}
        name={graph.snapshot?.name ?? naming.snapshotDbName}
        onAction={onAction}
        state={graph.snapshotState}
      />
    );
  } else if (selectedId === "snapshot" && graph.snapshot) {
    body = (
      <BaseLikeDetail
        busy={busy}
        naming={naming}
        node={graph.snapshot}
        onAction={onAction}
        projectId={projectId}
        rebuilding={snapshotRebuilding}
        variant="snapshot"
      />
    );
  } else if (selectedId === "orphans") {
    body = <OrphansDetail busy={busy} onAction={onAction} onSetProtected={onSetProtected} orphans={graph.orphans} reachable={reachable} />;
  } else if (selectedId?.startsWith("wt:")) {
    const wt = graph.worktrees.find((w) => `wt:${w.path}` === selectedId);
    if (wt) {
      body = (
        <WorktreeDetail
          busy={busy}
          key={wt.path}
          onAction={onAction}
          onSetProtected={onSetProtected}
          reachable={reachable}
          snapshotReady={!snapshotRebuilding}
          worktree={wt}
        />
      );
    }
  }

  return (
    <aside className="flex h-full w-[380px] shrink-0 flex-col border-line border-l bg-panel">
      <div className="flex h-[52px] shrink-0 items-center justify-between border-line border-b px-4">
        <span className="font-medium text-sm text-text">Details</span>
        {selectedId ? (
          <Button onClick={onClose} size="sm" variant="ghost">
            ✕
          </Button>
        ) : null}
      </div>
      <div className="flex-1 overflow-y-auto p-4">
        {body ?? <p className="pt-8 text-center text-muted text-sm">Select a node in the topology or table to see details.</p>}
      </div>
    </aside>
  );
});

function Field({ label, value, mono }: { label: string; mono?: boolean; value: ReactNode }) {
  return (
    <div className="flex items-start justify-between gap-3 py-1.5">
      <span className="shrink-0 text-muted text-xs">{label}</span>
      <span
        className={cn("min-w-0 truncate text-right text-text text-xs", mono && "font-mono")}
        title={typeof value === "string" ? value : undefined}
      >
        {value}
      </span>
    </div>
  );
}

function PathField({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-start justify-between gap-3 py-1.5">
      <span className="shrink-0 text-muted text-xs">{label}</span>
      <button
        className="min-w-0 cursor-pointer overflow-hidden text-ellipsis whitespace-nowrap text-left font-mono text-text text-xs hover:text-green hover:underline"
        dir="rtl"
        onClick={() => reveal(value)}
        title={`Open in file manager: ${value}`}
        type="button"
      >
        <bdi>{value}</bdi>
      </button>
    </div>
  );
}

function SectionTitle({ children }: { children: ReactNode }) {
  return <h2 className="mb-1 font-medium text-sm text-text">{children}</h2>;
}

function MigrationList({ items, title, tone }: { items: string[]; title: string; tone: "amber" | "red" }) {
  const toneClass = tone === "red" ? "border-red/30 bg-red-soft text-red" : "bg-amber-soft text-amber";
  return (
    <div className={cn("flex flex-col gap-1.5 rounded-lg border border-transparent px-3 py-2 text-xs", toneClass)}>
      <p>{title}</p>
      <ul className="flex flex-col gap-0.5 font-mono opacity-90">
        {items.map((name) => (
          <li className="truncate" key={name} title={name}>
            {name}
          </li>
        ))}
      </ul>
    </div>
  );
}

/**
 * Per-kind snapshot-rebuild copy. `noun` is set for the ops that also replace BASE:
 * cancelling those aborts the whole operation — possibly mid-base-replace — so the
 * cancel button names it and an extra warning is shown.
 */
const REBUILD_COPY: Record<SnapshotRebuildKind, { badge: string; body: string; noun: string | null }> = {
  promote: { badge: "promoting…", body: "A promote is replacing base and re-snapshotting it.", noun: "promote" },
  refresh: { badge: "rebuilding…", body: "Re-snapshotting base into the snapshot DB.", noun: null },
  restoreBackup: { badge: "restoring…", body: "A backup restore is replacing base and re-snapshotting it.", noun: "restore" },
};

/**
 * The snapshot node's detail while a rebuild is running or after it failed. The live
 * log only streams to the window that started the run (busy is set there); a run
 * started from another surface (tray, CLI-less future hooks) still shows state +
 * Cancel via the graph's runId, just without a log.
 */
function SnapshotRunDetail({
  busy,
  events,
  name,
  onAction,
  state,
}: {
  busy: ActionKind | null;
  events: ActivityEntry[];
  name: string;
  onAction: (request: ActionRequest) => void;
  state: SnapshotRunState;
}) {
  const ownsRun = busy !== null && snapshotRebuildKind(busy) !== null;
  const rebuild = state.status === "rebuilding" ? REBUILD_COPY[state.kind] : null;
  // `events` accumulates across runs; every run opens with a "start" event, so tail
  // from the last one — otherwise a fresh rebuild briefly shows the previous
  // action's trailing lines (including its exit) as if they were its own.
  const runStart = events.findLastIndex((event) => event.type === "start");
  const tail = runStart >= 0 ? events.slice(runStart).slice(-6) : [];
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-1.5">
        <SectionTitle>{name}</SectionTitle>
        <Badge className="self-start" tone={rebuild ? "amber" : "red"}>
          {rebuild ? rebuild.badge : "refresh failed"}
        </Badge>
        <p className="text-muted text-xs leading-relaxed">
          {rebuild
            ? `${rebuild.body} New worktree databases can be created once it finishes.`
            : "The last snapshot rebuild did not complete — the snapshot DB may be partial. Retry to rebuild it from base."}
        </p>
      </div>
      {state.status === "rebuilding" ? (
        <>
          {ownsRun ? (
            tail.length > 0 ? (
              <div className="flex flex-col gap-0.5 rounded-lg border border-line bg-panel-2 px-3 py-2">
                {tail.map((event) => (
                  <ActivityLine className="text-xs" event={event} key={event.id} />
                ))}
              </div>
            ) : null
          ) : (
            <p className="text-muted text-xs">Started from another surface — no live log.</p>
          )}
          {rebuild?.noun ? (
            <p className="rounded-lg border border-amber/30 bg-amber-soft/40 px-3 py-2 text-amber text-xs">
              Cancelling aborts the {rebuild.noun} — base may be left partial (a backup was taken first; restore from it if needed).
            </p>
          ) : null}
          <Button onClick={() => window.api.cancelAction(state.runId)} variant="ghost">
            {rebuild?.noun ? `Cancel ${rebuild.noun}` : "Cancel"}
          </Button>
        </>
      ) : (
        <>
          <p className="rounded-lg border border-red/30 bg-red-soft px-3 py-2 text-red text-xs">{state.error}</p>
          <Button disabled={busy !== null} onClick={() => onAction({ kind: "refresh" })} variant="default">
            Retry snapshot refresh
          </Button>
        </>
      )}
    </div>
  );
}

function BaseLikeDetail({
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
      <div className="rounded-lg border border-line bg-panel-2 px-3 py-1">
        <Field label="size" value={node.sizeLabel} />
        <Field label="connections" value={node.connections} />
        {node.meta.snapshotAt ? <Field label="snapshot" value={new Date(node.meta.snapshotAt).toLocaleString()} /> : null}
        {node.meta.promotedFrom ? <Field label="promoted from" mono value={node.meta.promotedFrom} /> : null}
        {node.meta.restoredFrom ? <Field label="restored from" mono value={node.meta.restoredFrom} /> : null}
      </div>
      <ConnectionField value={node.connectionString} />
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

function BackupsSection({
  backups,
  busy,
  onAction,
  projectId,
}: {
  backups: BackupNode[];
  busy: ActionKind | null;
  onAction: (request: ActionRequest) => void;
  projectId: string;
}) {
  const [confirm, setConfirm] = useState<{ mode: "delete" | "restore"; name: string } | null>(null);
  const [behindMain, setBehindMain] = useState<string[] | null>(null);
  const disabled = busy !== null;

  // Advisory "behind main" hint, fetched only while a restore confirm is open (never
  // polled — backups accumulate, so the graph deliberately doesn't carry this). The
  // restore op itself re-warns in the activity log, so an unresolved fetch loses nothing.
  useEffect(() => {
    setBehindMain(null);
    if (confirm?.mode !== "restore") {
      return;
    }
    let cancelled = false;
    window.api.backupBehindMain(projectId, confirm.name).then(
      (behind) => {
        if (!cancelled) {
          setBehindMain(behind);
        }
      },
      () => {} // unknown stays hidden — the hint is advisory only
    );
    return () => {
      cancelled = true;
    };
  }, [confirm, projectId]);

  return (
    <div className="flex flex-col gap-3">
      <SectionTitle>Backups ({backups.length})</SectionTitle>
      {backups.length === 0 ? (
        <p className="text-muted text-xs">No backups yet. Create one above, or promote takes one automatically.</p>
      ) : (
        backups.map((backup) => (
          <div className="flex flex-col gap-2 rounded-lg border border-line bg-panel-2 px-3 py-2" key={backup.name}>
            <div className="truncate font-mono text-text text-xs">{backup.name}</div>
            <div className="flex justify-between text-faint text-xs">
              <span>{backup.createdAt ? new Date(backup.createdAt).toLocaleString() : "unknown date"}</span>
              <span>{backup.sizeLabel}</span>
            </div>
            <ConnectionField value={backup.connectionString} />
            {confirm?.name === backup.name ? (
              <div
                className={
                  confirm.mode === "restore"
                    ? "flex flex-col gap-2 rounded-lg border border-amber/30 bg-amber-soft/40 px-3 py-2.5"
                    : "flex flex-col gap-2 pt-1"
                }
              >
                {confirm.mode === "restore" ? (
                  <>
                    <p className="text-amber text-xs">Overwrites base and snapshot; the current base is saved as a new backup first.</p>
                    {behindMain?.length ? (
                      <MigrationList
                        items={behindMain}
                        title={`${behindMain.length} migration(s) behind the main checkout — run your migrations after restoring`}
                        tone="amber"
                      />
                    ) : null}
                  </>
                ) : null}
                <div className="flex gap-2">
                  <Button
                    className="flex-1"
                    disabled={disabled}
                    onClick={() => {
                      onAction({ dbName: backup.name, kind: confirm.mode === "restore" ? "restoreBackup" : "dropBackup" });
                      setConfirm(null);
                    }}
                    variant={confirm.mode === "restore" ? "snapshot" : "destructive"}
                  >
                    {confirm.mode === "restore"
                      ? busy === "restoreBackup"
                        ? "restoring…"
                        : "Confirm restore"
                      : busy === "dropBackup"
                        ? "deleting…"
                        : "Confirm delete"}
                  </Button>
                  <Button disabled={disabled} onClick={() => setConfirm(null)} variant="ghost">
                    Cancel
                  </Button>
                </div>
              </div>
            ) : (
              <div className="flex gap-2">
                <Button
                  className="flex-1"
                  disabled={disabled || confirm !== null}
                  onClick={() => setConfirm({ mode: "restore", name: backup.name })}
                  size="sm"
                  variant="ghost"
                >
                  Restore
                </Button>
                <Button
                  className="flex-1"
                  disabled={disabled || confirm !== null}
                  onClick={() => setConfirm({ mode: "delete", name: backup.name })}
                  size="sm"
                  variant="ghost"
                >
                  Delete backup
                </Button>
              </div>
            )}
          </div>
        ))
      )}
    </div>
  );
}

function OrphansDetail({
  busy,
  onAction,
  onSetProtected,
  orphans,
  reachable,
}: {
  busy: ActionKind | null;
  onAction: (request: ActionRequest) => void;
  onSetProtected: (dbName: string, value: boolean) => void;
  orphans: OrphanNode[];
  reachable: boolean;
}) {
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);
  const [confirmSweep, setConfirmSweep] = useState(false);
  const disabled = busy !== null;

  // Unreachable ⇒ the graph carries an empty database list, so "no orphans" would be a lie.
  if (!reachable) {
    return (
      <div className="flex flex-col gap-3">
        <SectionTitle>Orphaned databases</SectionTitle>
        <p className="text-muted text-xs">Orphan state unknown — Postgres is unreachable.</p>
      </div>
    );
  }

  const sweepable = orphans.filter((orphan) => !orphan.meta.protectedAt);
  const sweepConnections = sweepable.reduce((sum, orphan) => sum + orphan.connections, 0);

  return (
    <div className="flex flex-col gap-3">
      <SectionTitle>Orphaned databases ({orphans.length})</SectionTitle>
      <p className="text-muted text-xs leading-relaxed">
        Worktree databases whose worktree no longer exists. They keep using disk until dropped. Protect one to keep it around.
      </p>
      {orphans.length === 0 ? (
        <p className="text-muted text-xs">No orphaned databases.</p>
      ) : (
        <>
          {sweepable.length > 0 ? (
            confirmSweep ? (
              <div className="flex flex-col gap-2 rounded-lg border border-amber/30 bg-amber-soft/40 px-3 py-2.5">
                <p className="text-amber text-xs">
                  Drop {sweepable.length} orphaned database{sweepable.length === 1 ? "" : "s"}? Protected databases are skipped.
                  {sweepConnections > 0 ? ` ${sweepConnections} active connection(s) will be terminated.` : ""}
                </p>
                <div className="flex gap-2">
                  <Button
                    className="flex-1"
                    disabled={disabled}
                    onClick={() => {
                      onAction({ kind: "sweepOrphans" });
                      setConfirmSweep(false);
                    }}
                    variant="destructive"
                  >
                    {busy === "sweepOrphans" ? "sweeping…" : "Confirm sweep"}
                  </Button>
                  <Button disabled={disabled} onClick={() => setConfirmSweep(false)} variant="ghost">
                    Cancel
                  </Button>
                </div>
              </div>
            ) : (
              <Button disabled={disabled} onClick={() => setConfirmSweep(true)} variant="default">
                {busy === "sweepOrphans" ? "sweeping…" : `Sweep ${sweepable.length} orphan${sweepable.length === 1 ? "" : "s"}`}
              </Button>
            )
          ) : null}
          {orphans.map((orphan) => {
            const pinned = Boolean(orphan.meta.protectedAt);
            return (
              <div className="flex flex-col gap-2 rounded-lg border border-line bg-panel-2 px-3 py-2" key={orphan.name}>
                <div className="truncate font-mono text-text text-xs">{orphan.name}</div>
                <div className="flex items-center justify-between text-faint text-xs">
                  <span>{orphan.meta.clonedAt ? `cloned ${new Date(orphan.meta.clonedAt).toLocaleString()}` : "unknown origin"}</span>
                  <span>{orphan.sizeLabel}</span>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {pinned ? <Badge tone="green">protected</Badge> : null}
                  {orphan.connections > 0 ? <Badge tone="amber">{orphan.connections} active connection(s)</Badge> : null}
                </div>
                <ConnectionField value={orphan.connectionString} />
                {confirmDelete === orphan.name && !pinned ? (
                  <div className="flex flex-col gap-2 pt-1">
                    {orphan.connections > 0 ? (
                      <p className="text-amber text-xs">{orphan.connections} active connection(s) will be terminated.</p>
                    ) : null}
                    <div className="flex gap-2">
                      <Button
                        className="flex-1"
                        disabled={disabled}
                        onClick={() => {
                          onAction({ dbName: orphan.name, kind: "dropOrphan" });
                          setConfirmDelete(null);
                        }}
                        variant="destructive"
                      >
                        {busy === "dropOrphan" ? "dropping…" : "Confirm drop"}
                      </Button>
                      <Button disabled={disabled} onClick={() => setConfirmDelete(null)} variant="ghost">
                        Cancel
                      </Button>
                    </div>
                  </div>
                ) : (
                  <div className="flex gap-2">
                    {pinned ? null : (
                      <Button
                        className="flex-1"
                        disabled={disabled}
                        onClick={() => setConfirmDelete(orphan.name)}
                        size="sm"
                        variant="ghost"
                      >
                        Drop database
                      </Button>
                    )}
                    <Button
                      className="flex-1"
                      disabled={disabled}
                      onClick={() => onSetProtected(orphan.name, !pinned)}
                      size="sm"
                      variant="ghost"
                    >
                      {pinned ? "Unprotect" : "Protect"}
                    </Button>
                  </div>
                )}
              </div>
            );
          })}
        </>
      )}
    </div>
  );
}

function WorktreeDetail({
  busy,
  onAction,
  onSetProtected,
  reachable,
  snapshotReady,
  worktree,
}: {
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
  const [confirmPromote, setConfirmPromote] = useState("");
  const [confirmDrop, setConfirmDrop] = useState(false);
  const [confirmReclone, setConfirmReclone] = useState(false);
  const disabled = busy !== null;
  const promoteReady = confirmPromote === (worktree.branch ?? "");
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

      <div className="rounded-lg border border-line bg-panel-2 px-3 py-1">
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
        <PathField label="path" value={worktree.path} />
      </div>

      {worktree.connectionString ? <ConnectionField value={worktree.connectionString} /> : null}

      {worktree.dbExists || !reachable ? null : (
        <p className="rounded-lg border border-line bg-panel-2 px-3 py-2 text-muted text-xs">
          No database yet. Create it from snapshot to start working in this worktree — the clone already includes the current schema.
        </p>
      )}

      {worktree.slugCollisionBranches.length > 0 ? (
        <div className="rounded-lg border border-amber/30 bg-amber-soft px-3 py-2 text-amber text-xs">
          Slug collision — branches {worktree.slugCollisionBranches.map((b) => `"${b}"`).join(", ")} map to the same database (
          {worktree.dbName}). Creating or re-cloning here overwrites their data.
        </div>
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
            busy={busy}
            confirm={confirmPromote}
            onChange={setConfirmPromote}
            onConfirm={() => onAction({ kind: "promote", worktreePath: worktree.path })}
            ready={promoteReady}
            worktree={worktree}
          />

          <div className="flex flex-col gap-2">
            {confirmReclone ? (
              <div className="flex flex-col gap-2 rounded-lg border border-amber/30 bg-amber-soft/40 px-3 py-2.5">
                <p className="text-amber text-xs">
                  Re-cloning drops {worktree.dbName} and replaces it from snapshot. All branch-local data is lost.
                </p>
                <div className="flex gap-2">
                  <Button
                    className="flex-1"
                    // snapshotReady too: a tray-initiated rebuild can start while this
                    // confirm box is open (local busy can't see it) — don't let the
                    // confirm race a mid-restore snapshot.
                    disabled={disabled || !snapshotReady}
                    onClick={() => {
                      onAction({ kind: "create", worktreePath: worktree.path });
                      setConfirmReclone(false);
                    }}
                    variant="snapshot"
                  >
                    {busy === "create" ? "running…" : "Confirm re-clone"}
                  </Button>
                  <Button onClick={() => setConfirmReclone(false)} variant="ghost">
                    Cancel
                  </Button>
                </div>
              </div>
            ) : (
              <>
                <Button
                  disabled={disabled || pinned || !snapshotReady}
                  onClick={() => (worktree.dbExists ? setConfirmReclone(true) : onAction({ kind: "create", worktreePath: worktree.path }))}
                  variant="snapshot"
                >
                  {busy === "create" ? "running…" : worktree.dbExists ? "Re-clone from snapshot" : "Create from snapshot"}
                </Button>
                {snapshotReady ? null : (
                  <p className="rounded-lg border border-line bg-panel-2 px-3 py-2 text-muted text-xs">
                    Waiting for snapshot… clones are created from the snapshot DB, which is being rebuilt right now.
                  </p>
                )}
              </>
            )}

            {worktree.dbExists ? (
              confirmDrop ? (
                <div className="flex gap-2">
                  <Button
                    className="flex-1"
                    disabled={disabled}
                    onClick={() => onAction({ kind: "drop", worktreePath: worktree.path })}
                    variant="destructive"
                  >
                    {busy === "drop" ? "dropping…" : "Confirm drop"}
                  </Button>
                  <Button onClick={() => setConfirmDrop(false)} variant="ghost">
                    Cancel
                  </Button>
                </div>
              ) : (
                <Button disabled={disabled || pinned} onClick={() => setConfirmDrop(true)} variant="ghost">
                  Drop database
                </Button>
              )
            ) : null}

            {worktree.dbExists ? (
              <>
                <Button disabled={disabled} onClick={() => onSetProtected(worktree.dbName, !pinned)} variant="ghost">
                  {pinned ? "Unprotect database" : "Protect database"}
                </Button>
                {pinned ? <p className="text-faint text-xs">Protected — unprotect to re-clone or drop.</p> : null}
              </>
            ) : null}
          </div>
        </>
      ) : (
        <p className="rounded-lg border border-line bg-panel-2 px-3 py-2 text-muted text-xs">
          Database state unknown — Postgres is unreachable. Actions are disabled until the connection is back.
        </p>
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
    <div className="flex flex-col gap-1.5 rounded-lg border border-red/30 bg-red-soft px-3 py-2 text-red text-xs">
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
    </div>
  );
}

function PromoteControl({
  branch,
  busy,
  confirm,
  onChange,
  onConfirm,
  ready,
  unverified,
}: {
  branch: string;
  busy: ActionKind | null;
  confirm: string;
  onChange: (value: string) => void;
  onConfirm: () => void;
  ready: boolean;
  unverified?: boolean;
}) {
  return (
    <div className="flex flex-col gap-2 rounded-lg border border-amber/30 bg-amber-soft/40 px-3 py-2.5">
      {unverified ? (
        <p className="text-amber text-xs">No migration adapter — schema safety can't be verified, but promote is allowed.</p>
      ) : null}
      <p className="text-amber text-xs">Promote overwrites base + snapshot (a backup is taken first). Type the branch name to confirm:</p>
      <input
        className="rounded-md border border-line bg-panel px-2 py-1.5 font-mono text-text text-xs outline-none focus:border-amber"
        onChange={(event) => onChange(event.target.value)}
        placeholder={branch}
        value={confirm}
      />
      <Button disabled={!ready || busy !== null} onClick={onConfirm} variant="snapshot">
        {busy === "promote" ? "promoting…" : "Promote to base + snapshot"}
      </Button>
    </div>
  );
}

/**
 * The promote area for a worktree: nothing without a DB, an "unverified" control
 * when there's no migration guard, a blocked notice when migrations are out of
 * sync, or the confirm control when it's safe to promote.
 */
function PromoteSection({
  busy,
  confirm,
  onChange,
  onConfirm,
  ready,
  worktree,
}: {
  busy: ActionKind | null;
  confirm: string;
  onChange: (value: string) => void;
  onConfirm: () => void;
  ready: boolean;
  worktree: WorktreeNode;
}) {
  if (!worktree.dbExists) {
    return null;
  }
  const { migrations } = worktree;
  if (migrations.guarded && !migrations.promotable) {
    return <PromoteDisabledNotice ahead={migrations.ahead} behind={migrations.behind} pending={migrations.pending} />;
  }
  return (
    <PromoteControl
      branch={worktree.branch ?? ""}
      busy={busy}
      confirm={confirm}
      onChange={onChange}
      onConfirm={onConfirm}
      ready={ready}
      unverified={!migrations.guarded}
    />
  );
}
