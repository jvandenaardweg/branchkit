/**
 * `branchkit protect` and `branchkit unprotect`: keep a branch's database from being dropped or replaced.
 */
import { RefusalError } from "@branchkit/core/errors";
import { setWorktreeDbProtected } from "@branchkit/core/worktree-ops";
import { findBranchDb } from "@branchkit/node/checkout";

import { type Globals, type Io, print } from "../io";
import { quoted } from "../output/text";
import { isBaseName, ownDb, type Target, withTarget } from "./target";

/** The database of the branch `name`, or without one that of this checkout. A branch needs no folder for this. */
async function meantDb(target: Target, name: string | undefined, verb: string): Promise<string> {
  if (name === undefined) {
    return ownDb(target, verb);
  }
  if (await isBaseName(target, name)) {
    throw new RefusalError(`${target.naming.baseDbName} is the base: only the database of a branch can be protected`, {
      code: "NOT_A_BRANCH_DATABASE",
    });
  }
  const { branches, dbName, exists } = await findBranchDb(target.ctx, target.mainWorktreeRoot, name);
  if (!exists) {
    const others = branches.length > 0 ? `. Branches that have one: ${branches.join(", ")}` : "";
    throw new RefusalError(`branch "${name}" has no database to ${verb}${others}`, { code: "NO_DATABASE" });
  }
  return dbName;
}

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
        ? `protected ${database}: nothing drops or replaces it until \`branchkit unprotect${name === undefined ? "" : ` ${quoted(name)}`}\``
        : `unprotected ${database}`
    );
  });
}
