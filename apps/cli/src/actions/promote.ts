/**
 * Putting a branch's database in the place of the base: what it changes and whether that is allowed, and doing it. For
 * the command and the interactive view alike, which show the plan in their own way and ask.
 */
import { readDbMeta, readDbMetas } from "@branchkit/core/db-meta";
import { messageOf, RefusalError } from "@branchkit/core/errors";
import type { OnEvent } from "@branchkit/core/pg-ports";
import {
  assertBaseCanBeBackup,
  assertPromoteSafe,
  promoteWorktreeDb,
  restoreBackupDb,
  type WorktreeOpsContext,
} from "@branchkit/core/worktree-ops";
import { mergesIn } from "@branchkit/node/merge/write";
import { promoteRequest } from "@branchkit/node/origin-migrations";

import { type CliContext, migrationsProblem } from "../context";
import { type BranchDiff, compareWithBase } from "../diff";
import { migrationFolders } from "../migration-folders";
import { TOOL_NAMES } from "../migration-tools";
import { escapedLines, formatAge, plural } from "../output/text";
import { assertStillOn } from "./branch-db";

/** A promote the guard allows, and what to show before asking for it. */
interface PromotePlan {
  /** Null when the comparison failed; `notes` then says so. */
  diff: BranchDiff | null;
  /** What the user has to know beyond the comparison. */
  notes: string[];
  question: string;
}

/** Refuses in a repo with several migration folders, or without the one it names: the guard goes by one, and would let through what is not merged in another. */
async function assertAllChecked(context: CliContext, worktreePath: string, source: string): Promise<void> {
  const problem = migrationsProblem(context.migration, context.settings.main);

  if (problem !== null) {
    throw new RefusalError(`refusing to promote: ${problem}`, { code: "BAD_PROJECT_FILE" });
  }

  const folders = await migrationFolders(context, worktreePath, [context.naming.baseDbName, source]);

  if (folders === null || folders.unchecked.length === 0) {
    return;
  }

  const { baseDbName } = context.naming;

  throw new RefusalError(
    [
      "refusing to promote: this repo has several migration folders, and a promote can check only one",
      `  checked:      ${folders.checked}`,
      ...folders.unchecked.map((folder) => `  not checked:  ${folder}`),
      `Instead, merge the branch's code, run its migrations on ${baseDbName}, and bring its rows over with \`branchkit merge\` on the branch`,
    ].join("\n"),
    { code: "MIGRATIONS_UNCHECKED" }
  );
}

/**
 * Judge a promote of `source`, the database of the worktree at `worktreePath`, as the desktop app does, and
 * compare it with the base. Throws core's refusal when it is not allowed: before the comparison, which reads
 * every table of both.
 */
export async function planPromote(
  context: CliContext,
  source: string,
  worktreePath: string,
  opts: { signal?: AbortSignal } = {}
): Promise<PromotePlan> {
  const { ctx, mainWorktreeRoot, naming } = context;

  await assertAllChecked(context, worktreePath, source);
  await assertPromoteSafe(ctx, await promoteRequest(ctx.migrations, mainWorktreeRoot, { source, worktreePath }));
  await assertBaseCanBeBackup(ctx, "promote");
  const notes: string[] = [];

  // Advisory: the backup keeps every row, so a comparison that fails is no reason not to go on.
  const compared = await compareWithBase(context, source, worktreePath, { signal: opts.signal }).catch((error: unknown) => {
    const why = messageOf(error);

    notes.push(`warning: could not compare ${source} with ${naming.baseDbName}, so what is lost is not known: ${escapedLines(why)}`);

    return null;
  });

  if (!ctx.migrations.guardsPromote) {
    notes.push(`warning: no ${TOOL_NAMES} migrations found, so nothing checks that its schema fits the main checkout`);
  }

  const question = `This REPLACES ${naming.baseDbName} with a copy of ${source} and disconnects its clients. ${naming.baseDbName} is backed up first.`;

  return { diff: compared?.diff ?? null, notes, question };
}

/**
 * Run `fn`, which replaces the base and then the snapshot. Ctrl+c or a kill no longer ends it once it does: the snapshot
 * would keep the old data, unnoticed. A second one does.
 */
async function finishing<T>(ctx: WorktreeOpsContext, what: string, fn: (ctx: WorktreeOpsContext) => Promise<T>): Promise<T> {
  const hold = (): void =>
    ctx.onEvent({
      data: `note: finishing the ${what} first — press ctrl+c again to quit anyway, with the base and its snapshot out of step`,
      type: "log",
    });

  const onEvent: OnEvent = (event) => {
    if (event.type === "step:start" && event.step === "replace-base") {
      process.once("SIGINT", hold).once("SIGTERM", hold);
    }

    ctx.onEvent(event);
  };

  try {
    return await fn({ ...ctx, onEvent });
  } finally {
    process.off("SIGINT", hold).off("SIGTERM", hold);
  }
}

/**
 * Replace the base (and the snapshot) with a copy of `source`, the database of the worktree at `worktreePath`. Returns the
 * name of the backup of the base, if one was made.
 */
export async function promoteBranchDb(context: CliContext, source: string, worktreePath: string): Promise<string | null> {
  const { ctx, mainWorktreeRoot } = context;

  await assertStillOn(context, worktreePath, source);

  return finishing(ctx, "promote", async (held) =>
    promoteWorktreeDb(held, await promoteRequest(ctx.migrations, mainWorktreeRoot, { source, worktreePath }))
  );
}

/**
 * The backup that undoing a promote puts back, and the question to ask first: what the base was before the last promote. It goes
 * by what the base says of itself: the newest backup can be of another moment, and one that is back already is not undone again.
 */
export async function planPromoteUndo(
  context: CliContext
): Promise<{ backup: string; from: string; promotedAt: string; question: string }> {
  const { ctx, naming } = context;
  const { baseDbName } = naming;
  const base = await readDbMeta(ctx.connector, baseDbName);
  const { oldBase, promotedAt = "", promotedFrom, restoredAt = "", restoredFrom } = base;

  const age = (at: string): string => formatAge(at, Date.now());

  if (promotedFrom === undefined) {
    const since = restoredFrom === undefined ? "" : `: ${restoredFrom} was put back ${age(restoredAt)}`;

    throw new RefusalError(`there is no promote to undo in ${baseDbName}${since}`, { code: "NOTHING_TO_UNDO" });
  }

  const promote = `the promote of ${promotedFrom}, ${age(promotedAt)}`;

  if (oldBase === undefined) {
    throw new RefusalError(
      `it is not on record what ${baseDbName} was before ${promote}: there was none, or an earlier Branchkit did it. In \`branchkit\` you can select a backup and put that back`,
      { code: "NOTHING_TO_UNDO" }
    );
  }

  if (!(await readDbMetas(ctx.connector, [oldBase])).has(oldBase)) {
    throw new RefusalError(`${oldBase}, which is ${baseDbName} from before ${promote}, is gone`, { code: "UNDO_LOST" });
  }

  await assertBaseCanBeBackup(ctx, "restore");
  // A promote starts the record of the base anew, so these came after it.
  const merges = mergesIn(base).length;

  const since =
    merges === 0
      ? ""
      : ` ${plural(merges, "merge")} into ${baseDbName} came after it: what ${merges === 1 ? "that" : "those"} brought is then only in that backup.`;

  const question = `This REPLACES ${baseDbName} with ${oldBase}, which it was before ${promote}, and disconnects its clients. ${baseDbName} as it is now is backed up first.${since}`;

  return { backup: oldBase, from: promotedFrom, promotedAt, question };
}

/** Replace the base (and the snapshot) with a copy of `backup`. Returns the name of the backup of what the base was until now. */
export const restoreBackup = ({ ctx, mainWorktreeRoot }: CliContext, backup: string): Promise<string | null> =>
  finishing(ctx, "restore", (held) => restoreBackupDb(held, backup, mainWorktreeRoot));
