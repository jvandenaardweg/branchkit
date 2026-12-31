/**
 * `branchkit rm`: drop the database of this checkout, or of the branch that is named.
 */
import { homedir } from "node:os";

import { readDbMeta } from "@branchkit/core/db-meta";
import { RefusalError } from "@branchkit/core/errors";
import { isMadeForBranch } from "@branchkit/core/worktree-link";
import { listCheckpoints, listWorktreeDbsWithMeta } from "@branchkit/core/worktree-ops";
import { findOtherUse } from "@branchkit/node/other-clones";

import { dropBranchDb } from "../actions/branch-db";
import { notInBase } from "../actions/lost-rows";
import type { CliContext } from "../context";
import { goneLines, otherSettings } from "../env-owner";
import { type Globals, type Io, print } from "../io";
import { escaped, otherUseText } from "../output/text";
import { askAbout, holderOf, onBranch, pointBack, sameBranch, sayLost, type Target, warnLeftBehind } from "./target";

/** What says yes to a drop that another clone notices too: `--yes` alone can be from someone who does not know of that clone. */
const FLAGS = "--yes --even-if-used";

/**
 * `rm` — destructive: drop the database of a worktree or branch, and its checkpoints. `evenIfUsed`: with `--yes` also one that
 * another clone still uses.
 */
export function runRm(globals: Globals, io: Io, name?: string, { evenIfUsed = false }: { evenIfUsed?: boolean } = {}): Promise<void> {
  /** The names of the checkpoints that went with it; null when nobody agreed. */
  const drop = async (
    context: CliContext,
    dbName: string,
    find: () => Promise<string | null>
  ): Promise<Awaited<ReturnType<typeof dropBranchDb>> | null> => {
    const ask = await askAbout(context, globals, io, [dbName]);
    const dbs = await listWorktreeDbsWithMeta(context.ctx.connector, context.naming);
    const used = otherUseText(dbName, await findOtherUse(context.mainWorktreeRoot, context.naming, dbs, dbName), homedir());

    if (used !== null && globals.yes && !evenIfUsed) {
      throw new RefusalError(`nothing is dropped: ${used}. Ask whether it can go there too, then pass ${FLAGS}`, {
        code: "USED_ELSEWHERE",
      });
    }

    await warnLeftBehind(context, io, dbName);
    await sayLost(globals, io, find);

    const question = `This DROPS database "${dbName}" and its checkpoints.${used === null ? "" : ` But ${used}.`}`;

    return (await ask(question, used === null ? undefined : FLAGS)) ? dropBranchDb(context, dbName) : null;
  };

  const dropHere = async (target: Target): Promise<void> => {
    const { checkout, ctx, inPrimary, naming } = target;
    const { dbName } = checkout;
    const exists = checkout.state === "own";

    // Checkpoints can outlive their database (the desktop app drops only the database): those are still dropped.
    if (dbName === null || (!exists && (await listCheckpoints(ctx.connector, naming, dbName)).length === 0)) {
      const why =
        checkout.state === "primary"
          ? `the primary checkout works on the base database ${naming.baseDbName}, which is never dropped`
          : `${holderOf(target)} has no database of its own`;

      print(globals, io, { checkpoints: [], database: null, dropped: false }, `nothing to drop — ${why}`);

      return;
    }

    const checkpoints = await drop(target, dbName, async () => (exists ? notInBase(target, dbName, target.worktreePath) : null));

    if (checkpoints === null) {
      return;
    }

    // The primary checkout goes back to the base, and its env files with it. What a worktree uses next is still to be chosen.
    const settings = inPrimary ? [] : (await otherSettings(target, naming.baseDbName)).settings;

    for (const line of goneLines(settings, dbName)) {
      const back = pointBack(naming.baseDbName, naming.baseDbName, target);

      io.err(escaped(`warning: ${line}. ${back}, \`${sameBranch("new", target)}\` makes a new copy`));
    }

    const gone = exists ? `dropped ${dbName}` : `dropped the checkpoints of ${dbName}, which was already gone`;

    print(
      globals,
      io,
      { checkpoints, database: dbName, dropped: exists },
      inPrimary ? `${gone}\n  ${name ?? "this branch"} works on the base database ${naming.baseDbName} again` : gone
    );
  };

  // Nothing leads to the database of a branch that is checked out nowhere.
  const onDb = async (context: CliContext, dbName: string): Promise<void> => {
    // By its own name anything can be named that is called like a branch's.
    if (!isMadeForBranch({ meta: await readDbMeta(context.ctx.connector, dbName), name: dbName })) {
      throw new RefusalError(`refusing to drop ${dbName}: nothing records that Branchkit made it, so it can hold something of yours`, {
        code: "NOT_A_BRANCH_DATABASE",
      });
    }

    const checkpoints = await drop(context, dbName, () => notInBase(context, dbName, null));

    if (checkpoints !== null) {
      print(globals, io, { checkpoints, database: dbName, dropped: true }, `dropped ${dbName}`);
    }
  };

  return onBranch(globals, io, name, dropHere, { elsewhere: true, onDb });
}
