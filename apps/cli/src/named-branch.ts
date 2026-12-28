/**
 * The folder of a branch that a command is given by name. The command then does what it does for who is in that folder, so
 * nothing works only with a name.
 */
import { existsSync } from "node:fs";

import { RefusalError } from "@branchkit/core/errors";
import { listLocalBranches, listWorktreesWithTokens } from "@branchkit/node/worktree-link";

import { locateRepo, type RepoPlace } from "./context";
import { folderOf, type Globals } from "./io";
import { quoted } from "./output/text";

type Repo = Pick<RepoPlace, "mainWorktreeRoot">;

/** The top of the checkout that is on `branch`; null when none is. Git still lists one whose folder is gone. */
export async function folderOfBranch({ mainWorktreeRoot }: Repo, branch: string): Promise<string | null> {
  const worktrees = await listWorktreesWithTokens(mainWorktreeRoot);

  return worktrees.find((worktree) => worktree.branch === branch && existsSync(worktree.path))?.path ?? null;
}

/** Whether git has a branch with this name. */
export const isBranch = async ({ mainWorktreeRoot }: Repo, name: string): Promise<boolean> =>
  (await listLocalBranches(mainWorktreeRoot))?.has(name) === true;

/** For a branch that is in no folder. `is`: what there is to say of it. */
export const notCheckedOut = (branch: string, is = ""): RefusalError =>
  new RefusalError(
    `${branch} ${is}is not checked out in any folder\nTo work on it: \`git switch ${quoted(branch)}\`, or \`git worktree add <path> ${quoted(branch)}\` for a folder of its own`,
    { code: "NOT_CHECKED_OUT" }
  );

/** `globals` with a folder for a `--worktree` that names a branch. A folder that is called like it comes first. */
export async function withFolder(globals: Globals, worktree: string): Promise<Globals> {
  if (existsSync(worktree) || /^[./~]/.test(worktree)) {
    return globals;
  }

  // Outside a repo no branch can be meant. Whoever goes to the folder says that it is not there.
  const here = await locateRepo(folderOf({})).catch(() => null);

  if (here === null) {
    return globals;
  }

  const folder = await folderOfBranch(here, worktree);

  if (folder !== null) {
    return { ...globals, named: worktree, worktree: folder };
  }

  throw (await isBranch(here, worktree))
    ? notCheckedOut(worktree)
    : new RefusalError(`there is no folder ${worktree} here, and no branch with that name`, { code: "NOT_FOUND" });
}
