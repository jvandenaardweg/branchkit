import type { PurgePreviewEntry } from "@shared/domain";
import { useEffect, useState } from "react";
import { useActionRunner } from "../hooks/use-action-runner";
import { Button } from "./ui/button";

interface DeleteProjectSectionProps {
  baseDbName: string;
  onDelete: (id: string) => Promise<void>;
  projectId: string;
}

const noop = () => {};

/**
 * The delete-project control: an arm/confirm flow with an opt-in checkbox that
 * also drops every managed database (clones, shadows, snapshot, backups — pins
 * overridden) before removing the project. The drop runs as a `purgeProject`
 * action first; the project is only removed when it succeeds, so a failure
 * leaves the remaining databases visible and retryable.
 */
export function DeleteProjectSection({ baseDbName, onDelete, projectId }: DeleteProjectSectionProps) {
  const [armed, setArmed] = useState(false);
  const [dropDbs, setDropDbs] = useState(false);
  const [typed, setTyped] = useState("");
  const [preview, setPreview] = useState<PurgePreviewEntry[] | null>(null);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);
  const runner = useActionRunner(projectId, noop);

  // Fetch the advisory drop list once, on the first tick of the checkbox. The
  // purge action re-enumerates the catalog at execution time regardless.
  useEffect(() => {
    if (!(armed && dropDbs) || preview !== null || previewError !== null) {
      return;
    }
    let cancelled = false;
    window.api.projects.purgePreview(projectId).then(
      (entries) => {
        if (!cancelled) {
          setPreview(entries);
        }
      },
      (err: unknown) => {
        if (!cancelled) {
          setPreviewError(err instanceof Error ? err.message : "could not list databases");
        }
      }
    );
    return () => {
      cancelled = true;
    };
  }, [armed, dropDbs, preview, previewError, projectId]);

  const busy = runner.busy !== null || deleting;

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

  if (!armed) {
    return (
      <Button onClick={() => setArmed(true)} variant="destructive">
        Delete project
      </Button>
    );
  }

  return (
    <div className="flex flex-col gap-2 rounded-lg border border-amber/30 bg-amber-soft/40 px-3 py-2.5">
      <p className="text-amber text-xs">
        Deleting removes this project from the app. Its databases stay on Postgres unless you also drop them below.
      </p>

      <label className="flex items-start gap-2">
        <input
          checked={dropDbs}
          className="mt-0.5 accent-amber"
          disabled={busy}
          onChange={(e) => setDropDbs(e.target.checked)}
          type="checkbox"
        />
        <span className="flex flex-col gap-0.5">
          <span className="font-medium text-text text-xs">Also drop managed databases</span>
          <span className="text-faint text-xs">
            Drops every worktree clone (including shadows), the snapshot, and promote backups — protected databases too. The base database{" "}
            <span className="font-mono">{baseDbName}</span> is never dropped.
          </span>
        </span>
      </label>

      {dropDbs ? (
        <>
          {previewError ? (
            <p className="text-red text-xs">{previewError}</p>
          ) : preview === null ? (
            <p className="text-faint text-xs">listing databases…</p>
          ) : preview.length === 0 ? (
            <p className="text-faint text-xs">No managed databases found — only the project entry will be removed.</p>
          ) : (
            <ul className="flex flex-col gap-0.5 rounded-md bg-panel px-2 py-1.5 font-mono text-text text-xs">
              {preview.map((entry) => (
                <li className="truncate" key={entry.name} title={entry.name}>
                  {entry.name}
                  {entry.pinned ? <span className="text-amber"> — protected: pin overridden, will be dropped</span> : null}
                </li>
              ))}
            </ul>
          )}
          <p className="text-amber text-xs">Type the base database name to confirm dropping these databases:</p>
          <input
            className="rounded-md border border-line bg-panel px-2 py-1.5 font-mono text-text text-xs outline-none focus:border-amber"
            onChange={(e) => setTyped(e.target.value)}
            placeholder={baseDbName}
            value={typed}
          />
        </>
      ) : null}

      {runner.events.length > 0 ? (
        <div className="flex max-h-40 flex-col gap-0.5 overflow-y-auto rounded-md bg-panel px-2 py-1.5 font-mono text-xs">
          {runner.events.map((event) => (
            <p className={event.type === "error" ? "text-red" : "text-muted"} key={event.id}>
              {event.data}
            </p>
          ))}
        </div>
      ) : null}

      {deleteError ? <p className="rounded-lg border border-red/30 bg-red-soft px-3 py-2 text-red text-xs">{deleteError}</p> : null}

      <div className="flex gap-2">
        <Button className="flex-1" disabled={busy || (dropDbs && typed !== baseDbName)} onClick={confirm} variant="destructive">
          {runner.busy === null
            ? deleting
              ? "deleting…"
              : dropDbs
                ? "Drop databases + delete project"
                : "Confirm delete"
            : "dropping databases…"}
        </Button>
        <Button
          disabled={busy}
          onClick={() => {
            setArmed(false);
            setDropDbs(false);
            setTyped("");
            runner.clear();
          }}
          variant="ghost"
        >
          Cancel
        </Button>
      </div>
    </div>
  );
}
