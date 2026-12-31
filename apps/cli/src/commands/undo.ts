/**
 * `branchkit undo`: take back the last merge, sync or promote of this branch, or of the one that is named. How each of those is
 * undone is in ./merge and ./promote, and which one was the last in ../actions/undo.
 */
import { readDbMeta } from "@branchkit/core/db-meta";
import { isRefusalError, RefusalError } from "@branchkit/core/errors";
import { findBranchDb } from "@branchkit/node/checkout";

import { elsewhereError } from "../actions/branch-db";
import { planPromoteUndo } from "../actions/promote";
import { findKept, lastChange } from "../actions/undo";
import type { CliContext } from "../context";
import { type Globals, type Io, print } from "../io";
import { keptLines } from "../output/merge-lines";
import { formatAge, quoted } from "../output/text";
import { painter } from "../output/text-width";
import { undoMergeOrSync } from "./merge";
import { undoPromote } from "./promote";
import { isBaseName, noBranchDb, ownDb, type Target, withTarget } from "./target";

/** The database of the branch whose last change to take back; null for the base, which is about every branch. */
async function branchToUndo(context: Target, name: string | undefined): Promise<string | null> {
  const { checkout, ctx, mainWorktreeRoot, naming } = context;

  if (name === undefined ? checkout.state === "primary" : await isBaseName(context, name)) {
    return null;
  }

  if (name === undefined || name === checkout.identity.branch) {
    return ownDb(context, "undo anything of");
  }

  const { branches, dbName, exists, isElsewhere } = await findBranchDb(ctx, mainWorktreeRoot, name);

  if (exists && isElsewhere) {
    throw elsewhereError(dbName);
  }

  // Undoing a promote needs only the backup, not the database that was promoted.
  if (exists || dbName === (await readDbMeta(ctx.connector, naming.baseDbName)).promotedFrom) {
    return dbName;
  }

  throw noBranchDb(name, "undo anything of. What an undo of a merge puts back goes when the branch's database does", branches);
}

async function undoLast(globals: Globals, io: Io, context: Target, name: string | undefined): Promise<number> {
  const last = await lastChange(context, await branchToUndo(context, name));

  if (last !== "promote") {
    return undoMergeOrSync(globals, io, context, last);
  }

  await undoPromote(globals, io, context);

  return 0;
}

/** The last promote, when that can be undone. */
async function promoteToUndo(context: CliContext): Promise<{ backup: string; from: string; promotedAt: string } | null> {
  try {
    const { question: _, ...promote } = await planPromoteUndo(context);

    return promote;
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
  const [merges, promote] = await Promise.all([findKept(context), promoteToUndo(context)]);
  const now = Date.now();

  // With the option of `promote`: bare `undo` can be about a merge that came after it.
  const promoted =
    promote === null
      ? []
      : [
          "",
          `The promote of ${promote.from} into ${baseDbName}, ${formatAge(promote.promotedAt, now)}, can be undone too, with what was merged after it: \`branchkit promote --undo\`.`,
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
