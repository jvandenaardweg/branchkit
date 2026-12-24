/**
 * What the git hook runs after a `git switch` in the primary checkout: point the env files to the database of the branch
 * that is checked out now. It goes by the saved setup and the git config, so that a switch works without the server too.
 */
import { holdersOf } from "@branchkit/core/branch-id";
import { readWorktreeIdentity } from "@branchkit/node/worktree-link";

import { pointPrimaryAt, redirectWorktree } from "../actions/env-files";
import { placeOf, savedEnvContext } from "../context";
import type { Io } from "../io";
import { reportRedirect } from "./target";

/** `isBranchSwitch`: false when git only checked out files. Does nothing in a linked worktree, whose env file is its own, nor on a detached HEAD. */
export async function followSwitch(io: Io, dir: string, isBranchSwitch: boolean): Promise<void> {
  if (!isBranchSwitch) {
    return;
  }
  // Git sets it for a hook, and then every git command here would go by it and not by the folder.
  delete process.env.GIT_DIR;
  const identity = await readWorktreeIdentity(dir);
  const { branch, branchDb, isPrimary, records } = identity;
  const context = isPrimary && branch !== null ? savedEnvContext(await placeOf(identity)) : null;
  if (context === null) {
    return;
  }
  const dbName = branchDb ?? context.naming.baseDbName;
  const holders = holdersOf(dbName, records);
  if (holders.length > 1) {
    io.err(
      `branchkit: ${holders.join(" and ")} have the record of the same database, ${dbName}. Run \`branchkit new\` on the one that it belongs to`
    );
  }
  const result =
    branchDb === null ? await redirectWorktree(context, dbName, context.mainWorktreeRoot) : await pointPrimaryAt(context, dbName);
  if (result.changed.length === 0 && result.left.every(({ overriddenIn }) => overriddenIn !== null)) {
    return;
  }
  reportRedirect(result, dbName, io);
  if (result.changed.length > 0) {
    io.err(`branchkit: ${branch} uses ${dbName}. Restart your app, unless you started it with \`branchkit run\`: that does it for you`);
  }
}
