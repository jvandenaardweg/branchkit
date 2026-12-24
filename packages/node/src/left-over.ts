/**
 * Which branch databases are left over, and why nobody can say it of the others that no worktree here uses. Core's
 * `judgeOrphans` decides; this reads what it needs from git, for the CLI, the desktop app and its command line alike.
 */
import type { LocalBranches } from "@branchkit/core/branch-id";
import { messageOf } from "@branchkit/core/errors";
import { type Doubt, judgeOrphans, type SkippedDb, skipMessage } from "@branchkit/core/orphans";
import type { DbWithMeta } from "@branchkit/core/worktree-link";
import type { NamingConfig } from "@branchkit/core/worktree-naming";

import { readLocalBranches } from "./worktree-link";
import { listWorktreeRecords, seenFromClone, worktreeStillAt } from "./worktree-records";

/** Judge the databases in `listed`, which must be read before this is called: one that is made meanwhile then has its worktree too. Throws when git can't say. `tokens`: those of the worktrees there are. */
export async function judgeBranchDbs(
  repoDir: string,
  naming: NamingConfig,
  listed: DbWithMeta[],
  connected: ReadonlySet<string>
): Promise<{ localBranches: LocalBranches; orphans: DbWithMeta[]; skipped: SkippedDb[]; tokens: ReadonlySet<string | null> }> {
  const [{ repo, worktrees }, localBranches, dbs] = await Promise.all([
    listWorktreeRecords(repoDir),
    readLocalBranches(repoDir),
    seenFromClone(listed, repoDir),
  ]);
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
  return { localBranches, tokens, ...judgeOrphans({ connected, dbs, folders, localBranches, naming, repo, worktrees }) };
}

/**
 * The databases no worktree here uses: null for one whose worktree or branch is gone for certain, else why that can't be
 * said. When git can't say anything, that goes for all of them (`unknown`). `show`: how a path is written in a message.
 */
export async function leftOverDbs(
  repoDir: string,
  naming: NamingConfig,
  dbs: DbWithMeta[],
  show: (path: string) => string = (path) => path
): Promise<Map<string, Doubt | null>> {
  try {
    const { orphans, skipped } = await judgeBranchDbs(repoDir, naming, dbs, new Set());
    const names = new Set(dbs.map((db) => db.name));
    // A shadow goes with its parent. One whose parent is gone holds nothing of its own.
    const shadows = dbs.filter(({ meta }) => meta.shadowOf !== undefined && !names.has(meta.shadowOf));
    return new Map([
      ...[...orphans, ...shadows].map(({ name }) => [name, null] as const),
      ...skipped.map(({ db, detail, reason }) => {
        // Judged last: all else says that its worktree is gone.
        const certain = reason === "pinned" || reason === "in-use";
        return [db.name, certain ? null : { message: skipMessage(reason, detail === null ? null : show(detail)), reason }] as const;
      }),
    ]);
  } catch (error) {
    const doubt: Doubt = { message: `git can't say which worktrees there are: ${messageOf(error)}`, reason: "unknown" };
    return new Map(dbs.map(({ name }) => [name, doubt]));
  }
}
