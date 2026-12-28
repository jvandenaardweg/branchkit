import { RefusalError } from "@branchkit/core/errors";
/**
 * Branch resolution shared by the app's actions and the desktop CLI, so both reject a
 * detached HEAD (a null branch from git.ts) with the same error. Which database a
 * worktree has is decided by ./worktree-link, never by the branch name alone.
 */

import { getBranchForPath } from "./git";

export function detachedHeadError(worktreePath: string): Error {
  return new RefusalError(`worktree at ${worktreePath} is in detached HEAD state — cannot derive a database name`, {
    code: "DETACHED_HEAD",
  });
}

/** The worktree's branch, refusing detached HEAD. `getBranch` is injectable for tests. */
export async function resolveWorktreeBranch(
  worktreePath: string,
  getBranch: (path: string) => Promise<string | null> = getBranchForPath
): Promise<string> {
  const branch = await getBranch(worktreePath);

  if (branch === null) {
    throw detachedHeadError(worktreePath);
  }

  return branch;
}
