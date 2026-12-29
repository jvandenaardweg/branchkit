import type { WorktreeInfo } from "@branchkit/node/git";

/**
 * The renderer is never trusted: a diff request's path must be an exact, non-main
 * match in the project's own `git worktree list`. `what` names the refused operation
 * in the error ("schema diff", "data diff").
 */
export function requireLinkedWorktree<W extends WorktreeInfo>(worktrees: W[], worktreePath: string, what: string): W {
  const target = worktrees.find((wt) => wt.path === worktreePath && !wt.isMain);

  if (!target) {
    throw new Error(`refusing ${what} for "${worktreePath}" — not a linked worktree of this project`);
  }

  return target;
}
