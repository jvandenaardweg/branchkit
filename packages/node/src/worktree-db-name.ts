import { RefusalError } from "@branchkit/core/errors";
/**
 * Branch → database-name resolution shared by the app's actions and the CLI, so both
 * reject a detached HEAD with the same error and derive the same name. Lives beside
 * git.ts (not in core): "HEAD means detached" is git-porcelain semantics.
 */
import { devDbNameForBranch, type NamingConfig } from "@branchkit/core/worktree-naming";

import { getBranchForPath } from "./git";

export function detachedHeadError(worktreePath: string): Error {
  return new RefusalError(`worktree at ${worktreePath} is in detached HEAD state — cannot derive a database name`);
}

/** The worktree's branch, refusing detached HEAD. `getBranch` is injectable for tests. */
export async function resolveWorktreeBranch(
  worktreePath: string,
  getBranch: (path: string) => Promise<string> = getBranchForPath
): Promise<string> {
  const branch = await getBranch(worktreePath);
  if (branch === "HEAD") {
    throw detachedHeadError(worktreePath);
  }
  return branch;
}

/** The worktree's dev database name, refusing detached HEAD. */
export async function resolveWorktreeDbName(
  worktreePath: string,
  naming: NamingConfig,
  getBranch: (path: string) => Promise<string> = getBranchForPath
): Promise<string> {
  return devDbNameForBranch(await resolveWorktreeBranch(worktreePath, getBranch), naming);
}
