import { Button } from "@branchkit/ui/components/button";
import { Notice } from "@branchkit/ui/components/notice";
import { Tooltip } from "@branchkit/ui/components/tooltip";
import type { StaleWorktree } from "@shared/domain";
import { useState } from "react";

import { plural } from "../lib/plural";
import { ConfirmDialog } from "./ui/confirm-dialog";
import { useToast } from "./ui/toast";

/**
 * "Prune stale" removes git's records for worktrees whose folder was deleted outside the
 * app. It touches no files and no databases, so it confirms through a plain (non-destructive)
 * ConfirmDialog (tone default — red data-loss / amber snapshot would both overstate the risk)
 * that explains the action and previews exactly which worktrees will be removed before the
 * user commits.
 */
export function PruneButton({ projectId, onPruned }: { projectId: string; onPruned: () => void }) {
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const [preview, setPreview] = useState<StaleWorktree[] | null>(null);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [pruning, setPruning] = useState(false);

  const openDialog = () => {
    setPreview(null);
    setPreviewError(null);
    setOpen(true);

    // Advisory preview — prune re-checks prunability at run time regardless.
    window.api.staleWorktrees(projectId).then(setPreview, (err: unknown) => {
      setPreviewError(err instanceof Error ? err.message : "could not list stale worktrees");
    });
  };

  const confirm = async () => {
    setPruning(true);
    setPreviewError(null);

    try {
      const pruned = await window.api.prune(projectId);

      toast({ title: pruned.length > 0 ? `Pruned ${pruned.length} stale worktree${plural(pruned.length)}` : "Nothing to prune" });
      onPruned();
      setOpen(false);
    } catch (err) {
      setPreviewError(err instanceof Error ? err.message : "prune failed");
    } finally {
      setPruning(false);
    }
  };

  // `!pruning`: a blind prune (preview fetch failed) clears previewError on entry while
  // preview is still null — without this guard that would flip the row back to "Checking…"
  // mid-prune, contradicting the button's "pruning…".
  const loading = !pruning && preview === null && previewError === null;
  const nothingToPrune = preview !== null && preview.length === 0;

  return (
    <>
      <Tooltip content="Remove git records for worktrees whose folder was deleted. Does not delete any files.">
        <Button onClick={openDialog} size="xs" variant="outline">
          Prune stale
        </Button>
      </Tooltip>
      <ConfirmDialog
        busy={pruning}
        busyLabel="Pruning…"
        cancelLabel={nothingToPrune ? "Close" : "Cancel"}
        confirmDisabled={loading || nothingToPrune}
        confirmLabel="Prune stale"
        description="Removes git's bookkeeping for worktrees whose folder was deleted outside the app. It deletes no files and touches no databases — only git's stale worktree records — and the branches themselves are kept."
        onConfirm={confirm}
        onOpenChange={setOpen}
        open={open}
        title="Prune stale worktrees?"
        tone="default"
      >
        {loading ? <p className="text-faint text-xs">Checking for stale worktrees…</p> : null}

        {previewError ? <Notice tone="red">{previewError}</Notice> : null}

        {nothingToPrune ? <p className="text-faint text-xs">No stale worktrees found — nothing to prune.</p> : null}

        {preview && preview.length > 0 ? (
          <div className="flex flex-col gap-1.5">
            <p className="text-muted-foreground text-xs">
              {preview.length} stale worktree{plural(preview.length)} will be removed:
            </p>
            <ul className="flex max-h-48 flex-col gap-1.5 overflow-y-auto rounded-md bg-surface-2 px-2 py-1.5 text-xs">
              {preview.map((wt) => (
                <li className="flex flex-col" key={wt.path}>
                  <span className="truncate font-mono text-foreground" title={wt.path}>
                    {wt.path}
                  </span>
                  <span className="truncate text-faint" title={wt.reason || undefined}>
                    {wt.branch ? (
                      <>
                        branch <span className="font-mono">{wt.branch}</span>
                      </>
                    ) : (
                      "detached"
                    )}
                    {wt.reason ? ` · ${wt.reason}` : null}
                  </span>
                </li>
              ))}
            </ul>
          </div>
        ) : null}
      </ConfirmDialog>
    </>
  );
}
