/**
 * Which database a checkout uses, and which one a branch has: decided here for every command and view, of both CLIs and
 * the app, so that none of them can pick another one. `./worktree-link` reads what git has on a checkout, core's
 * `matchWorktreeDb` finds the database that is its own.
 */
import { branchById, branchNow, branchOfPrimary, ownBranchId } from "@branchkit/core/branch-id";
import { listWorktreeDbsWithMeta } from "@branchkit/core/db-catalog";
import type { RefusalError } from "@branchkit/core/errors";
import type { PgConnector } from "@branchkit/core/pg-ports";
import {
  assignWorktreeDbs,
  dbNameOfBranch,
  dbOfBranch,
  type DbWithMeta,
  hasWorktreeLink,
  isMadeForBranch,
  isOtherClones,
  leftOverIn,
  type LinkContext,
  linkContextOf,
  matchWorktreeDb,
  type SeenDb,
  type WorktreeDbMatch,
  type WorktreeIdentity,
  type WorktreeLink,
  worktreeLinkFor,
} from "@branchkit/core/worktree-link";
import type { NamingConfig } from "@branchkit/core/worktree-naming";
import { linkWorktreeDb, type WorktreeOpsContext } from "@branchkit/core/worktree-ops";

import type { WorktreeInfo } from "./git";
import {
  ensureBranchId,
  ensureWorktreeToken,
  linkContextAt,
  type LinkedWorktreeInfo,
  listLocalBranches,
  listWorktreesWithTokens,
  readWorktreeIdentity,
  settleBranchDb,
  type WorktreeIdentityInfo,
} from "./worktree-link";
import { seenFromClone } from "./worktree-records";

/** The project's branch databases, as a checkout at `repoDir` has to see them. */
export const listBranchDbs = async (connector: PgConnector, naming: NamingConfig, repoDir: string): Promise<SeenDb[]> =>
  seenFromClone(await listWorktreeDbsWithMeta(connector, naming), repoDir);

/** A project's branch databases, as one clone has to see them, and which of its worktrees has which. */
interface Holders<D extends DbWithMeta = DbWithMeta> extends CheckoutCatalog {
  dbs: Array<D & SeenDb>;
  /** By database: the worktree that has it. A worktree without one of its own is not in here. */
  holders: Map<string, LinkedWorktreeInfo>;
  worktrees: LinkedWorktreeInfo[];
}

/**
 * Which worktree of the clone at `repoDir` has which of the databases in `listed`, for listings. Git is asked after the databases
 * are there: the branch of one that is made meanwhile would look deleted.
 */
export async function listHolders<D extends DbWithMeta>(
  repoDir: string,
  naming: NamingConfig,
  listed: Promise<readonly D[]>
): Promise<Holders<D>> {
  const found = await listed;

  const [dbs, worktrees, localBranches] = await Promise.all([
    seenFromClone(found, repoDir),
    listWorktreesWithTokens(repoDir),
    listLocalBranches(repoDir),
  ]);

  return {
    dbs,
    holders: assignWorktreeDbs(worktrees, dbs, naming, localBranches),
    links: linkContextOf(worktrees, localBranches),
    naming,
    worktrees,
  };
}

/** What a checkout uses. Only `new` changes that: no other command creates a database. */
export type CheckoutDb =
  /** A database of its own, which exists. `renamedFrom`: what its branch was called when it got that. */
  | { dbName: string; renamedFrom: string | null; state: "own" }
  /** The base, as `use-base` chose for this worktree. `dbName`: what a database of its own would be called. */
  | { dbName: string; state: "base" }
  /** The base as well, where no database can be made: the name it would get is not free, or can't be told, as `refusal` says. */
  | { dbName: null; refusal: RefusalError; state: "base" }
  /** Nothing yet: a question for the user. */
  | { dbName: string; state: "undecided" }
  /** The base: this is the primary checkout, and `new` gave its branch no database there. */
  | { dbName: null; state: "primary" };

export type Checkout = CheckoutDb & {
  identity: WorktreeIdentityInfo;
  /** The databases of branches this worktree was on that were deleted, when it has none of its own: one of them may be missed. */
  leftOver?: SeenDb[];
};

/** The project's branch databases and what git has on its worktrees and branches, to judge a checkout by. */
export interface CheckoutCatalog {
  dbs: readonly SeenDb[];
  links: LinkContext;
  naming: NamingConfig;
}

/** What there is now, to judge the checkout at `path` by. */
async function catalogAt({ connector, naming }: Pick<WorktreeOpsContext, "connector" | "naming">, path: string): Promise<CheckoutCatalog> {
  const [dbs, links] = await Promise.all([listBranchDbs(connector, naming, path), linkContextAt(path)]);

  return { dbs, links, naming };
}

/** What `matchWorktreeDb` finds for the checkout with this identity. A refusal is an answer where the base was chosen: that is used whatever has the name. */
function matchOf(identity: WorktreeIdentityInfo, { dbs, links, naming }: CheckoutCatalog): RefusalError | WorktreeDbMatch {
  try {
    return matchWorktreeDb(identity, dbs, links, naming);
  } catch (error) {
    if (identity.choseBase) {
      return error as RefusalError;
    }

    throw error;
  }
}

const matched = (identity: WorktreeIdentityInfo, match: RefusalError | WorktreeDbMatch, dbs: readonly SeenDb[]): Checkout => {
  if (match instanceof Error) {
    return { dbName: null, identity, refusal: match, state: "base" };
  }

  const { dbName } = match;

  if (match.kind !== "new") {
    return { dbName, identity, renamedFrom: match.renamedFrom ?? null, state: "own" };
  }

  const leftOver = leftOverIn(identity, dbs);

  return { dbName, identity, state: identity.choseBase ? "base" : "undecided", ...(leftOver.length > 0 ? { leftOver } : {}) };
};

/**
 * What the checkout with this identity uses, without writing anything. Refuses, as {@link settleCheckout} does, when it
 * can't be told which database is its own, or when the name it would get is another branch's, unless it chose the base.
 */
export function judgeCheckout(identity: WorktreeIdentityInfo, catalog: CheckoutCatalog): Checkout {
  return identity.worksOnBase ? { dbName: null, identity, state: "primary" } : matched(identity, matchOf(identity, catalog), catalog.dbs);
}

/**
 * {@link judgeCheckout} of the one at `worktreePath`, for a command that only looks. It does give the worktree its token: without
 * one, a detached worktree can't be told from another in a folder of the same name.
 */
export async function readCheckout(ctx: Pick<WorktreeOpsContext, "connector" | "naming">, worktreePath: string): Promise<Checkout> {
  const identity = await ensureWorktreeToken(await readWorktreeIdentity(worktreePath));

  return judgeCheckout(identity, await catalogAt(ctx, identity.path));
}

/**
 * Why the checkout with this identity, which has no database of its own, can't get one; null when the name is free. Nothing is
 * written. It reads the databases itself: a listing leaves out templates and closed ones, whose names are taken too.
 */
export async function refusalAt(
  ctx: Pick<WorktreeOpsContext, "connector" | "naming">,
  identity: WorktreeIdentityInfo
): Promise<RefusalError | null> {
  // In the primary checkout a branch only gets its token with its database: any will do that no database has.
  const token = identity.isPrimary ? "" : identity.token;
  const match = matchOf({ ...identity, choseBase: true, token }, await catalogAt(ctx, identity.path));

  return match instanceof Error ? match : null;
}

/** The database a checkout uses; null while that is undecided. */
export function usedDb(checkout: CheckoutDb, { baseDbName }: NamingConfig): string | null {
  if (checkout.state === "own") {
    return checkout.dbName;
  }

  return checkout.state === "undecided" ? null : baseDbName;
}

/**
 * What the checkout at `worktreePath` uses, for a command that acts on it. What makes a database this checkout's own is
 * recorded at once: a token for the worktree, an id for its branch, and both on the database. After a branch rename:
 * when the old name is used for another branch, it could no longer be told from a switch. When the worktree goes on with
 * what a removed one on its branch left: `prune` would still take that for a leftover. When the database does not have
 * its branch's id yet: a rename could not be told from a deleted branch once the worktree is gone. `known`: its identity,
 * for a caller that has just read it.
 */
export async function settleCheckout(ctx: WorktreeOpsContext, worktreePath: string, known?: WorktreeIdentityInfo): Promise<Checkout> {
  const identity = await ensureWorktreeToken(known ?? (await readWorktreeIdentity(worktreePath)));

  if (identity.worksOnBase) {
    return { dbName: null, identity, state: "primary" };
  }

  const { branch, isPrimary, path, token } = identity;
  const catalog = await catalogAt(ctx, path);
  const { dbs, links } = catalog;
  const match = matchOf(identity, catalog);

  // Without a token, as in a sandbox that can't write to the git dir, there is nothing to record.
  if (token !== null && !(match instanceof Error) && match.kind !== "new") {
    if (isPrimary && branch !== null) {
      await settleBranchDb(identity, branch, match.dbName);
    }

    const recorded = dbs.find((db) => db.name === match.dbName)?.meta;
    // One that was linked without a branch is not tied to this one here: it goes with the worktree to the next.
    const isBranchs = match.kind === "adopted" || recorded?.worktreeBranch !== undefined;

    const branchId =
      isBranchs && !isPrimary && branch !== null && links.localBranches?.has(branch)
        ? (ownBranchId(branch, links.localBranches, dbs, match.dbName) ?? (await ensureBranchId(path, branch, dbs, match.dbName)))
        : undefined;

    const link = worktreeLinkFor({ ...identity, token }, branchId);

    if (match.kind === "adopted" || match.renamedFrom !== null) {
      await linkWorktreeDb(ctx, match.dbName, link);
    } else if (branchId !== undefined && recorded !== undefined && !hasWorktreeLink(recorded, link)) {
      // Only the owner of a database can record something on it, and no command depends on this.
      await linkWorktreeDb(ctx, match.dbName, link).catch(() => undefined);
    }
  }

  return matched(identity, match, dbs);
}

/** The database of a branch that a command is given by name. */
export interface BranchDb {
  /** What its branch is called now, which can be another one than was asked for: two names can make the same database name. */
  branch: string | null;
  /** The other branches that have one, and a worktree or the primary checkout. A worktree without a branch is there by its database's name. */
  branches: string[];
  dbName: string;
  exists: boolean;
  /** Another clone of the repo uses it: only its own name can lead to that one. */
  isElsewhere: boolean;
  /** The primary checkout has the branch checked out: it works on the base. */
  isPrimary: boolean;
  /** Its worktree; null when that is gone. */
  path: string | null;
}

/**
 * The database of `branch`, in the clone at `repoDir`: that of the live worktree that has it checked out — found by its
 * link, so it survives that worktree's earlier renames — else the one with that name, the one that is `branch`'s by its
 * id, or the one `branch` derives.
 * `own`: that of the checkout which asks.
 */
export async function findBranchDb(
  { connector, naming }: Pick<WorktreeOpsContext, "connector" | "naming">,
  repoDir: string,
  branch: string,
  own: string | null = null
): Promise<BranchDb> {
  const { dbs, holders, links, worktrees } = await listHolders(repoDir, naming, listWorktreeDbsWithMeta(connector, naming));
  const { localBranches } = links;
  const has = (name: string): boolean => dbs.some((db) => db.name === name);

  const dbName =
    [...holders].find(([, worktree]) => worktree.branch === branch)?.[0] ??
    (has(branch) ? branch : (dbOfBranch(branch, dbs, localBranches)?.name ?? dbNameOfBranch(branch, dbs, naming)));

  // The names of two branches can make the same one, and a new branch can have the old name of a renamed one.
  const found = dbs.find((db) => db.name === dbName);
  const owner = branchById(found?.meta ?? {}, localBranches);

  const isOthers =
    dbName !== branch &&
    ((found !== undefined && (found.usedElsewhere || !isMadeForBranch(found))) ||
      ![null, undefined, branch].includes(holders.get(dbName)?.branch) ||
      (found !== undefined && isOtherClones(found, branch)) ||
      ((found?.branchDeleted ? found.meta.worktreeBranch !== branch : owner !== undefined && owner !== branch) &&
        localBranches?.has(branch) === true));

  return {
    branch: holders.get(dbName)?.branch ?? branchNow(found?.meta ?? {}, localBranches) ?? null,
    branches: dbs.flatMap(({ meta, name }) => {
      const worktree = holders.get(name);
      const holder = worktree ? (worktree.branch ?? name) : branchOfPrimary(name, meta, localBranches);

      return name === own || holder === undefined ? [] : [holder];
    }),
    dbName,
    exists: has(dbName) && !isOthers,
    isElsewhere: found?.usedElsewhere ?? false,
    isPrimary: worktrees.some((worktree) => worktree.branch === branch && worktree.isMain && worktree.token === null),
    path: holders.get(dbName)?.path ?? null,
  };
}

/** A worktree's link identity plus its repo's {@link LinkContext}. */
export interface WorktreeLinkState {
  context: LinkContext;
  identity: WorktreeIdentity;
}

/**
 * {@link WorktreeLinkState} for `worktreePath`, writing its token when it has none. Never
 * throws: when git can't answer (not a repo, a path that is gone) it reports no token,
 * and callers fall back to the name the branch derives.
 */
export async function worktreeLinkState(worktreePath: string): Promise<WorktreeLinkState> {
  try {
    const identity = await ensureWorktreeToken(await readWorktreeIdentity(worktreePath));

    return { context: await linkContextAt(identity.path), identity };
  } catch {
    return { context: { liveWorktrees: new Map() }, identity: { branch: null, path: worktreePath, token: null } };
  }
}

/**
 * The database `matchWorktreeDb` picks for the worktree at `worktreePath` on `branch`, by what the server and git say now
 * (`override`: an explicit `--branch`, which names the database directly and records no link), and the link to record on
 * it. `readState` is injectable for tests.
 */
export async function worktreeDbAt(
  { connector, naming }: Pick<WorktreeOpsContext, "connector" | "naming">,
  worktreePath: string,
  branch: string,
  { override, readState = worktreeLinkState }: { override?: string; readState?: (path: string) => Promise<WorktreeLinkState> } = {}
): Promise<{ dbName: string; link: WorktreeLink | null }> {
  const [{ context, identity }, dbs] = await Promise.all([readState(worktreePath), listBranchDbs(connector, naming, worktreePath)]);
  const { dbName } = matchWorktreeDb({ ...identity, branch }, dbs, context, naming, override);

  const link =
    identity.token === null || override !== undefined
      ? null
      : worktreeLinkFor(
          { ...identity, branch, token: identity.token },
          context.localBranches && ownBranchId(branch, context.localBranches, dbs, dbName)
        );

  return { dbName, link };
}

/**
 * The existing database of `target`, one of the listed `worktrees` (as
 * `listWorktreesWithTokens` gives them): the one linked to it, else the one its branch
 * derives — null when it has none yet, or another worktree or clone holds that name. Read-only.
 */
export async function listedWorktreeDb(
  connector: PgConnector,
  naming: NamingConfig,
  worktrees: ReadonlyArray<WorktreeInfo & { token?: string | null }>,
  target: WorktreeInfo
): Promise<string | null> {
  const listed = worktrees.map((worktree) => ({ ...worktree, token: worktree.token ?? null }));
  const [dbs, localBranches] = await Promise.all([listBranchDbs(connector, naming, target.path), listLocalBranches(target.path)]);

  for (const [dbName, worktree] of assignWorktreeDbs(listed, dbs, naming, localBranches)) {
    if (worktree.path === target.path) {
      return dbName;
    }
  }

  return null;
}
