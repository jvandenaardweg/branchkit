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
 * Pure: the git and catalog reads live in `@branchkit/node/worktree-link`.
 */
import type { DbMeta } from "./db-meta";
import { RefusalError } from "./errors";
import { devDbNameForBranch, MAX_IDENTIFIER_LENGTH, type NamingConfig, slugifyBranch } from "./worktree-naming";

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
  /** The worktree's root directory. */
  path: string;
  /** The id of the clone it belongs to; null or absent when none was written yet. */
  repo?: string | null;
  /** Its token; null when none was written yet. */
  token: string | null;
}

/** The provenance fields that link a database to its worktree. */
export interface WorktreeLink {
  worktreeBranch?: string;
  worktreePath: string;
  worktreeRepo?: string;
  worktreeToken: string;
}

export function worktreeLinkFor(identity: WorktreeIdentity & { token: string }): WorktreeLink {
  const link: WorktreeLink = { worktreePath: identity.path, worktreeToken: identity.token };
  if (identity.branch !== null) {
    link.worktreeBranch = identity.branch;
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

/** Whether `meta` already carries exactly this link. */
export function hasWorktreeLink(meta: DbMeta, link: WorktreeLink): boolean {
  return (
    meta.worktreeToken === link.worktreeToken &&
    meta.worktreePath === link.worktreePath &&
    meta.worktreeBranch === link.worktreeBranch &&
    meta.worktreeRepo === linkedRepo(meta, link)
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
 * Falls back to the token when the directory name has no letters or digits.
 */
export function detachedDbNameFor(worktreePath: string, token: string | null, cfg: NamingConfig): string {
  const room = MAX_IDENTIFIER_LENGTH - cfg.devDbPrefix.length - DETACHED_INFIX.length;
  const dirSlug = slugifyBranch(baseName(worktreePath), cfg.devDbPrefix).slice(0, room);
  if (dirSlug.length > 0) {
    return `${cfg.devDbPrefix}${DETACHED_INFIX}${dirSlug}`;
  }
  if (token === null) {
    throw new RefusalError(`worktree at ${worktreePath} is detached and its directory name has no letters or digits — check out a branch`);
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

export type WorktreeDbMatch =
  /** The database carries this worktree's token. */
  | {
      dbName: string;
      kind: "linked";
      /** The branch it was linked under, when the worktree's branch was renamed since. */
      renamedFrom: string | null;
    }
  /** An existing database found by its derived name that no live worktree holds: link it. */
  | { dbName: string; kind: "adopted" }
  /** Nothing exists yet: create this name. */
  | { dbName: string; kind: "new" };

/** What the repo looks like right now, as far as links go. */
export interface LinkContext {
  /** Token → current branch (null: detached) of every live linked worktree. */
  liveWorktrees: ReadonlyMap<string, string | null>;
  /**
   * The repo's local branches. A linked database is followed after its recorded branch
   * disappeared (a rename) but not while that branch still exists (a switch to another
   * branch). Undefined: unknown — every linked database is followed.
   */
  localBranches?: ReadonlySet<string>;
}

/**
 * Whether a worktree now on `branch` keeps the linked database `db`: it is on the branch
 * the link was written under, its branch was renamed (the recorded one is gone), or it
 * is detached (a bisect, a checked-out commit).
 */
function followsLink(db: DbWithMeta, branch: string | null, context: LinkContext): boolean {
  const recorded = db.meta.worktreeBranch;
  return (
    branch === null ||
    recorded === undefined ||
    recorded === branch ||
    context.localBranches === undefined ||
    !context.localBranches.has(recorded)
  );
}

/**
 * The database that belongs to `identity`, in this order:
 *
 * 1. the database carrying the worktree's token — the one linked under its current branch
 *    first, else one whose recorded branch was renamed away (a branch switch is not a
 *    rename: the old branch keeps its database). Detached with the databases of several
 *    branches, it is refused: picking one could drop or reset the wrong branch's;
 * 2. the name derived from the branch (or, detached, from the worktree directory) when that
 *    database is unlinked, or linked to a worktree that is gone or no longer on it — it is
 *    adopted;
 * 3. that same name, new.
 *
 * A derived name that ANOTHER live worktree still holds is refused for a branch (a slug
 * collision, as before) and replaced by the token name for a detached worktree.
 *
 * `branchOverride` (the desktop CLI's `--branch`) names the database explicitly and skips
 * the token lookup.
 */
export function matchWorktreeDb(
  identity: WorktreeIdentity,
  dbs: readonly DbWithMeta[],
  context: LinkContext,
  cfg: NamingConfig,
  branchOverride?: string
): WorktreeDbMatch {
  const { token } = identity;
  if (branchOverride === undefined && token !== null) {
    const linked = dbs.filter((db) => db.meta.worktreeToken === token);
    const current = linked.find((db) => (db.meta.worktreeBranch ?? null) === identity.branch);
    if (!current && identity.branch === null && linked.length > 1) {
      // Each belongs to a branch this worktree had checked out, and nothing says which one is meant.
      throw new RefusalError(
        `the worktree at ${identity.path} is on a detached HEAD and has several databases (${linked.map((db) => db.name).join(", ")}) — check out the branch whose database you mean`
      );
    }
    const followed = current ?? linked.find((db) => followsLink(db, identity.branch, context));
    if (followed) {
      const was = followed.meta.worktreeBranch;
      const renamedFrom = was !== undefined && identity.branch !== null && was !== identity.branch ? was : null;
      return { dbName: followed.name, kind: "linked", renamedFrom };
    }
  }
  const branch = branchOverride ?? identity.branch;
  const dbName = branch === null ? detachedDbNameFor(identity.path, token, cfg) : devDbNameForBranch(branch, cfg);
  const existing = dbs.find((db) => db.name === dbName);
  if (!existing) {
    return { dbName, kind: "new" };
  }
  const holder = existing.meta.worktreeToken;
  const held =
    branchOverride === undefined &&
    holder !== undefined &&
    holder !== token &&
    context.liveWorktrees.has(holder) &&
    followsLink(existing, context.liveWorktrees.get(holder) ?? null, context);
  if (!held) {
    return { dbName, kind: "adopted" };
  }
  if (branch === null && token !== null) {
    const fallback = tokenDbNameFor(token, cfg);
    return { dbName: fallback, kind: dbs.some((db) => db.name === fallback) ? "adopted" : "new" };
  }
  const owner = existing.meta.worktreeBranch ?? "another branch";
  throw new RefusalError(
    `refusing to use "${dbName}": it belongs to the worktree at ${existing.meta.worktreePath ?? "?"} (${owner}), whose branch derives the same name — rename this branch`
  );
}

/** A live worktree as listings know it. */
export interface ListedWorktree extends WorktreeIdentity {
  isMain: boolean;
}

/** The {@link LinkContext} of a worktree listing (plus the repo's local branches, when known). */
export function linkContextOf(worktrees: readonly ListedWorktree[], localBranches?: ReadonlySet<string>): LinkContext {
  const liveWorktrees = new Map(worktrees.flatMap((w) => (w.token === null ? [] : [[w.token, w.branch] as const])));
  return localBranches === undefined ? { liveWorktrees } : { liveWorktrees, localBranches };
}

/**
 * Which existing database each live linked worktree has — `matchWorktreeDb` applied to
 * every worktree, for listings (tree, ls, the app's topology, the diffs). The primary
 * checkout works on base and is skipped; a worktree whose database does not exist yet,
 * or whose derived name another worktree holds, has none.
 */
export function assignWorktreeDbs<W extends ListedWorktree>(
  worktrees: readonly W[],
  dbs: readonly DbWithMeta[],
  cfg: NamingConfig,
  localBranches?: ReadonlySet<string>
): Map<string, W> {
  const context = linkContextOf(worktrees, localBranches);
  const byDb = new Map<string, W>();
  for (const worktree of worktrees) {
    if (worktree.isMain) {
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
