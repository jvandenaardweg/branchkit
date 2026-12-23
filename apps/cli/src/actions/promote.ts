/**
 * Putting a branch's database in the place of the base: what it changes and whether that is allowed, and doing it. For
 * the command and the interactive view alike, which show the plan in their own way and ask.
 */
import type { OnEvent } from "@branchkit/core/pg-ports";
import { assertBaseCanBeBackup, assertPromoteSafe, type PromoteRequest, promoteWorktreeDb } from "@branchkit/core/worktree-ops";
import { resolveOriginMigrations } from "@branchkit/node/origin-migrations";

import type { CliContext } from "../context";
import { type BranchDiff, compareWithBase } from "../diff";
import { assertStillOn } from "./branch-db";

/** The promote of `source`, the database of the worktree at `worktreePath`, with what its guard needs to judge it. */
async function promoteRequest(context: CliContext, source: string, worktreePath: string): Promise<PromoteRequest> {
  const { mainWorktreeRoot } = context;
  const origin = await resolveOriginMigrations(context.ctx.migrations, mainWorktreeRoot);
  return {
    defaultBranch: origin.defaultBranch,
    mainBranch: origin.mainBranch,
    mainWorktreePath: mainWorktreeRoot,
    originMigrations: origin.migrations,
    source,
    worktreePath,
  };
}

/** A promote the guard allows, and what to show before asking for it. */
export interface PromotePlan {
  /** Null when the comparison failed; `notes` then says so. */
  diff: BranchDiff | null;
  /** What the user has to know beyond the comparison. */
  notes: string[];
  question: string;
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
  const { ctx, naming } = context;
  await assertPromoteSafe(ctx, await promoteRequest(context, source, worktreePath));
  await assertBaseCanBeBackup(ctx, "promote");
  const notes: string[] = [];
  // Advisory: the backup keeps every row, so a comparison that fails is no reason not to go on.
  const compared = await compareWithBase(context, source, worktreePath, { signal: opts.signal }).catch((error: unknown) => {
    const why = error instanceof Error ? error.message : String(error);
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
  const { ctx } = context;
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
    return await promoteWorktreeDb({ ...ctx, onEvent }, await promoteRequest(context, source, worktreePath));
  } finally {
    process.off("SIGINT", hold).off("SIGTERM", hold);
  }
}
