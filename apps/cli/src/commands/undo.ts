/**
 * `branchkit undo`: take back the last merge, sync or promote of this branch, or of the one that is named. How each of those is
 * undone is in ./merge and ./promote; this module works out which one was the last.
 */
import { readDbMeta } from "@branchkit/core/db-meta";
import { isRefusalError, RefusalError } from "@branchkit/core/errors";

import { planPromoteUndo } from "../actions/promote";
import type { CliContext } from "../context";
import { type Globals, type Io, print } from "../io";
import { keptLines } from "../output/merge-lines";
import { formatAge, quoted } from "../output/text";
import { painter } from "../output/text-width";
import { findKept, findLast, refuseNothing, undoDone } from "./merge";
import { undoPromote } from "./promote";
import { isBaseName, namedBranchDb, ownDb, type Target, withTarget } from "./target";

/** The database of the branch whose last change to take back; null for the base, which is about every branch. */
async function branchToUndo(context: Target, name: string | undefined): Promise<string | null> {
  const { checkout } = context;

  if (name === undefined ? checkout.state === "primary" : await isBaseName(context, name)) {
    return null;
  }

  if (name === undefined || name === checkout.identity.branch) {
    return ownDb(context, "undo anything of");
  }

  const { dbName } = await namedBranchDb(context, name, {
    base: "",
    verb: "undo anything of. What an undo puts back goes when the branch's database does",
  });

  return dbName;
}

async function undoLast(globals: Globals, io: Io, context: Target, name: string | undefined): Promise<number> {
  const { ctx, naming } = context;
  const { baseDbName } = naming;
  const branch = await branchToUndo(context, name);
  const { found, kept } = await findLast(context, branch === null ? [baseDbName] : [baseDbName, branch], branch);
  const { promotedAt = "", promotedFrom } = await readDbMeta(ctx.connector, baseDbName);
  // The base remembers one merge. After an undo of that, an earlier one can still be there, which a promote from before it is not the way to.
  const last = found ?? (branch === null ? kept.find(({ into }) => into === baseDbName) : undefined);

  if (promotedFrom !== undefined && (branch === null || branch === promotedFrom) && (last?.mergedAt ?? "") < promotedAt) {
    await undoPromote(globals, io, context);

    return 0;
  }

  if (found === undefined) {
    const what = branch === null ? `no merge into ${baseDbName}, and no promote,` : `no merge, sync or promote of ${branch}`;

    return refuseNothing(`there is ${what} to undo`, kept);
  }

  return undoDone(globals, io, context, found);
}

/** The last promote, when that can be undone. */
async function promoteToUndo(context: CliContext): Promise<{ backup: string; from: string; promotedAt: string } | null> {
  try {
    const { backup } = await planPromoteUndo(context);
    const { promotedAt = "", promotedFrom = "" } = await readDbMeta(context.ctx.connector, context.naming.baseDbName);

    return { backup, from: promotedFrom, promotedAt };
  } catch (error) {
    if (isRefusalError(error)) {
      return null;
    }

    throw error;
  }
}

/** `undo --list`: what can be taken back, of the whole project. */
async function listUndos(globals: Globals, io: Io, context: CliContext): Promise<number> {
  const { baseDbName } = context.naming;
  const [merges, promote] = [await findKept(context), await promoteToUndo(context)];
  const now = Date.now();

  const promoted =
    promote === null
      ? []
      : [
          "",
          `The promote of ${promote.from} into ${baseDbName}, ${formatAge(promote.promotedAt, now)}, can be undone too: \`branchkit promote --undo\`.`,
        ];

  print(globals, io, { merges, promote }, [...keptLines(merges, now, painter(io.color)), ...promoted].join("\n"));

  return 0;
}

/** `undo [branch]`. Resolves to the exit code. */
export function runUndo(globals: Globals, io: Io, name: string | undefined, { list }: { list?: boolean }): Promise<number> {
  if (list && name !== undefined) {
    throw new RefusalError(`--list shows everything that can be undone: leave ${quoted(name)} out`, { code: "USAGE" });
  }

  return withTarget(globals, io, (context) => (list ? listUndos(globals, io, context) : undoLast(globals, io, context, name)));
}
