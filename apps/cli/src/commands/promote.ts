/**
 * `branchkit promote`: the database of this checkout, or of the branch that is named, in the place of the base.
 */
import { RefusalError } from "@branchkit/core/errors";

import { planPromote, promoteBranchDb } from "../actions/promote";
import { type Globals, type Io, print } from "../io";
import { lostDataLine, overviewLines } from "../output/diff-lines";
import { askAbout, closingClients, onBranch, ownDb } from "./target";

/**
 * `promote` — destructive: replace the base (and the snapshot) with a copy of this worktree's database.
 * Core refuses it while the migrations are not in line with the main checkout, and backs the base up first.
 * What it would lose is shown before it asks, and also when there is nobody to ask: an agent then has it to pass on.
 */
export function runPromote(globals: Globals, io: Io, name?: string): Promise<void> {
  return onBranch(globals, io, name, async (target) => {
    const dbName = await ownDb(target, "promote");
    const issue = target.toolsIssue();
    if (issue !== null) {
      throw new RefusalError(issue.message, { code: "NO_PG_TOOLS" });
    }
    const { naming, worktreePath } = target;
    // Before the comparison: that is what the answer goes by.
    const ask = await askAbout(target, globals, io, [dbName]);
    const { diff, notes, question } = await planPromote(target, dbName, worktreePath);
    const shown = diff === null ? [] : [...overviewLines(diff, io.color, io.columns), "", lostDataLine(diff, io.color)];
    for (const line of [...shown, ...notes]) {
      io.err(line);
    }
    if (!(await ask(question))) {
      return;
    }
    const backup = await closingClients(target, naming.baseDbName, io, () => promoteBranchDb(target, dbName, worktreePath));
    const human = [
      `promoted ${dbName} into ${naming.baseDbName}`,
      ...(backup === null
        ? []
        : [`  the old ${naming.baseDbName} is kept as ${backup}`, "  To go back to it: run `branchkit`, select that backup and press r"]),
    ];
    print(globals, io, { backup, base: naming.baseDbName, database: dbName, diff }, human.join("\n"));
  });
}
