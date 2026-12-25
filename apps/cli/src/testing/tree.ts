/**
 * The tree of a project that is written down: `buildTree` with each worktree's database found as `listHolders` finds it.
 */
import { assignWorktreeDbs } from "@branchkit/core/worktree-link";

import { buildTree, type TreeDb, type TreeInput } from "../project-tree";

export function treeOf(input: Omit<TreeInput, "holders">): TreeDb[] {
  const { catalog, localBranches, naming, worktrees } = input;
  const listed = worktrees.map((worktree) => ({ ...worktree, token: worktree.token ?? null }));
  return buildTree({ ...input, holders: assignWorktreeDbs(listed, catalog, naming, localBranches) });
}
