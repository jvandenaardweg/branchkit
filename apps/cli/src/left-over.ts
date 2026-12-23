/**
 * Which branch databases are left over, and why nobody can say it of the others that no worktree here uses. Core's
 * `judgeOrphans` decides; this reads what it needs, for `prune`, `tree` and the interactive view alike.
 */
import { homedir } from "node:os";

import type { LocalBranches } from "@branchkit/core/branch-id";
import { messageOf } from "@branchkit/core/errors";
import { judgeOrphans, type SkippedDb, type SkipReason } from "@branchkit/core/orphans";
import type { DbWithMeta } from "@branchkit/core/worktree-link";
import { listLocalBranches } from "@branchkit/node/worktree-link";
import { listWorktreeRecords, worktreeStillAt } from "@branchkit/node/worktree-records";

import type { CliContext } from "./context";
import { type Doubt, tilde } from "./tree";

/** Why a database is left alone, and what to do about it where there is something. */
export function skipMessage(reason: Exclude<SkipReason, "in-use">, detail: string | null, home: string): string {
  const where = tilde(detail ?? "", home);
  return {
    absent: `its worktree ${where} is locked, and its folder is not there now`,
    clone: detail === null ? "another clone of the repo may use it too" : `made for a worktree of another clone: ${where}`,
    older: "nothing records which clone it was made in, as with an older Branchkit",
    pinned: "pinned",
    primary: `the main checkout is on its branch: ${where}`,
    project: `belongs to another project, whose base is ${where}`,
    unlinked: "nothing records which worktree it was made for",
    unpruned: `the folder of its worktree is gone, but git still lists it: ${where}. If you deleted it, run \`git worktree prune\` first`,
    unreadable: `git can't read what is in the folder of its worktree: ${where}`,
  }[reason];
}

/** Judge `dbs`, which must be read before this is called: one that is made meanwhile then has its worktree too. Throws when git can't say. */
export async function judgeBranchDbs(
  context: CliContext,
  dbs: DbWithMeta[],
  connected: ReadonlySet<string>
): Promise<{ localBranches: LocalBranches; orphans: DbWithMeta[]; skipped: SkippedDb[] }> {
  const [{ repo, worktrees }, localBranches] = await Promise.all([
    listWorktreeRecords(context.mainWorktreeRoot),
    listLocalBranches(context.mainWorktreeRoot),
  ]);
  if (localBranches === undefined) {
    throw new Error(`git can't list the branches of ${context.mainWorktreeRoot}`);
  }
  const tokens = new Set(worktrees.map((worktree) => worktree.token));
  const folders = new Map<string, "clone" | "unreadable">();
  for (const { meta, name } of dbs) {
    const { worktreePath, worktreeRepo, worktreeToken } = meta;
    // One of another clone is left alone whatever is there.
    if (worktreePath !== undefined && worktreeToken !== undefined && worktreeRepo === repo && !tokens.has(worktreeToken)) {
      const still = await worktreeStillAt(worktreePath, worktreeToken);
      if (still !== null) {
        folders.set(name, still);
      }
    }
  }
  return { localBranches, ...judgeOrphans({ connected, dbs, folders, localBranches, naming: context.naming, repo, worktrees }) };
}

/**
 * The databases no worktree here uses, for a listing: null for one whose worktree or branch is gone for certain, else
 * why that can't be said. When git can't say anything, that goes for all of them.
 */
export async function leftOverDbs(context: CliContext, dbs: DbWithMeta[]): Promise<Map<string, Doubt | null>> {
  try {
    const { orphans, skipped } = await judgeBranchDbs(context, dbs, new Set());
    return new Map([
      ...orphans.map(({ name }) => [name, null] as const),
      ...skipped.map(({ db, detail, reason }) => {
        // Judged last: all else says that its worktree is gone.
        const certain = reason === "pinned" || reason === "in-use";
        return [db.name, certain ? null : { message: skipMessage(reason, detail, homedir()), reason }] as const;
      }),
    ]);
  } catch (error) {
    const doubt: Doubt = { message: `git can't say which worktrees there are: ${messageOf(error)}`, reason: "unknown" };
    return new Map(dbs.map(({ name }) => [name, doubt]));
  }
}
