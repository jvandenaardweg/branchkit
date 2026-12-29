import type { WorktreeNode } from "@shared/domain";

/**
 * The one row order for the sidebar's worktree list AND the ⌘1–9 hotkey indices (both
 * consume the same array, so the mapping can't diverge): most recent commit first,
 * matching the tray menu and the retired table's default sort. `null` and `0`
 * `lastCommitAt` both mean "no commit date" and sort last; ties break by branch
 * (path when detached) then path, so the order is total and stable across polls.
 * Never mutates the input.
 */
export function orderWorktreesByRecency(worktrees: WorktreeNode[]): WorktreeNode[] {
  return [...worktrees].sort((a, b) => {
    const delta = (b.lastCommitAt ?? 0) - (a.lastCommitAt ?? 0);

    if (delta !== 0) {
      return delta;
    }

    return (a.branch ?? a.path).localeCompare(b.branch ?? b.path) || a.path.localeCompare(b.path);
  });
}
