/**
 * What the branch a database was made for is called now. Its provenance has the branch's name, and a random id
 * that the branch itself carries in the clone's git config (`branch.<name>.branchkitid`): git moves it along on
 * `git branch -m` and removes it on `git branch -D`, so it tells a renamed branch from a deleted one.
 *
 * Pure: the config is read and written in `@branchkit/node/worktree-link`.
 */
import type { DbMeta } from "./db-meta";

/** The variable in a branch's section of the git config. */
export const BRANCH_ID_KEY = "branchkitid";

export const isBranchId = (value: string): boolean => /^br_[a-z0-9]{12}$/.test(value);

/**
 * The repo's local branches, each with its ids: `<id>@<shared git dir>`, since a copied repository has the same
 * config. None before a database was linked to it, and several after `git branch -M` over another branch: it gets
 * the ids of both.
 */
export type LocalBranches = ReadonlyMap<string, readonly string[]>;

/** The branches that carry `id`: none once its branch is deleted, and several after `git branch -c`. */
export const carriersOf = (id: string, branches: LocalBranches): string[] =>
  [...branches].flatMap(([name, ids]) => (ids.includes(id) ? [name] : []));

/**
 * The existing branch that carries the id recorded in `meta`. `git branch -c` copies the id, so the recorded name
 * goes first; undefined when several others have it, as then nothing tells which one was renamed.
 */
export function branchById({ worktreeBranch, worktreeBranchId: id }: DbMeta, branches: LocalBranches | undefined): string | undefined {
  if (worktreeBranch === undefined || id === undefined || branches === undefined) {
    return undefined;
  }
  if (branches.get(worktreeBranch)?.includes(id)) {
    return worktreeBranch;
  }
  const carriers = carriersOf(id, branches);
  return carriers.length === 1 ? carriers[0] : undefined;
}

/**
 * The id that `branch` carries for the database `dbName`, or for a new one: not one it only has because it was made
 * from another branch with `git branch -c`. Undefined when it has none.
 */
export function ownBranchId(
  branch: string,
  branches: LocalBranches,
  dbs: ReadonlyArray<{ meta: DbMeta; name: string }>,
  dbName: string
): string | undefined {
  const ids = branches.get(branch) ?? [];
  const recorded = dbs.find((db) => db.name === dbName)?.meta.worktreeBranchId;
  return ids.find((id) => id === recorded) ?? ids.find((id) => carriersOf(id, branches).length === 1);
}

/** What the branch recorded in `meta` is called now: the recorded name, unless its id says that it was renamed. */
export const branchNow = (meta: DbMeta, branches: LocalBranches | undefined): string | undefined =>
  branchById(meta, branches) ?? meta.worktreeBranch;
