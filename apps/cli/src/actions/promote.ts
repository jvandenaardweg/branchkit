/**
 * Putting a branch's database in the place of the base: what it changes and whether that is allowed, and doing it. For
 * the command and the interactive view alike, which show the plan in their own way and ask.
 */
import { messageOf, RefusalError } from "@branchkit/core/errors";
import type { OnEvent } from "@branchkit/core/pg-ports";
import { assertBaseCanBeBackup, assertPromoteSafe, promoteWorktreeDb } from "@branchkit/core/worktree-ops";
import { promoteRequest } from "@branchkit/node/origin-migrations";

import { type CliContext, migrationsProblem } from "../context";
import { type BranchDiff, compareWithBase } from "../diff";
import { migrationFolders } from "../migration-folders";
import { assertStillOn } from "./branch-db";

/** A promote the guard allows, and what to show before asking for it. */
export interface PromotePlan {
  /** Null when the comparison failed; `notes` then says so. */
  diff: BranchDiff | null;
  /** What the user has to know beyond the comparison. */
  notes: string[];
  question: string;
}

/** Refuses in a repo with several migration folders, or without the one it names: the guard goes by one, and would let through what is not merged in another. */
async function assertAllChecked(context: CliContext, worktreePath: string): Promise<void> {
  const problem = migrationsProblem(context.migration, context.settings.main);
  if (problem !== null) {
    throw new RefusalError(`refusing to promote: ${problem}`, { code: "BAD_PROJECT_FILE" });
  }
  const folders = await migrationFolders(context, worktreePath);
  if (folders === null || folders.unchecked.length === 0) {
    return;
  }
  const { baseDbName } = context.naming;
  throw new RefusalError(
    [
      "refusing to promote: this repo has several migration folders, and Branchkit can check only one",
      `  checked:      ${folders.checked}`,
      ...folders.unchecked.map((folder) => `  not checked:  ${folder}`),
      `Instead, merge the branch's code, run its migrations on ${baseDbName}, and bring its rows over with \`branchkit merge <branch>\` in ${context.mainWorktreeRoot}`,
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
  await assertAllChecked(context, worktreePath);
  await assertPromoteSafe(ctx, await promoteRequest(ctx.migrations, mainWorktreeRoot, { source, worktreePath }));
  await assertBaseCanBeBackup(ctx, "promote");
  const notes: string[] = [];
  // Advisory: the backup keeps every row, so a comparison that fails is no reason not to go on.
  const compared = await compareWithBase(context, source, worktreePath, { signal: opts.signal }).catch((error: unknown) => {
    const why = messageOf(error);
    notes.push(`warning: could not compare ${source} with ${naming.baseDbName}, so what is lost is not known: ${why}`);
    return null;
  });
  if (!ctx.migrations.guardsPromote) {
    notes.push("warning: no Prisma or Drizzle migrations found, so nothing checks that its schema fits the main checkout");
  }
  const question = `This REPLACES ${naming.baseDbName} with a copy of ${source} and disconnects its clients. ${naming.baseDbName} is backed up first.`;
  return { diff: compared?.diff ?? null, notes, question };
}

/**
 * Replace the base (and the snapshot) with a copy of `source`, the database of the worktree at `worktreePath`. Returns the
 * name of the backup of the base, if one was made. Ctrl+c or a kill no longer ends it once it replaces the base: the
 * snapshot would keep the old data, unnoticed. A second one does.
 */
export async function promoteBranchDb(context: CliContext, source: string, worktreePath: string): Promise<string | null> {
  const { ctx, mainWorktreeRoot } = context;
  await assertStillOn(context, worktreePath, source);
  const hold = (): void =>
    ctx.onEvent({
      data: "note: finishing the promote first — press ctrl+c again to quit anyway, with the base and its snapshot out of step",
      type: "log",
    });
  const onEvent: OnEvent = (event) => {
    if (event.type === "step:start" && event.step === "replace-base") {
      process.once("SIGINT", hold).once("SIGTERM", hold);
    }
    ctx.onEvent(event);
  };
  try {
    const request = await promoteRequest(ctx.migrations, mainWorktreeRoot, { source, worktreePath });
    return await promoteWorktreeDb({ ...ctx, onEvent }, request);
  } finally {
    process.off("SIGINT", hold).off("SIGTERM", hold);
  }
}
