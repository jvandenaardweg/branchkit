import { Badge } from "@branchkit/ui/components/badge";
import { Button } from "@branchkit/ui/components/button";
import { Card } from "@branchkit/ui/components/card";
import { Notice } from "@branchkit/ui/components/notice";
import type { ActionKind, ActionRequest, OrphanNode, UnclaimedNode } from "@shared/domain";
import { useState } from "react";

import { useNow } from "../../hooks/use-now";
import { relativeTimeFromIso } from "../../lib/relative-time";
import { ConnectionField } from "../connection-field";
import { LockIcon } from "../icons";
import { ConfirmDialog } from "../ui/confirm-dialog";
import { SectionTitle } from "../ui/section-header";

/** A database of either list; `doubt`: why it may still be in use. */
type LeftOver = OrphanNode & { doubt?: string };

export function OrphansDetail({
  busy,
  highlightedName = null,
  onAction,
  onSetProtected,
  orphans,
  reachable,
  unclaimed,
}: {
  busy: ActionKind | null;
  /** The specific orphan the user clicked (dashboard row) — its card is scrolled to and emphasized. */
  highlightedName?: string | null;
  onAction: (request: ActionRequest) => void;
  onSetProtected: (dbName: string, value: boolean) => void;
  orphans: OrphanNode[];
  reachable: boolean;
  unclaimed: UnclaimedNode[];
}) {
  const now = useNow();
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);
  const [confirmSweep, setConfirmSweep] = useState(false);
  const disabled = busy !== null;

  // Unreachable ⇒ the graph carries an empty database list, so "no orphans" would be a lie.
  if (!reachable) {
    return (
      <div className="flex flex-col gap-3">
        <SectionTitle>Orphaned databases</SectionTitle>
        <p className="text-muted-foreground text-xs">Orphan state unknown — Postgres is unreachable.</p>
      </div>
    );
  }

  const sweepable = orphans.filter((orphan) => !orphan.meta.protectedAt);
  const sweepConnections = sweepable.reduce((sum, orphan) => sum + orphan.connections, 0);
  const leftOver: LeftOver[] = [...orphans, ...unclaimed];
  const deleteTarget = leftOver.find((orphan) => orphan.name === confirmDelete) ?? null;

  const card = (orphan: LeftOver) => {
    const pinned = Boolean(orphan.meta.protectedAt);
    const highlighted = orphan.name === highlightedName;

    return (
      <Card
        key={orphan.name}
        // Callback ref: scrolls the clicked orphan's card into view when the pane opens.
        ref={highlighted ? (el: HTMLElement | null) => el?.scrollIntoView({ block: "nearest" }) : undefined}
        selected={highlighted}
        variant="inset"
      >
        <div className="truncate font-mono text-foreground text-xs">{orphan.name}</div>
        <div className="flex items-center justify-between text-faint text-xs">
          {orphan.meta.clonedAt ? (
            <span title={new Date(orphan.meta.clonedAt).toLocaleString()}>cloned {relativeTimeFromIso(orphan.meta.clonedAt, now)}</span>
          ) : (
            <span>unknown origin</span>
          )}
          <span>{orphan.sizeLabel}</span>
        </div>
        <div className="flex flex-wrap gap-1.5">
          {pinned ? <Badge tone="green">protected</Badge> : null}
          {orphan.connections > 0 ? (
            <Badge tone="amber">
              {orphan.connections} active connection{orphan.connections === 1 ? "" : "s"}
            </Badge>
          ) : null}
        </div>
        {orphan.doubt ? <p className="text-muted-foreground text-xs">{orphan.doubt}</p> : null}
        <ConnectionField value={orphan.connectionString} />
        <div className="flex gap-2">
          {pinned ? null : (
            <Button className="flex-1" disabled={disabled} onClick={() => setConfirmDelete(orphan.name)} size="sm" variant="destructive">
              Drop database
            </Button>
          )}
          <Button className="flex-1" disabled={disabled} onClick={() => onSetProtected(orphan.name, !pinned)} size="sm" variant="outline">
            <LockIcon data-icon="inline-start" />
            {pinned ? "Unprotect" : "Protect"}
          </Button>
        </div>
      </Card>
    );
  };

  return (
    <div className="flex flex-col gap-3">
      <SectionTitle>Orphaned databases ({orphans.length})</SectionTitle>
      <p className="text-muted-foreground text-xs leading-relaxed">
        Databases whose worktree or branch no longer exists. They keep using disk until dropped. Protect one to keep it around.
      </p>
      {orphans.length === 0 ? (
        <p className="text-muted-foreground text-xs">No orphaned databases.</p>
      ) : (
        <>
          {sweepable.length > 0 ? (
            <Button disabled={disabled} loading={busy === "sweepOrphans"} onClick={() => setConfirmSweep(true)}>
              {busy === "sweepOrphans" ? "Sweeping…" : `Sweep ${sweepable.length} orphan${sweepable.length === 1 ? "" : "s"}`}
            </Button>
          ) : null}
          {orphans.map(card)}
        </>
      )}
      {unclaimed.length > 0 ? (
        <>
          <SectionTitle>Not used here ({unclaimed.length})</SectionTitle>
          <p className="text-muted-foreground text-xs leading-relaxed">
            No worktree here uses these databases, but something else may. A sweep leaves them alone.
          </p>
          {unclaimed.map(card)}
        </>
      ) : null}
      <ConfirmDialog
        confirmDisabled={disabled}
        confirmLabel="Confirm sweep"
        description={`${sweepable.length === 1 ? "This database and its" : `These ${sweepable.length} databases and their`} data will be permanently deleted. Protected databases are skipped.${sweepConnections > 0 ? ` ${sweepConnections} active connection${sweepConnections === 1 ? "" : "s"} will be terminated.` : ""}`}
        onConfirm={() => {
          onAction({ kind: "sweepOrphans" });
          setConfirmSweep(false);
        }}
        onOpenChange={setConfirmSweep}
        open={confirmSweep}
        title="Sweep orphaned databases?"
        tone="destructive"
      >
        {/* Name exactly what gets dropped — a bare count hides the blast radius (prune/purge already list names). */}
        <ul className="flex max-h-40 flex-col gap-0.5 overflow-y-auto rounded-md bg-surface-2 px-2 py-1.5 font-mono text-foreground text-xs">
          {sweepable.map((orphan) => (
            <li className="truncate" key={orphan.name} title={orphan.name}>
              {orphan.name}
            </li>
          ))}
        </ul>
      </ConfirmDialog>
      <ConfirmDialog
        confirmDisabled={disabled}
        confirmLabel="Confirm drop"
        description={
          deleteTarget ? (
            <>
              <span className="font-mono">{deleteTarget.name}</span> and all its data will be permanently deleted.
            </>
          ) : undefined
        }
        onConfirm={() => {
          if (deleteTarget) {
            onAction({ acceptDoubt: deleteTarget.doubt !== undefined, dbName: deleteTarget.name, kind: "dropOrphan" });
          }

          setConfirmDelete(null);
        }}
        onOpenChange={(next) => !next && setConfirmDelete(null)}
        open={deleteTarget !== null && !deleteTarget.meta.protectedAt}
        title="Drop database?"
        tone="destructive"
      >
        {deleteTarget?.doubt ? <Notice tone="amber">It may still be in use: {deleteTarget.doubt}.</Notice> : null}
        {deleteTarget && deleteTarget.connections > 0 ? (
          <Notice tone="amber">
            {deleteTarget.connections} active connection{deleteTarget.connections === 1 ? "" : "s"} will be terminated.
          </Notice>
        ) : null}
      </ConfirmDialog>
    </div>
  );
}
