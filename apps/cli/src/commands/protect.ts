/**
 * `branchkit protect` and `branchkit unprotect`: keep a branch's database from being dropped or replaced.
 */
import { setWorktreeDbProtected } from "@branchkit/core/worktree-ops";

import { type Globals, type Io, print } from "../io";
import { meantDb, sameBranch, withTarget } from "./target";

/** `protect` and `unprotect`: whether `rm`, `reset`, `prune` and a merge into it refuse the database. */
export function runProtect(globals: Globals, io: Io, name: string | undefined, pinned: boolean): Promise<void> {
  return withTarget(globals, io, async (target) => {
    const database = await meantDb(target, name, pinned ? "protect" : "unprotect");

    await setWorktreeDbProtected(target.ctx.connector, target.naming, database, pinned);

    print(
      globals,
      io,
      { database, pinned },
      pinned
        ? `protected ${database}: nothing drops or replaces it until \`${sameBranch("unprotect", { named: name })}\``
        : `unprotected ${database}`
    );
  });
}
