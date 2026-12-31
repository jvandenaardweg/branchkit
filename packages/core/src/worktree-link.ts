/**
 * Which database belongs to which worktree.
 *
 * A database's name is derived from its worktree's branch when it is created, but the
 * branch can be renamed afterwards (agent tools create `user/<hash>` branches and rename
 * them later). So a worktree is linked to its database by a random token instead: the
 * token lives in the worktree's own git admin directory (`git rev-parse --git-path
 * branchkit-id`), which survives branch renames and `git worktree move` and is deleted by
 * git together with the worktree; the database's provenance comment carries the same
 * token. The admin directory's NAME is not used — git reuses it after a removal.
 *
 * Without its worktree a database is its branch's, which has an id for the same reason (see branch-id.ts).
 * In the primary checkout, which goes from branch to branch, that id takes the place of the token.
 *
 * Pure: the git and catalog reads live in `@branchkit/node/worktree-link`.
 */
import { branchById, branchNow, type LocalBranches } from "./branch-id";
import { type DbMeta, hasRecord, kindOf } from "./db-meta";
import { RefusalError } from "./errors";
import { cutDbNameFor, devDbNameForBranch, isWorktreeCloneDbName, MAX_IDENTIFIER_LENGTH, type NamingConfig } from "./worktree-naming";

/** File name of the token inside a worktree's git admin directory. */
export const WORKTREE_TOKEN_FILE = "branchkit-id";

/** File name of the clone's own id, in the git directory all its worktrees share. */
export const REPO_ID_FILE = "branchkit-repo-id";

/** What a database's `worktreeRepo` says when worktrees of several clones have used it: no clone can call it its own. */
export const SEVERAL_REPOS = "several";

const TOKEN_PATTERN = /^wt_[a-z0-9]{12}$/;

/** Whether `value` has the shape of a worktree token (anything else in the file is ignored). */
export function isWorktreeToken(value: string): boolean {
  return TOKEN_PATTERN.test(value);
}

/** Whether `value` has the shape of the id in a clone's {@link REPO_ID_FILE}. */
export function isRepoId(value: string): boolean {
  return /^repo_[a-z0-9]{12}$/.test(value);
}

/** What a worktree is, as far as linking goes. */
export interface WorktreeIdentity {
  /** Checked-out branch, or the one being rebased; null on any other detached HEAD. */
  branch: string | null;
  /** The primary checkout, which works on the base while it has no token. */
  isPrimary?: boolean;
  /** The worktree's root directory. */
  path: string;
  /** The id of the clone it belongs to; null or absent when none was written yet. */
  repo?: string | null;
  /** Its token; null when none was written yet. In the primary checkout the id of a branch that has a database of its own there. */
  token: string | null;
}

/** The provenance fields that link a database to its worktree. */
export interface WorktreeLink {
  worktreeBranch?: string;
  worktreeBranchId?: string;
  worktreeClones?: string;
  worktreePath: string;
  worktreeRepo?: string;
  worktreeToken: string;
}

/** `branchId`: the id its branch carries, when it has one. In the primary checkout that is the token. */
export function worktreeLinkFor(identity: WorktreeIdentity & { token: string }, branchId?: string): WorktreeLink {
  const link: WorktreeLink = { worktreePath: identity.path, worktreeToken: identity.token };
  const id = identity.isPrimary ? identity.token : branchId;

  if (identity.branch !== null) {
    link.worktreeBranch = identity.branch;

    if (id) {
      link.worktreeBranchId = id;
    }
  }

  if (identity.repo) {
    link.worktreeRepo = identity.repo;
  }

  return link;
}

/**
 * The `worktreeRepo` of a database with `meta` once `link` is recorded on it. A clone doesn't see the worktrees of
 * another one, so it takes over a database of the same branch name without knowing that it is in use there.
 */
export function linkedRepo(meta: DbMeta, link: WorktreeLink): string | undefined {
  if (meta.worktreeRepo === SEVERAL_REPOS) {
    return SEVERAL_REPOS;
  }

  if (meta.worktreeToken === undefined || meta.worktreeToken === link.worktreeToken) {
    return link.worktreeRepo ?? meta.worktreeRepo;
  }

  // From another worktree: of this clone, or it can't be told.
  return meta.worktreeRepo !== undefined && meta.worktreeRepo === link.worktreeRepo ? link.worktreeRepo : SEVERAL_REPOS;
}

/** The clones that have used a database, each as a `worktreeRepo`, with the token of its last worktree there; null when that is not known. */
export function clonesOf({ worktreeClones, worktreeRepo, worktreeToken }: DbMeta): Map<string, string | undefined> | null {
  if (worktreeRepo !== SEVERAL_REPOS) {
    return worktreeRepo === undefined ? null : new Map([[worktreeRepo, worktreeToken]]);
  }

  try {
    const clones: unknown = JSON.parse(worktreeClones ?? "");

    return typeof clones === "object" && clones !== null
      ? new Map(Object.entries(clones).map(([repo, token]) => [repo, String(token)]))
      : null;
  } catch {
    return null;
  }
}

/** The `worktreeClones` of a database with `meta` once `link` is recorded on it. One that is not known stays that way. */
function linkedClones(meta: DbMeta, link: WorktreeLink): string | undefined {
  const known = clonesOf(meta);

  if (known === null || link.worktreeRepo === undefined || linkedRepo(meta, link) !== SEVERAL_REPOS) {
    return undefined;
  }

  return JSON.stringify(Object.fromEntries(known.set(link.worktreeRepo, link.worktreeToken)));
}

/** What to record of `link` on a database with `meta`. An id that is not known now is kept while the branch is the same. */
export function recordedLink(meta: DbMeta, link: WorktreeLink): WorktreeLink {
  const known = meta.worktreeBranch === link.worktreeBranch ? meta.worktreeBranchId : undefined;

  return {
    ...link,
    worktreeBranchId: link.worktreeBranchId ?? known,
    worktreeClones: linkedClones(meta, link),
    worktreeRepo: linkedRepo(meta, link),
  };
}

/** Whether `meta` already carries exactly this link. */
export function hasWorktreeLink(meta: DbMeta, link: WorktreeLink): boolean {
  return (
    meta.worktreeToken === link.worktreeToken &&
    meta.worktreePath === link.worktreePath &&
    meta.worktreeBranch === link.worktreeBranch &&
    (link.worktreeBranchId === undefined || meta.worktreeBranchId === link.worktreeBranchId) &&
    meta.worktreeRepo === linkedRepo(meta, link) &&
    // Of several clones, also one that was moved: its id has the place in it.
    meta.worktreeClones === (meta.worktreeClones && linkedClones(meta, link))
  );
}

const DETACHED_INFIX = "wt_";

/** Last path segment, tolerant of trailing separators and Windows paths. */
function baseName(path: string): string {
  const parts = path.split(/[\\/]+/).filter((part) => part.length > 0);

  return parts.at(-1) ?? "";
}

/**
 * Database name for a worktree on a detached HEAD (no branch to derive one from):
 * `<prefix>wt_<worktree directory>`, e.g. `app_dev_wt_feat` for `~/.grok/worktrees/app/feat`.
 * Falls back to the token when the directory name has no letters or digits. A long one is only cut: when another
 * worktree has that name already, {@link matchWorktreeDb} takes the token too.
 */
export function detachedDbNameFor(worktreePath: string, token: string | null, cfg: NamingConfig): string {
  const prefix = `${cfg.devDbPrefix}${DETACHED_INFIX}`;
  const dbName = cutDbNameFor(baseName(worktreePath), prefix);

  if (dbName !== prefix) {
    return dbName;
  }

  if (token === null) {
    throw new RefusalError(`worktree at ${worktreePath} is detached and its directory name has no letters or digits — check out a branch`, {
      code: "DETACHED_HEAD",
    });
  }

  return tokenDbNameFor(token, cfg);
}

/** `<prefix><token>` — the last-resort name, unique by construction. */
function tokenDbNameFor(token: string, cfg: NamingConfig): string {
  return `${cfg.devDbPrefix}${token}`.slice(0, MAX_IDENTIFIER_LENGTH);
}

/** A worktree database with its parsed provenance, as `listWorktreeDbsWithMeta` returns them. */
export interface DbWithMeta {
  meta: DbMeta;
  name: string;
}

/**
 * The same as one clone has to see it. Only `seenFromClone` in `@branchkit/node/worktree-records` makes these: without its
 * marks, a database of another clone looks free to take.
 */
export interface SeenDb extends DbWithMeta {
  /** The branch it was made for was deleted, for certain. */
  branchDeleted: boolean;
  /** The branch it was made for is one of another clone: this one can't tell what became of that. */
  madeElsewhere: boolean;
  /** A checkout of another clone or project still has it. */
  usedElsewhere: boolean;
}

export type WorktreeDbMatch =
  /** The database carries this worktree's token. */
  | {
      dbName: string;
      kind: "linked";
      /** The branch it was linked under, when the worktree's branch was renamed since. */
      renamedFrom: string | null;
    }
  /** An existing database that no live worktree holds, found by its branch's id or its derived name: link it. */
  | {
      dbName: string;
      kind: "adopted";
      /** What the branch was called when the database was linked, when its id says that it was renamed since. */
      renamedFrom?: string;
    }
  /** Nothing exists yet: create this name. */
  | { dbName: string; kind: "new" };

/** What the repo looks like right now, as far as links go. */
export interface LinkContext {
  /** Token → current branch (null: detached) of every live linked worktree. */
  liveWorktrees: ReadonlyMap<string, string | null>;
  /**
   * The repo's local branches. A linked database is followed after its recorded branch
   * disappeared (a rename) but not while that branch still exists, under whatever name its id
   * says (a switch to another branch). Undefined: unknown — every linked database is followed.
   */
  localBranches?: LocalBranches;
}

/** Whether `db` is what a deleted branch left, for a worktree on `branch`: not when that is the same one, made again. */
const isLeftOverFor = ({ branchDeleted, meta }: SeenDb, branch: string | null): boolean =>
  branchDeleted && branch !== null && branch !== meta.worktreeBranch;

/** Whether `db` was made for a branch of another clone, and not for one called `branch`, whose name only makes the same one. */
export const isOtherClones = ({ madeElsewhere, meta }: SeenDb, branch: string | null): boolean =>
  madeElsewhere && branch !== null && branch !== meta.worktreeBranch;

/** What the branches that were deleted left in the worktree of `identity`: linked to it, and not of the branch it is on now. */
export const leftOverIn = ({ branch, token }: WorktreeIdentity, dbs: readonly SeenDb[]): SeenDb[] =>
  dbs.filter((db) => token !== null && db.meta.worktreeToken === token && !db.usedElsewhere && isLeftOverFor(db, branch));

/**
 * Whether a worktree now on `branch` keeps the linked database `db`: it is on the branch
 * the link was written under, its branch was renamed (the recorded one is gone, and nothing says that it
 * was deleted), or it is detached (a bisect, a checked-out commit).
 */
function followsLink(db: SeenDb, branch: string | null, context: LinkContext): boolean {
  if (isLeftOverFor(db, branch)) {
    return false;
  }

  const own = branchNow(db.meta, context.localBranches);

  return branch === null || own === undefined || own === branch || !context.localBranches?.has(own);
}

/** The database that belongs to `branch` by the id it carries: the one linked under its current name, else one from before a rename. */
export function dbOfBranch<D extends DbWithMeta>(branch: string, dbs: readonly D[], localBranches?: LocalBranches): D | undefined {
  const own = dbs.filter((db) => branchById(db.meta, localBranches) === branch);

  return own.find((db) => db.meta.worktreeBranch === branch) ?? own[0];
}

/**
 * The name of `branch`'s database, going by names alone: what the branch makes, unless there is only one that an older
 * version made. That cut a long name without adding a hash, so another branch can have made it: its record may not say so.
 */
export function dbNameOfBranch(branch: string, dbs: readonly DbWithMeta[], cfg: NamingConfig): string {
  const name = devDbNameForBranch(branch, cfg);
  const cut = cutDbNameFor(branch, cfg.devDbPrefix);
  const isIts = (db: DbWithMeta): boolean => db.name === cut && isMadeForBranch(db) && [undefined, branch].includes(db.meta.worktreeBranch);

  return !dbs.some((db) => db.name === name) && dbs.some(isIts) ? cut : name;
}

/**
 * The base of another project that `db` is, or is a copy of: with `shop` and `shop_dev_tools` on one server, the second's
 * databases have names that a branch of `shop` could have. The second's snapshot tells: it has such a name too.
 */
function otherBaseOf(db: DbWithMeta, dbs: readonly DbWithMeta[], cfg: NamingConfig): string | undefined {
  const snapshot = dbs.find(
    ({ meta, name }) =>
      kindOf(meta) === "snapshot" &&
      isWorktreeCloneDbName(name, cfg) &&
      (db.name === name || db.name === meta.clonedFrom || db.meta.clonedFrom === name)
  );

  return snapshot && (snapshot.meta.clonedFrom ?? snapshot.name);
}

/**
 * Whether Branchkit made `db` for a branch, going by its record. One without any can be the user's own: of `app_development` a
 * test database is easily called `app_dev_test`, the name that a branch `test` makes. The shadow of `x` has the name that a
 * branch `x-shadow` makes, but Prisma empties it.
 */
export function isMadeForBranch({ meta }: DbWithMeta): boolean {
  return hasRecord(meta) && ["branch", undefined].includes(kindOf(meta));
}

const usedElsewhereError = ({ meta, name }: DbWithMeta, wayOn: string): RefusalError =>
  new RefusalError(
    `refusing to use "${name}": it belongs to ${meta.worktreePath} (${meta.worktreeBranch ?? "no branch"}), in another clone or project — ${wayOn}`,
    { code: "NAME_TAKEN" }
  );

/**
 * The database that belongs to `identity`, in this order:
 *
 * 1. the database carrying the worktree's token — the one linked under its current branch
 *    first, else one whose recorded branch was renamed away (a branch switch is not a
 *    rename: the old branch keeps its database). Detached with the databases of several
 *    branches, it is refused: picking one could drop or reset the wrong branch's;
 * 2. the database that is the branch's by its id, whatever its name (not in the primary
 *    checkout while it works on the base), else the one with the name derived from the branch ({@link dbNameOfBranch})
 *    (or, detached, from the worktree directory) — adopted when its record says that Branchkit made it, and it
 *    is unlinked, or linked to a worktree that is gone or no longer on it, and not left over from another branch that was deleted;
 * 3. that same name, new.
 *
 * A database that ANOTHER live worktree still holds, or that is another existing branch's by
 * its id, is refused for a branch (a slug collision, or the old name of a renamed branch) and
 * replaced by the token name for a detached worktree. So is one of another project, one that nothing says Branchkit made, and
 * one that a checkout of another clone still uses: that is never this worktree's, also when a copied repository has the same token.
 *
 * `branchOverride` (the desktop CLI's `--branch`) names the database explicitly and skips
 * the token lookup.
 */
export function matchWorktreeDb(
  identity: WorktreeIdentity,
  dbs: readonly SeenDb[],
  context: LinkContext,
  cfg: NamingConfig,
  branchOverride?: string
): WorktreeDbMatch {
  const { token } = identity;
  const { localBranches } = context;

  const byId =
    branchOverride === undefined && identity.branch !== null && !(identity.isPrimary && token === null)
      ? dbOfBranch(identity.branch, dbs, localBranches)
      : undefined;

  if (branchOverride === undefined && token !== null) {
    const linked = dbs.filter((db) => db.meta.worktreeToken === token && !db.usedElsewhere);
    const onBranch = linked.filter((db) => (branchNow(db.meta, localBranches) ?? null) === identity.branch);
    const underName = onBranch.find((db) => (db.meta.worktreeBranch ?? null) === identity.branch);
    // A branch can get the name of one that was deleted, whose database is still here: then the ids tell which one is its own.
    const isOfDeleted = underName?.meta.worktreeBranchId !== undefined && byId !== undefined && onBranch.includes(byId);
    const current = (isOfDeleted ? byId : underName) ?? onBranch[0];

    if (!current && identity.branch === null && linked.length > 1) {
      // Each belongs to a branch this worktree had checked out, and nothing says which one is meant.
      throw new RefusalError(
        `the worktree at ${identity.path} is on a detached HEAD and has several databases (${linked.map((db) => db.name).join(", ")}) — check out the branch whose database you mean`,
        { code: "DETACHED_HEAD" }
      );
    }

    // What the id says goes before the guess that a branch which is gone was renamed to this one.
    const followed = current ?? (byId ? undefined : linked.find((db) => followsLink(db, identity.branch, context)));

    if (followed) {
      const was = followed.meta.worktreeBranch;
      const renamedFrom = was !== undefined && identity.branch !== null && was !== identity.branch ? was : null;

      return { dbName: followed.name, kind: "linked", renamedFrom };
    }
  }

  const branch = branchOverride ?? identity.branch;
  const derived = branch === null ? detachedDbNameFor(identity.path, token, cfg) : dbNameOfBranch(branch, dbs, cfg);
  const existing = byId ?? dbs.find((db) => db.name === derived);

  if (!existing) {
    return { dbName: derived, kind: "new" };
  }

  const dbName = existing.name;
  const holder = existing.meta.worktreeToken;

  const held =
    branchOverride === undefined &&
    holder !== undefined &&
    holder !== token &&
    context.liveWorktrees.has(holder) &&
    followsLink(existing, context.liveWorktrees.get(holder) ?? null, context);

  const recorded = existing.meta.worktreeBranch;
  const owner = branchOverride === undefined ? branchById(existing.meta, localBranches) : undefined;
  const isOthers = owner !== undefined && owner !== branch;
  const otherBase = otherBaseOf(existing, dbs, cfg);
  const isMade = isMadeForBranch(existing);
  const isLeftOver = branchOverride === undefined && isLeftOverFor(existing, branch);
  const isForeign = branchOverride === undefined && isOtherClones(existing, branch);

  if (isMade && !(existing.usedElsewhere || isLeftOver || isForeign || held || isOthers || otherBase !== undefined)) {
    return owner === undefined || owner === recorded ? { dbName, kind: "adopted" } : { dbName, kind: "adopted", renamedFrom: recorded };
  }

  if (branch === null && token !== null) {
    const fallback = dbs.find((db) => db.name === tokenDbNameFor(token, cfg));

    if (fallback?.usedElsewhere) {
      throw usedElsewhereError(fallback, "check out a branch");
    }

    return { dbName: tokenDbNameFor(token, cfg), kind: fallback ? "adopted" : "new" };
  }

  if (otherBase !== undefined) {
    throw new RefusalError(`refusing to use "${dbName}": it is of another project, whose base is ${otherBase} — rename this branch`, {
      code: "NAME_TAKEN",
    });
  }

  if (existing.meta.shadowOf !== undefined) {
    throw new RefusalError(`refusing to use "${dbName}": it is the shadow database of "${existing.meta.shadowOf}" — rename this branch`, {
      code: "NAME_TAKEN",
    });
  }

  if (!isMade) {
    throw new RefusalError(
      `refusing to use "${dbName}": nothing records that Branchkit made it, so it can hold something of yours — rename this branch, or rename or drop that database`,
      { code: "NAME_TAKEN" }
    );
  }

  if (existing.usedElsewhere) {
    throw usedElsewhereError(existing, branch === null ? "check out a branch" : "rename this branch");
  }

  if (isLeftOver) {
    throw new RefusalError(
      `refusing to use "${dbName}": it is left over from the branch ${recorded}, which was deleted — prune it, or rename this branch`,
      { code: "NAME_TAKEN" }
    );
  }

  if (isForeign) {
    throw new RefusalError(
      `refusing to use "${dbName}": it was made for the branch ${recorded} of another clone — rename this branch, or drop that database`,
      { code: "NAME_TAKEN" }
    );
  }

  if (isOthers && (!held || dbNameOfBranch(owner, dbs, cfg) !== dbName)) {
    const before = owner === recorded ? "" : `, which was called ${recorded} before`;

    throw new RefusalError(`refusing to use "${dbName}": it is the database of the branch ${owner}${before} — rename this branch`, {
      code: "NAME_TAKEN",
    });
  }

  throw heldElsewhere(dbName, existing.meta);
}

const heldElsewhere = (dbName: string, { worktreeBranch, worktreePath }: DbMeta): RefusalError =>
  new RefusalError(
    `refusing to use "${dbName}": it belongs to the worktree at ${worktreePath ?? "?"} (${worktreeBranch ?? "another branch"}), whose branch derives the same name — rename this branch`,
    { code: "NAME_TAKEN" }
  );

/**
 * Refuses a database that was not there when {@link matchWorktreeDb} gave its name to the worktree of `link`, and that another
 * one made since: their branches derive the same name.
 */
export function assertNotTaken(dbName: string, meta: DbMeta, link: WorktreeLink): void {
  if (meta.worktreeToken !== undefined && meta.worktreeToken !== link.worktreeToken) {
    throw heldElsewhere(dbName, meta);
  }
}

/** A live worktree as listings know it. */
export interface ListedWorktree extends WorktreeIdentity {
  isMain: boolean;
}

/** The {@link LinkContext} of a worktree listing (plus the repo's local branches, when known). */
export function linkContextOf(worktrees: readonly ListedWorktree[], localBranches?: LocalBranches): LinkContext {
  const liveWorktrees = new Map(worktrees.flatMap((w) => (w.token === null ? [] : [[w.token, w.branch] as const])));

  return localBranches === undefined ? { liveWorktrees } : { liveWorktrees, localBranches };
}

/**
 * Which existing database each live linked worktree has — `matchWorktreeDb` applied to
 * every worktree, for listings (tree, ls, the app's topology, the diffs). The primary
 * checkout is skipped while it works on base; a worktree whose database does not exist yet,
 * or whose derived name another worktree holds, has none.
 */
export function assignWorktreeDbs<W extends ListedWorktree>(
  worktrees: readonly W[],
  dbs: readonly SeenDb[],
  cfg: NamingConfig,
  localBranches?: LocalBranches
): Map<string, W> {
  const context = linkContextOf(worktrees, localBranches);
  const byDb = new Map<string, W>();

  for (const worktree of worktrees) {
    if (worktree.isMain && worktree.token === null) {
      continue;
    }

    let match: WorktreeDbMatch;

    try {
      match = matchWorktreeDb(worktree, dbs, context, cfg);
    } catch {
      continue;
    }

    if (match.kind !== "new" && !byDb.has(match.dbName)) {
      byDb.set(match.dbName, worktree);
    }
  }

  return byDb;
}
