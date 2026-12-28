import { Button } from "@branchkit/ui/components/button";
import { Card } from "@branchkit/ui/components/card";
import { Collapsible } from "@branchkit/ui/components/collapsible";
import type { ActionKind, ActionRequest, BackupNode } from "@shared/domain";
import { useEffect, useState } from "react";

import { useNow } from "../../hooks/use-now";
import { relativeTimeFromIso } from "../../lib/relative-time";
import { ConnectionField } from "../connection-field";
import { ConfirmDialog } from "../ui/confirm-dialog";
import { MigrationList } from "./fields";

export function BackupsSection({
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
  const now = useNow();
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
    <>
      <Collapsible label={`Backups (${backups.length})`}>
        {backups.length === 0 ? (
          <p className="text-muted-foreground text-xs">No backups yet. Create one above, or promote takes one automatically.</p>
        ) : (
          backups.map((backup) => (
            <Card key={backup.name} variant="inset">
              <div className="truncate font-mono text-foreground text-xs">{backup.name}</div>
              <div className="flex justify-between text-faint text-xs">
                {backup.createdAt ? (
                  <span title={new Date(backup.createdAt).toLocaleString()}>{relativeTimeFromIso(backup.createdAt, now)}</span>
                ) : (
                  <span>unknown date</span>
                )}
                <span>{backup.sizeLabel}</span>
              </div>
              <ConnectionField value={backup.connectionString} />
              <div className="flex gap-2">
                <Button
                  className="flex-1"
                  disabled={disabled}
                  onClick={() => setConfirm({ mode: "restore", name: backup.name })}
                  size="sm"
                  variant="outline"
                >
                  Restore
                </Button>
                <Button
                  className="flex-1"
                  disabled={disabled}
                  onClick={() => setConfirm({ mode: "delete", name: backup.name })}
                  size="sm"
                  variant="outline"
                >
                  Delete backup
                </Button>
              </div>
            </Card>
          ))
        )}
      </Collapsible>
      <ConfirmDialog
        confirmDisabled={disabled}
        confirmLabel={confirm?.mode === "restore" ? "Confirm restore" : "Confirm delete"}
        description={
          confirm ? (
            <>
              <span className="font-mono">{confirm.name}</span>
              {confirm.mode === "restore"
                ? " — overwrites base and snapshot; the current base is saved as a new backup first."
                : " and all its data will be permanently deleted."}
            </>
          ) : undefined
        }
        onConfirm={() => {
          if (confirm) {
            onAction({ dbName: confirm.name, kind: confirm.mode === "restore" ? "restoreBackup" : "dropBackup" });
          }

          setConfirm(null);
        }}
        onOpenChange={(next) => !next && setConfirm(null)}
        open={confirm !== null}
        title={confirm?.mode === "restore" ? "Restore backup?" : "Delete backup?"}
        tone={confirm?.mode === "restore" ? "snapshot" : "destructive"}
      >
        {confirm?.mode === "restore" ? (
          behindMain === null ? (
            // Reserve a line while the advisory hint loads so the dialog doesn't jump when it resolves.
            <p className="text-muted-foreground text-xs">Checking migrations behind main…</p>
          ) : behindMain.length ? (
            <MigrationList
              items={behindMain}
              title={`${behindMain.length} migration${behindMain.length === 1 ? "" : "s"} behind the main checkout — run your migrations after restoring`}
              tone="amber"
            />
          ) : null
        ) : null}
      </ConfirmDialog>
    </>
  );
}
