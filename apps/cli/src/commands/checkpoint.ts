/**
 * `branchkit checkpoint`: save points of this checkout's database.
 */
import { RefusalError } from "@branchkit/core/errors";
import { type NamingConfig, slugifyCheckpointName } from "@branchkit/core/worktree-naming";
import { dropCheckpoint, existingCheckpoint, listCheckpoints, restoreCheckpoint, saveCheckpoint } from "@branchkit/core/worktree-ops";

import { notInCheckpoint } from "../actions/lost-rows";
import type { CliContext } from "../context";
import { type Globals, type Io, print } from "../io";
import { formatAge } from "../output/text";
import { table } from "../output/text-width";
import { askAbout, closingClients, holderOf, onBranch, ownDb, sayLost, type Target, withTarget } from "./target";

const noCheckpoints = ({ baseDbName }: NamingConfig): string =>
  `the primary checkout works on the base database ${baseDbName}, which has no checkpoints — they belong to a branch's own database`;

/** The database whose checkpoints this is about. It need not exist: they can outlive it, as the desktop app drops only the database. */
function checkpointedDb({ checkout, naming }: Target): string {
  if (checkout.state === "primary") {
    throw new RefusalError(noCheckpoints(naming), { code: "PRIMARY_CHECKOUT" });
  }

  if (checkout.dbName === null) {
    throw checkout.refusal;
  }

  return checkout.dbName;
}

/** `checkpoint save <name>` — save point of this worktree's database (briefly disconnects its clients). */
export function runCheckpointSave(globals: Globals, io: Io, name: string): Promise<void> {
  return withTarget(globals, io, async (target) => {
    checkpointedDb(target);
    const dbName = await ownDb(target, "checkpoint");

    await closingClients(target, dbName, io, () => saveCheckpoint(target.ctx, dbName, name));
    const checkpoint = slugifyCheckpointName(name);

    print(globals, io, { checkpoint, database: dbName }, `saved checkpoint "${checkpoint}" of ${dbName}`);
  });
}

/** `checkpoint restore <name>` — destructive: roll this worktree's database back, in place. */
export function runCheckpointRestore(globals: Globals, io: Io, name: string): Promise<void> {
  return withTarget(globals, io, async (target) => {
    const dbName = checkpointedDb(target);
    const checkpoint = slugifyCheckpointName(name);
    const prompt = `This ROLLS BACK database "${dbName}" to checkpoint "${checkpoint}" — everything written since is lost.`;
    const checkpointDb = await existingCheckpoint(target.ctx, dbName, name);
    const ask = await askAbout(target, globals, io, [dbName, checkpointDb]);

    await sayLost(globals, io, () => notInCheckpoint(target, dbName, checkpointDb, checkpoint));

    if (!(await ask(prompt))) {
      return;
    }

    await closingClients(target, dbName, io, () => restoreCheckpoint(target.ctx, dbName, name));
    print(globals, io, { checkpoint, database: dbName }, `restored ${dbName} to checkpoint "${checkpoint}"`);
  });
}

/** `checkpoint ls` — the checkpoints of this worktree's database, or of that of the branch `name`. */
export function runCheckpointLs(globals: Globals, io: Io, name?: string): Promise<void> {
  /** `isThere`: `dbName` is a database, and not only the name that one would get. */
  const show = async ({ ctx, naming }: CliContext, dbName: string | null, isThere: boolean, none: string): Promise<void> => {
    const checkpoints = dbName === null ? [] : await listCheckpoints(ctx.connector, naming, dbName);
    const rows = checkpoints.map((c) => [c.name, c.savedAt ? formatAge(c.savedAt, Date.now()) : "-"]);
    const human = rows.length > 0 ? table([["NAME", "SAVED"], ...rows]) : none;
    const database = isThere || checkpoints.length > 0 ? dbName : null;

    print(globals, io, { checkpoints: checkpoints.map((c) => ({ name: c.name, savedAt: c.savedAt })), database }, human);
  };

  return onBranch(
    globals,
    io,
    name,
    (target) => {
      const { dbName, state } = target.checkout;

      const none =
        state === "primary"
          ? noCheckpoints(target.naming)
          : `no checkpoints of ${dbName ?? `${holderOf(target)}, which has no database of its own`}`;

      return show(target, dbName, state === "own", none);
    },
    { onDb: (context, dbName) => show(context, dbName, true, `no checkpoints of ${dbName}`) }
  );
}

/** `checkpoint rm <name>` — destructive: drop one checkpoint. */
export function runCheckpointRm(globals: Globals, io: Io, name: string): Promise<void> {
  return withTarget(globals, io, async (target) => {
    const dbName = checkpointedDb(target);
    const checkpoint = slugifyCheckpointName(name);
    const ask = await askAbout(target, globals, io, [await existingCheckpoint(target.ctx, dbName, name)]);

    if (!(await ask(`This DROPS checkpoint "${checkpoint}" of "${dbName}".`))) {
      return;
    }

    await dropCheckpoint(target.ctx, dbName, name);
    print(globals, io, { checkpoint, database: dbName }, `dropped checkpoint "${checkpoint}" of ${dbName}`);
  });
}
