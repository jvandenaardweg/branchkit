/**
 * `branchkit reset`: a fresh clone in the place of the database of this checkout, or of the branch that is named.
 */
import { resetBranchDb } from "../actions/branch-db";
import { notInBase } from "../actions/lost-rows";
import { type Globals, type Io, print } from "../io";
import { copyOfText } from "../output/text";
import { askAbout, closingClients, onBranch, ownDb, reportMade, sayLost, usedElsewhere, warnLeftBehind } from "./target";

/**
 * `reset` — destructive: replace this worktree's database with a fresh clone of the snapshot (`--fresh`: rebuilt in full first).
 * `evenIfUsed`: with `--yes` also one that another clone still uses.
 */
export function runReset(
  globals: Globals,
  io: Io,
  name: string | undefined,
  { evenIfUsed = false, fresh }: { evenIfUsed?: boolean; fresh?: boolean }
): Promise<void> {
  return onBranch(globals, io, name, async (target) => {
    // Without one there is nothing to replace, and creating it is `new`'s job: the user is asked first.
    const dbName = await ownDb(target, "reset");
    const ask = await askAbout(target, globals, io, [dbName]);
    const { also, flags } = await usedElsewhere(target, dbName, globals.yes === true && !evenIfUsed, "replaced");

    await warnLeftBehind(target, io, dbName);
    await sayLost(globals, io, () => notInBase(target, dbName, target.worktreePath));

    if (!(await ask(`This REPLACES database "${dbName}" with a fresh clone — its current data is lost.${also}`, flags))) {
      return;
    }

    const result = await closingClients(target, dbName, io, () => resetBranchDb(target, dbName, target.worktreePath, { fresh }));

    reportMade(target, result, io);
    const copy = copyOfText(target.naming.baseDbName, result.snapshot?.snapshotAt, Date.now());

    print(globals, io, result, `reset ${dbName}\n  ${copy}`);
  });
}
