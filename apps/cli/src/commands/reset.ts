/**
 * `branchkit reset`: a fresh clone in the place of the database of this checkout, or of the branch that is named.
 */
import { resetBranchDb } from "../actions/branch-db";
import { notInBase } from "../actions/lost-rows";
import { type Globals, type Io, print } from "../io";
import { askAbout, closingClients, onBranch, ownDb, reportMade, sayLost, warnLeftBehind } from "./target";

/** `reset` — destructive: replace this worktree's database with a fresh clone of the snapshot (`--fresh`: rebuilt in full first). */
export function runReset(globals: Globals, io: Io, name: string | undefined, opts: { fresh?: boolean }): Promise<void> {
  return onBranch(globals, io, name, async (target) => {
    // Without one there is nothing to replace, and creating it is `new`'s job: the user is asked first.
    const dbName = await ownDb(target, "reset");
    const ask = await askAbout(target, globals, io, [dbName]);

    await warnLeftBehind(target, io, dbName);
    await sayLost(globals, io, () => notInBase(target, dbName, target.worktreePath));

    if (!(await ask(`This REPLACES database "${dbName}" with a fresh clone — its current data is lost.`))) {
      return;
    }

    const result = await closingClients(target, dbName, io, () => resetBranchDb(target, dbName, target.worktreePath, opts));

    reportMade(target, result, io);
    print(globals, io, result, `${dbName} reset`);
  });
}
