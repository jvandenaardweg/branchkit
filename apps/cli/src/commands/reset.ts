/**
 * `branchkit reset`: a fresh clone in the place of this checkout's database.
 */
import { resetBranchDb } from "../actions/branch-db";
import { type Globals, type Io, print } from "../io";
import { askAbout, closingClients, ownDb, reportMade, warnLeftBehind, withTarget } from "./target";

/** `reset` — destructive: replace this worktree's database with a fresh clone of the snapshot (`--fresh`: rebuilt in full first). */
export function runReset(globals: Globals, io: Io, opts: { fresh?: boolean } = {}): Promise<void> {
  return withTarget(globals, io, async (target) => {
    // Without one there is nothing to replace, and creating it is `new`'s job: the user is asked first.
    const dbName = await ownDb(target, "reset");
    const ask = await askAbout(target, globals, io, [dbName]);
    await warnLeftBehind(target, io, dbName);
    if (!(await ask(`This REPLACES database "${dbName}" with a fresh clone — its current data is lost.`))) {
      return;
    }
    const result = await closingClients(target, dbName, io, () => resetBranchDb(target, dbName, target.worktreePath, opts));
    reportMade(target, result, io);
    print(globals, io, result, `${dbName} reset`);
  });
}
