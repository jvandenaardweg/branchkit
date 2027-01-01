/**
 * `branchkit rm`: drop the database of this checkout, or of the branch that is named.
 */
import { readDbMeta } from "@branchkit/core/db-meta";
import { RefusalError } from "@branchkit/core/errors";
import { isMadeForBranch } from "@branchkit/core/worktree-link";
import { listCheckpoints } from "@branchkit/core/worktree-ops";

import { dropBranchDb } from "../actions/branch-db";
import { notInBase } from "../actions/lost-rows";
import type { CliContext } from "../context";
import { goneLines, otherSettings } from "../env-owner";
import { type Globals, type Io, print } from "../io";
import { escaped } from "../output/text";
import { askAbout, holderOf, onBranch, pointBack, sameBranch, sayLost, type Target, usedElsewhere, warnLeftBehind } from "./target";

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
    const { also, flags } = await usedElsewhere(context, dbName, globals.yes === true && !evenIfUsed, "dropped");

    await warnLeftBehind(context, io, dbName);
    await sayLost(globals, io, find);

    return (await ask(`This DROPS database "${dbName}" and its checkpoints.${also}`, flags)) ? dropBranchDb(context, dbName) : null;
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
