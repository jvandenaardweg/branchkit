import { Badge } from "@branchkit/ui/components/badge";
import { Button } from "@branchkit/ui/components/button";
import { Card } from "@branchkit/ui/components/card";
import { Notice } from "@branchkit/ui/components/notice";
import { type ActionKind, type ActionRequest, type SnapshotRebuildKind, type SnapshotRunState, snapshotRebuildKind } from "@shared/domain";

import { ActivityLine } from "../activity-log";
import { useActivityEvents } from "../topology-view-context";

/**
 * Per-kind snapshot-rebuild copy. `noun` is set for the ops that also replace BASE:
 * cancelling those aborts the whole operation — possibly mid-base-replace — so the
 * cancel button names it and an extra warning is shown. `failedBadge`/`failedBody`
 * name the op that failed, so a failed restore/promote never reads as "refresh".
 */
const REBUILD_COPY: Record<
  SnapshotRebuildKind,
  { badge: string; body: string; failedBadge: string; failedBody: string; noun: string | null }
> = {
  promote: {
    badge: "promoting…",
    body: "A promote is replacing base and re-snapshotting it.",
    failedBadge: "promote failed",
    failedBody:
      "The promote did not complete — base may be partial (a backup was taken first; restore from it if needed). Rebuilding the snapshot re-syncs it to base.",
    noun: "promote",
  },
  refresh: {
    badge: "rebuilding…",
    body: "Re-snapshotting base into the snapshot DB.",
    failedBadge: "refresh failed",
    failedBody: "The last snapshot rebuild did not complete — the snapshot DB may be partial. Rebuild it from base.",
    noun: null,
  },
  restoreBackup: {
    badge: "restoring…",
    body: "A backup restore is replacing base and re-snapshotting it.",
    failedBadge: "restore failed",
    failedBody:
      "The restore did not complete — base may be partial (a backup was taken first; restore from it if needed). Rebuilding the snapshot re-syncs it to base.",
    noun: "restore",
  },
};

/**
 * The snapshot node's detail while a rebuild is running or after it failed. The live
 * log only streams to the window that started the run (busy is set there); a run
 * started from another surface (tray, CLI-less future hooks) still shows state +
 * Cancel via the graph's runId, just without a log.
 */
export function SnapshotRunDetail({
  busy,
  onAction,
  state,
}: {
  busy: ActionKind | null;
  onAction: (request: ActionRequest) => void;
  state: SnapshotRunState;
}) {
  // Subscribed here (not via DetailPanel props) so per-event re-renders stay
  // scoped to this tail while the memoized panel around it holds still.
  const events = useActivityEvents();
  const ownsRun = busy !== null && snapshotRebuildKind(busy) !== null;
  const copy = REBUILD_COPY[state.kind];
  // `events` accumulates across runs; every run opens with a "start" event, so tail
  // from the last one — otherwise a fresh rebuild briefly shows the previous
  // action's trailing lines (including its exit) as if they were its own.
  const runStart = events.findLastIndex((event) => event.type === "start");
  const tail = runStart >= 0 ? events.slice(runStart).slice(-6) : [];
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-1.5">
        <Badge className="self-start" tone={state.status === "rebuilding" ? "amber" : "red"}>
          {state.status === "rebuilding" ? copy.badge : copy.failedBadge}
        </Badge>
        <p className="text-muted-foreground text-xs leading-relaxed">
          {state.status === "rebuilding" ? `${copy.body} New worktree databases can be created once it finishes.` : copy.failedBody}
        </p>
      </div>
      {state.status === "rebuilding" ? (
        <>
          {ownsRun ? (
            tail.length > 0 ? (
              <Card variant="inset">
                {tail.map((event) => (
                  <ActivityLine className="text-xs" event={event} key={event.id} />
                ))}
              </Card>
            ) : null
          ) : (
            <p className="text-muted-foreground text-xs">Started from another surface — no live log.</p>
          )}
          {copy.noun ? (
            <Notice tone="amber">
              Cancelling aborts the {copy.noun} — base may be left partial (a backup was taken first; restore from it if needed).
            </Notice>
          ) : null}
          <Button onClick={() => window.api.cancelAction(state.runId)} variant="ghost">
            {copy.noun ? `Cancel ${copy.noun}` : "Cancel"}
          </Button>
        </>
      ) : (
        <>
          <Notice tone="red">{state.error}</Notice>
          <Button disabled={busy !== null} onClick={() => onAction({ kind: "refresh" })}>
            Rebuild snapshot from base
          </Button>
        </>
      )}
    </div>
  );
}
