import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@pg-worktrees/ui/components/alert-dialog";
import { Button } from "@pg-worktrees/ui/components/button";
import { Notice } from "@pg-worktrees/ui/components/notice";
import { Tooltip } from "@pg-worktrees/ui/components/tooltip";
import type { StaleWorktree } from "@shared/domain";
import { useState } from "react";

import { RefreshIcon } from "./icons";
import { useToast } from "./ui/toast";

/**
 * "Prune stale" removes git's records for worktrees whose folder was deleted outside the
 * app. It touches no files and no databases, so it confirms through a plain (non-destructive)
 * dialog — composed from the dialog parts rather than ConfirmDialog, whose only tones (red
 * data-loss / amber snapshot) would both overstate the risk — that explains the action and
 * previews exactly which worktrees will be removed before the user commits.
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
      toast({ title: pruned.length > 0 ? `Pruned ${pruned.length} stale worktree${pruned.length === 1 ? "" : "s"}` : "Nothing to prune" });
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
      <AlertDialog onOpenChange={(next) => !pruning && setOpen(next)} open={open}>
        <AlertDialogContent className="max-w-md gap-3 sm:max-w-md">
          <AlertDialogHeader className="place-items-start gap-1.5 text-left">
            <AlertDialogTitle className="text-sm">Prune stale worktrees?</AlertDialogTitle>
            <AlertDialogDescription className="text-xs leading-relaxed">
              Removes git's bookkeeping for worktrees whose folder was deleted outside the app. It deletes no files and touches no databases
              — only git's stale worktree records — and the branches themselves are kept.
            </AlertDialogDescription>
          </AlertDialogHeader>

          {loading ? <p className="text-faint text-xs">Checking for stale worktrees…</p> : null}

          {previewError ? <Notice tone="red">{previewError}</Notice> : null}

          {nothingToPrune ? <p className="text-faint text-xs">No stale worktrees found — nothing to prune.</p> : null}

          {preview && preview.length > 0 ? (
            <div className="flex flex-col gap-1.5">
              <p className="text-muted-foreground text-xs">
                {preview.length} stale worktree{preview.length === 1 ? "" : "s"} will be removed:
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

          <AlertDialogFooter className="mx-0 mb-0 justify-start border-0 bg-transparent p-0 pt-1 sm:justify-start">
            <Button disabled={pruning || loading || nothingToPrune} onClick={confirm}>
              {pruning ? (
                <>
                  <RefreshIcon aria-hidden className="size-4 animate-spin motion-reduce:animate-none" data-icon="inline-start" />
                  Pruning…
                </>
              ) : (
                "Prune stale"
              )}
            </Button>
            <Button disabled={pruning} onClick={() => setOpen(false)} variant="outline">
              {nothingToPrune ? "Close" : "Cancel"}
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
