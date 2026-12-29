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

/**
 * The variable beside it, in a branch that has a database of its own in the primary checkout: `<database> <branch>`,
 * with what the branch was called when that was recorded, since `git branch -c` copies the whole section.
 */
export const BRANCH_DB_KEY = "branchkitdb";

/** The variable for a branch that stays on the base in the primary checkout, as `use-base` chose. A copy with `git branch -c` stays there too. */
export const BRANCH_BASE_KEY = "branchkitbase";

export const isBranchId = (value: string): boolean => /^br_[a-z0-9]{12}$/.test(value);

/** What the git config has on a branch. */
export interface BranchRecord {
  /** It uses the base on purpose in the primary checkout. */
  choseBase?: true;
  /** The database recorded for the primary checkout, also on a copy of the branch it was made for: {@link holdersOf} tells. */
  dbName: string | null;
  /**
   * `<id>@<shared git dir>`, since a copied repository has the same config. None before a database was linked to the
   * branch, and several after `git branch -M` over another one: it gets the ids of both.
   */
  ids: readonly string[];
  /** What the branch was called when `dbName` was recorded; null without one. */
  recordedAs: string | null;
}

export const NO_RECORD: BranchRecord = { dbName: null, ids: [], recordedAs: null };

/** The repo's local branches, by name. */
export type LocalBranches = ReadonlyMap<string, BranchRecord>;

/** The branches that carry `id`: none once its branch is deleted, and several after `git branch -c`. */
export const carriersOf = (id: string, branches: LocalBranches): string[] =>
  [...branches].flatMap(([name, { ids }]) => (ids.includes(id) ? [name] : []));

/**
 * Whether it is certain that the branch recorded in `meta` was deleted: git takes its id away with it. Without an id, or while a copy
 * of the branch has it too, it can also have been renamed.
 */
export const wasDeleted = ({ worktreeBranchId: id }: DbMeta, branches: LocalBranches): boolean =>
  id !== undefined && carriersOf(id, branches).length === 0;

/**
 * The existing branch that carries the id recorded in `meta`. `git branch -c` copies the id, so the recorded name
 * goes first; undefined when several others have it, as then nothing tells which one was renamed.
 */
export function branchById({ worktreeBranch, worktreeBranchId: id }: DbMeta, branches: LocalBranches | undefined): string | undefined {
  if (worktreeBranch === undefined || id === undefined || branches === undefined) {
    return undefined;
  }

  if (branches.get(worktreeBranch)?.ids.includes(id)) {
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
  const ids = branches.get(branch)?.ids ?? [];
  const recorded = dbs.find((db) => db.name === dbName)?.meta.worktreeBranchId;

  return ids.find((id) => id === recorded) ?? ids.find((id) => carriersOf(id, branches).length === 1);
}

/** Whether a database was last used in the primary checkout: it is linked to the branch itself, by its id, and not to a worktree. */
export const isOfPrimary = ({ worktreeBranchId, worktreeToken }: DbMeta): boolean =>
  worktreeToken !== undefined && worktreeToken === worktreeBranchId;

/**
 * The branches that have the database `name` in the primary checkout: the one it was recorded for, and none that only got
 * the record from `git branch -c`. Several when that one was renamed before it was copied, until a command is used on one.
 */
export function holdersOf(name: string, branches: LocalBranches): string[] {
  const holders = [...branches].filter(([, { dbName }]) => dbName === name);
  const own = holders.filter(([branch, { recordedAs }]) => recordedAs === branch);

  return (own.length > 0 ? own : holders).map(([branch]) => branch);
}

/** The existing branch that has the database `name` in the primary checkout. It keeps it while another one is checked out there. */
export function branchOfPrimary(name: string, meta: DbMeta, branches: LocalBranches | undefined): string | undefined {
  const holders = branches === undefined ? [] : holdersOf(name, branches);

  return holders.find((branch) => branch === branchById(meta, branches)) ?? holders.at(0);
}

/** What the branch recorded in `meta` is called now: the recorded name, unless its id says that it was renamed. */
export const branchNow = (meta: DbMeta, branches: LocalBranches | undefined): string | undefined =>
  branchById(meta, branches) ?? meta.worktreeBranch;
