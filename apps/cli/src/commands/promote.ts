/**
 * `branchkit promote`: the database of this checkout, or of the branch that is named, in the place of the base. And back again.
 */
import { RefusalError } from "@branchkit/core/errors";

import { planPromote, planPromoteUndo, promoteBranchDb, undoPromote } from "../actions/promote";
import { locateRepo, withContext } from "../context";
import { folderOf, type Globals, type Io, print, progress } from "../io";
import { lostDataLine, overviewLines } from "../output/diff-lines";
import { quoted } from "../output/text";
import { askAbout, closingClients, onBranch, ownDb } from "./target";

/** `promote --undo` — destructive: put the base back that the last promote replaced. That is backed up first as well. */
async function runUndo(globals: Globals, io: Io): Promise<void> {
  const place = await locateRepo(folderOf(globals));
  return withContext({ ...globals, place }, progress(io), async (context) => {
    const { baseDbName } = context.naming;
    const { backup, question } = await planPromoteUndo(context);
    const ask = await askAbout(context, globals, io, [baseDbName, backup]);
    if (!(await ask(question))) {
      return;
    }
    const kept = await closingClients(context, baseDbName, io, () => undoPromote(context, backup));
    const human = [
      `put ${backup} back as ${baseDbName}`,
      `  what ${baseDbName} was until now is kept as ${kept}`,
      "  In `branchkit` you can put that one back too, or drop it",
    ];
    print(globals, io, { backup: kept, base: baseDbName, restored: backup, undone: true }, human.join("\n"));
  });
}

/**
 * `promote` — destructive: replace the base (and the snapshot) with a copy of this worktree's database.
 * Core refuses it while the migrations are not in line with the main checkout, and backs the base up first.
 * What it would lose is shown before it asks, and also when there is nobody to ask: an agent then has it to pass on.
 */
export async function runPromote(globals: Globals, io: Io, name?: string, opts: { undo?: boolean } = {}): Promise<void> {
  if (opts.undo) {
    if (name !== undefined) {
      throw new RefusalError(`--undo is about the last promote, of whichever branch: leave ${quoted(name)} out`, { code: "USAGE" });
    }
    return runUndo(globals, io);
  }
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
      ...(backup === null ? [] : [`  the old ${naming.baseDbName} is kept as ${backup}`, "  To go back to it: branchkit promote --undo"]),
    ];
    print(globals, io, { backup, base: naming.baseDbName, database: dbName, diff }, human.join("\n"));
  });
}
