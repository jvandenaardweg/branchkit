import { Button } from "@branchkit/ui/components/button";
import { Notice } from "@branchkit/ui/components/notice";
import type { PurgePreviewEntry } from "@shared/domain";
import { useEffect, useState } from "react";
import { useForm } from "react-hook-form";

import { useActionRunner } from "../hooks/use-action-runner";
import { ActivityLine } from "./activity-log";
import { ConfirmDialog } from "./ui/confirm-dialog";
import { FormCheckboxField } from "./ui/form";

interface DeleteProjectSectionProps {
  baseDbName: string;
  onDelete: (id: string) => Promise<void>;
  projectId: string;
}

const noop = () => {};

/**
 * The delete-project control: a ConfirmDialog with an opt-in checkbox that also
 * drops every managed database (clones, shadows, snapshot, backups — pins
 * overridden) before removing the project. The drop runs as a `purgeProject`
 * action first; the project is only removed when it succeeds, so a failure
 * leaves the remaining databases visible and retryable.
 */
export function DeleteProjectSection({ baseDbName, onDelete, projectId }: DeleteProjectSectionProps) {
  const [open, setOpen] = useState(false);
  const { control, watch, reset } = useForm<{ dropDbs: boolean }>({ defaultValues: { dropDbs: false } });
  const dropDbs = watch("dropDbs");
  const [preview, setPreview] = useState<PurgePreviewEntry[] | null>(null);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);
  const runner = useActionRunner(projectId, noop);

  const busy = runner.busy !== null || deleting;

  // Fetch the advisory drop list once, on the first tick of the checkbox. The
  // purge action re-enumerates the catalog at execution time regardless.
  useEffect(() => {
    if (dropDbs && preview === null && previewError === null) {
      window.api.projects.purgePreview(projectId).then(setPreview, (err: unknown) => {
        setPreviewError(err instanceof Error ? err.message : "could not list databases");
      });
    }
  }, [dropDbs, preview, previewError, projectId]);

  const confirm = async () => {
    setDeleteError(null);

    if (dropDbs) {
      const result = await runner.run({ kind: "purgeProject" });

      if (result?.code !== 0) {
        // Drops failed (or never started) — keep the project so the remaining
        // databases stay visible; the error is already in the activity log.
        return;
      }
    }

    setDeleting(true);

    try {
      await onDelete(projectId);
    } catch (err) {
      setDeleteError(err instanceof Error ? err.message : "failed to delete project");
      setDeleting(false);
    }
  };

  return (
    <>
      <Button onClick={() => setOpen(true)} variant="destructive">
        Delete project
      </Button>
      <ConfirmDialog
        busy={busy}
        busyLabel={runner.busy === null ? "Deleting…" : "Dropping databases…"}
        confirmLabel={dropDbs ? "Drop databases + delete project" : "Confirm delete"}
        onCancelRun={runner.busy === null ? undefined : runner.cancel}
        description="Deleting removes this project from the app. Its databases stay on Postgres unless you also drop them below."
        onConfirm={confirm}
        onOpenChange={(next) => {
          setOpen(next);

          if (next) {
            return;
          }

          reset({ dropDbs: false });
          runner.clear();
        }}
        open={open}
        title="Delete project?"
        tone="destructive"
        typeToConfirm={
          dropDbs ? { expected: baseDbName, prompt: "Type the base database name to confirm dropping these databases:" } : undefined
        }
      >
        <FormCheckboxField
          control={control}
          disabled={busy}
          hint={
            <>
              Drops every worktree clone (including shadows), the snapshot, and promote backups — protected databases too. The base database{" "}
              <span className="font-mono">{baseDbName}</span> is never dropped.
            </>
          }
          label="Also drop managed databases"
          name="dropDbs"
        />

        {dropDbs ? (
          previewError ? (
            <p className="text-red text-xs">{previewError}</p>
          ) : preview === null ? (
            <p className="text-faint text-xs">listing databases…</p>
          ) : preview.length === 0 ? (
            <p className="text-faint text-xs">No managed databases found — only the project entry will be removed.</p>
          ) : (
            <ul className="flex flex-col gap-0.5 rounded-md bg-surface-2 px-2 py-1.5 font-mono text-foreground text-xs">
              {preview.map((entry) => (
                <li className="truncate" key={entry.name} title={entry.name}>
                  {entry.name}
                  {entry.pinned ? <span className="text-amber"> — protected: pin overridden, will be dropped</span> : null}
                </li>
              ))}
            </ul>
          )
        ) : null}

        {runner.events.length > 0 ? (
          <div className="flex max-h-40 flex-col gap-0.5 overflow-y-auto rounded-md bg-surface-2 px-2 py-1.5 font-mono text-xs">
            {runner.events.map((event) => (
              <ActivityLine className="shrink-0" event={event} key={event.id} />
            ))}
          </div>
        ) : null}

        {deleteError ? <Notice tone="red">{deleteError}</Notice> : null}
      </ConfirmDialog>
    </>
  );
}
