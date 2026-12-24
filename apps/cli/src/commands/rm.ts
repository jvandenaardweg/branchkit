/**
 * `branchkit rm`: drop this checkout's database.
 */
import { listCheckpoints } from "@branchkit/core/worktree-ops";

import { dropBranchDb } from "../actions/branch-db";
import { type Globals, type Io, print } from "../io";
import { askAbout, withTarget } from "./target";

/** `rm` — destructive: drop this worktree's database and its checkpoints. */
export function runRm(globals: Globals, io: Io): Promise<void> {
  return withTarget(globals, io, async (target) => {
    const { checkout, ctx, inPrimary, naming } = target;
    const { dbName } = checkout;
    const exists = checkout.state === "own";
    // Checkpoints can outlive their database (the desktop app drops only the database): those are still dropped.
    if (dbName === null || (!exists && (await listCheckpoints(ctx.connector, naming, dbName)).length === 0)) {
      const why =
        checkout.state === "primary"
          ? `the primary checkout works on the base database ${naming.baseDbName}, which is never dropped`
          : "this worktree has no database of its own";
      print(globals, io, { checkpoints: [], database: null, dropped: false }, `nothing to drop — ${why}`);
      return;
    }
    const ask = await askAbout(target, globals, io, [dbName]);
    if (!(await ask(`This DROPS database "${dbName}" and its checkpoints.`))) {
      return;
    }
    const checkpoints = await dropBranchDb(target, dbName);
    const gone = exists ? `dropped ${dbName}` : `dropped the checkpoints of ${dbName}, which was already gone`;
    print(
      globals,
      io,
      { checkpoints, database: dbName, dropped: exists },
      inPrimary ? `${gone}\n  this branch works on the base database ${naming.baseDbName} again` : gone
    );
  });
}
