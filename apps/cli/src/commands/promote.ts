/**
 * `branchkit promote`: this checkout's database in the place of the base.
 */
import { RefusalError } from "@branchkit/core/errors";

import { planPromote, promoteBranchDb } from "../actions/promote";
import { confirmed, type Globals, type Io, print } from "../io";
import { lostDataLine, overviewLines } from "../output/diff-lines";
import { ownDb, withTarget } from "./target";

/**
 * `promote` — destructive: replace the base (and the snapshot) with a copy of this worktree's database.
 * Core refuses it while the migrations are not in line with the main checkout, and backs the base up first.
 * What it would lose is shown before it asks, and also when there is nobody to ask: an agent then has it to pass on.
 */
export function runPromote(globals: Globals, io: Io): Promise<void> {
  return withTarget(globals, io, async (target) => {
    const dbName = await ownDb(target, "promote");
    const issue = target.toolsIssue();
    if (issue !== null) {
      throw new RefusalError(issue.message);
    }
    const { naming, worktreePath } = target;
    const { diff, notes, question } = await planPromote(target, dbName, worktreePath);
    const shown = diff === null ? [] : [...overviewLines(diff, io.color, io.columns), "", lostDataLine(diff, io.color)];
    for (const line of [...shown, ...notes]) {
      io.err(line);
    }
    if (!(await confirmed(globals, io, question))) {
      return;
    }
    const backup = await promoteBranchDb(target, dbName, worktreePath);
    const human = [
      `promoted ${dbName} into ${naming.baseDbName}`,
      ...(backup === null
        ? []
        : [`  the old ${naming.baseDbName} is kept as ${backup}`, "  To go back to it: run `branchkit`, select that backup and press r"]),
    ];
    print(globals, io, { backup, base: naming.baseDbName, diff, promoted: dbName }, human.join("\n"));
  });
}
