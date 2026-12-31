/**
 * What is done to the database of a branch: it is made, forked, reset or dropped, or its checkout goes to the base. The
 * commands and the interactive view both do it with these. Nothing here asks or prints: what there is to say is in the
 * result, or an event of the context.
 */
import { homedir } from "node:os";

import { RefusalError } from "@branchkit/core/errors";
import { readSnapshotDataFreshness, type SnapshotDataFreshness } from "@branchkit/core/snapshot-freshness";
import { dbNameOfBranch, type WorktreeLink } from "@branchkit/core/worktree-link";
import {
  assertBaseExists,
  dropCheckpointsOf,
  dropWorktreeDb,
  forkWorktreeDb,
  readDbMetas,
  refreshSnapshot,
} from "@branchkit/core/worktree-ops";
import { provisionWorktreeDb } from "@branchkit/core/worktree-provision";
import { type Checkout, findBranchDb, listBranchDbs, readCheckout, settleCheckout } from "@branchkit/node/checkout";
import {
  forgetBaseChoice,
  forgetBranchDb,
  readWorktreeIdentity,
  recordBaseChoice,
  recordBranchDb,
  releaseBranchDb,
  type WorktreeIdentityInfo,
  worktreeLinkAt,
} from "@branchkit/node/worktree-link";

import { type CliContext, mainBranch, shownSettings } from "../context";
import type { RedirectResult } from "../env-refs";
import { hasHook } from "../git-hook";
import { tilde } from "../output/text";
import { DEFAULT_ENV_KEY, readSettings, writeSettings } from "../settings";
import { assertEnvWritable, familyAt, pointWorktreeAt, redirectWorktree } from "./env-files";

/** Two lines: that this branch works on the base, then what to do instead. */
export const worksOnBaseError = ({ mainWorktreeRoot, naming }: CliContext, branch: string | null, instead: string): RefusalError =>
  new RefusalError(
    `${mainWorktreeRoot} is the primary checkout, where ${branch ?? "a detached HEAD"} works on the base database ${naming.baseDbName}\n${instead}`,
    { code: "PRIMARY_CHECKOUT" }
  );

export const OTHER_BRANCH =
  "Any other branch can have its own: `git switch -c <branch>` here, or `git worktree add <path> -b <branch>`, then `branchkit new` on it";

/** For a database that another clone works with: from here, nobody can tell what that would mean there. */
export const elsewhereError = (dbName: string): RefusalError =>
  new RefusalError(`${dbName} belongs to another clone of this repository`, { code: "WRONG_CHECKOUT" });

export async function assertNotElsewhere({ ctx, mainWorktreeRoot }: CliContext, dbName: string): Promise<void> {
  if ((await findBranchDb(ctx, mainWorktreeRoot, dbName)).isElsewhere) {
    throw elsewhereError(dbName);
  }
}

/** A checkout, with the branch that it is on. */
type Place = Pick<WorktreeIdentityInfo, "branch" | "path">;

/**
 * Refuses when `expected` is not the database of the checkout at `path` any more: after that was looked up, its branch was
 * switched, and `expected` is another branch's, or its database was dropped and it may have chosen the base. Returns what
 * the checkout is on.
 */
export async function assertStillOn({ ctx }: CliContext, path: string, expected: string): Promise<Place> {
  const checkout = await settleCheckout(ctx, path);

  if (checkout.state !== "own" || checkout.dbName !== expected) {
    throw new RefusalError(`${tilde(path, homedir())} does not use ${expected} any more — nothing done`, { code: "CHANGED_MEANWHILE" });
  }

  return checkout.identity;
}

/** What was provisioned, and which settings now lead to it. */
export interface Provisioned extends RedirectResult {
  database: string;
  envFile: string;
  url: string;
}

const madeAlready = (dbName: string): string => `${dbName} is there, but no env file leads to it. Switch back and run \`branchkit new\``;

/** Refuses when the checkout is not on its branch any more, which a database is for: a copy takes a while, and there can be a `git switch` meanwhile. */
async function assertNotSwitched({ branch, path }: Place, instead: string): Promise<WorktreeIdentityInfo> {
  const now = await readWorktreeIdentity(path);

  if (now.branch !== branch) {
    const [from, to] = [branch, now.branch].map((name) => name ?? "a detached HEAD");

    throw new RefusalError(`${tilde(path, homedir())} was switched from ${from} to ${to} meanwhile — ${instead}`, {
      code: "CHANGED_MEANWHILE",
    });
  }

  return now;
}

/**
 * What ties `dbName` to the checkout of `place`. Refuses when that is on another branch by now, and when another worktree made
 * the database after this one was given its name.
 */
async function claimDb(context: CliContext, dbName: string, place: Place): Promise<WorktreeLink | undefined> {
  const dbs = await listBranchDbs(context.ctx.connector, context.naming, place.path);

  await assertNotSwitched(place, "nothing was cloned. Switch back and run it again");

  await readCheckout(context.ctx, place.path);

  return (await worktreeLinkAt(place.path, dbs, dbName)) ?? undefined;
}

/**
 * Clone (or with `destructive`, re-clone) `dbName` for the branch of `place`, and point the env files there to it. Callers
 * check that these can be written before they do anything.
 */
async function provisionAt(context: CliContext, dbName: string, place: Place, destructive: boolean): Promise<Provisioned> {
  const { path } = place;
  const link = await claimDb(context, dbName, place);

  const { connectionString: url } = await provisionWorktreeDb(context.ctx, dbName, {
    connectionStringForDb: context.connectionStringForDb,
    destructive,
    injection: { mode: "display" },
    link,
    shadowDb: false,
    worktreePath: path,
  });

  await assertNotSwitched(place, madeAlready(dbName));
  const pointed = await pointWorktreeAt(context, dbName, path);

  await forgetBaseChoice(path);

  return { database: dbName, url, ...pointed };
}

/**
 * The state of the snapshot that a clone started at `startedAt` was made of. Up to date when the
 * clone brought it up to date, whatever Postgres' write statistics say: they lag some seconds. Null when it can't be read:
 * the clone is there.
 */
async function clonedSnapshot({ ctx, naming }: CliContext, startedAt: number): Promise<SnapshotDataFreshness | null> {
  const freshness = await readSnapshotDataFreshness(ctx.connector, naming).catch(() => null);
  const updated = freshness?.snapshotAt && Date.parse(freshness.snapshotAt) >= startedAt;

  return updated ? { ...freshness, changedRows: null, state: "fresh" } : freshness;
}

/** Save the setup that this command works with, unless there is one already. `why`: what goes wrong without. */
export async function saveSetup(context: CliContext, why: string): Promise<void> {
  const { allowRemote, ctx, naming, settingsFile } = context;

  if (readSettings(settingsFile) !== null) {
    return;
  }

  // What is saved goes before the env files: a typo would stay when it is corrected there.
  await assertBaseExists(ctx);

  writeSettings(settingsFile, {
    allowRemote: allowRemote || undefined,
    envKey: DEFAULT_ENV_KEY,
    url: context.connectionStringForDb(naming.baseDbName),
  });

  ctx.onEvent({ data: `note: saved the setup in ${shownSettings(context)}: ${why}`, type: "log" });
}

/**
 * What a new database takes first in the primary checkout: that its branch gets a database there, and is not the one whose work
 * the base has. Returns that branch.
 */
async function claimBranch(context: CliContext): Promise<string> {
  const { ctx, mainWorktreeRoot, naming } = context;
  const { branch } = await readWorktreeIdentity(mainWorktreeRoot);
  const main = await mainBranch(context);

  if (branch === null || branch === main) {
    throw worksOnBaseError(context, branch, OTHER_BRANCH);
  }

  if (main === null) {
    throw new RefusalError(
      `git doesn't say which branch is the main one, and that one keeps the base database ${naming.baseDbName}\nTell it once: \`git config init.defaultBranch <branch>\``,
      { code: "NO_MAIN_BRANCH" }
    );
  }

  assertEnvWritable(context, mainWorktreeRoot);
  // The env file that changes now can be the only one that names the base.
  await saveSetup(context, "the env file here goes with the branch from now on");
  const dbs = await listBranchDbs(ctx.connector, naming, mainWorktreeRoot);

  await recordBranchDb(mainWorktreeRoot, branch, dbs, dbNameOfBranch(branch, dbs, naming));

  return branch;
}

interface Created extends Provisioned {
  /** Set when it was there already, with since when. */
  existing: { clonedAt: string | null } | null;
  /** Its env file is that of the primary checkout, and no git hook has that follow a `git switch` yet. */
  needsHook: boolean;
  /** What it is a copy of; null for a fork, and when it was there already. */
  snapshot: SnapshotDataFreshness | null;
}

/**
 * Give `checkout` a database of its own, unless it has one, and point its env files there. `from`: the database to fork
 * instead of the snapshot. `fresh`: rebuild the snapshot in full first, where a clone copies only base's changed rows into it.
 */
export async function createBranchDb(
  context: CliContext,
  checkout: Checkout,
  opts: { fresh?: boolean; from?: string } = {}
): Promise<Created> {
  const { path } = checkout.identity;

  if ("refusal" in checkout) {
    throw checkout.refusal;
  }

  if (checkout.state !== "primary") {
    return { ...(await makeDb(context, checkout.dbName, checkout.identity, opts)), needsHook: false };
  }

  const branch = await claimBranch(context);

  try {
    const { dbName } = await settleCheckout(context.ctx, path);

    if (dbName === null) {
      throw worksOnBaseError(context, branch, "It was switched to another branch meanwhile");
    }

    // A hook that can't be read is no reason to undo what was made.
    return { ...(await makeDb(context, dbName, { branch, path }, opts)), needsHook: !(await hasHook(path).catch(() => false)) };
  } catch (error) {
    await forgetBranchDb(path, branch);

    throw error;
  }
}

async function makeDb(
  context: CliContext,
  dbName: string,
  place: Place,
  { fresh = false, from }: { fresh?: boolean; from?: string }
): Promise<Omit<Created, "needsHook">> {
  const { ctx } = context;

  assertEnvWritable(context, place.path);
  const existing = from === undefined ? (await readDbMetas(ctx.connector, [dbName])).get(dbName) : undefined;

  if (from !== undefined) {
    await forkWorktreeDb(ctx, from, dbName, await claimDb(context, dbName, place));
    await assertNotSwitched(place, madeAlready(dbName));
  } else if (fresh) {
    if (existing) {
      throw new RefusalError(`${dbName} already exists — \`reset --fresh\` replaces it with a clone of a fresh snapshot`, {
        code: "ALREADY_EXISTS",
      });
    }

    await refreshSnapshot(ctx);
  }

  const startedAt = Date.now();
  const made = await provisionAt(context, dbName, place, false);

  return {
    ...made,
    existing: existing ? { clonedAt: existing.clonedAt ?? null } : null,
    snapshot: from === undefined && !existing ? await clonedSnapshot(context, startedAt) : null,
  };
}

/** Replace `dbName`, the database of the checkout at `path`, with a fresh clone. */
export async function resetBranchDb(
  context: CliContext,
  dbName: string,
  path: string,
  { fresh = false }: { fresh?: boolean } = {}
): Promise<Provisioned & { snapshot: SnapshotDataFreshness | null }> {
  const place = await assertStillOn(context, path, dbName);

  assertEnvWritable(context, path);

  if (fresh) {
    await refreshSnapshot(context.ctx);
  }

  const startedAt = Date.now();
  const made = await provisionAt(context, dbName, place, true);

  return { ...made, snapshot: await clonedSnapshot(context, startedAt) };
}

/** Drop a branch database and its checkpoints, whose names it returns. When the primary checkout uses it, that works on the base again. */
export async function dropBranchDb(context: CliContext, dbName: string): ReturnType<typeof dropCheckpointsOf> {
  const { ctx, mainWorktreeRoot, naming } = context;

  // The database first: its pin guard must refuse before any checkpoint is lost.
  await dropWorktreeDb(ctx, dbName);
  const checkpoints = await dropCheckpointsOf(ctx, dbName);
  const { branchDb } = await readWorktreeIdentity(mainWorktreeRoot);

  await releaseBranchDb(mainWorktreeRoot, dbName);

  if (branchDb === dbName) {
    await redirectWorktree(context, naming.baseDbName, mainWorktreeRoot, await familyAt(context, dbName, mainWorktreeRoot));
  }

  return checkpoints;
}

/** `identity` as if its worktree had chosen the base already: what is in the way of a database of its own is none for that. */
export const onBaseAnyhow = (identity: WorktreeIdentityInfo): WorktreeIdentityInfo => ({ ...identity, choseBase: true });

/**
 * Keep `checkout` on the base: remember that, and point its env files there. `isRemembered`: false in the primary checkout for
 * the main branch and a detached HEAD, which are always on it, and when git's config can't be written.
 */
export async function chooseBase(context: CliContext, checkout: Checkout): Promise<RedirectResult & { isRemembered: boolean }> {
  const { branch, isPrimary, path } = checkout.identity;
  const { baseDbName } = context.naming;

  if (checkout.state === "own") {
    // By the name of the database: the branch can be another one than that of the folder the command runs in.
    throw new RefusalError(
      `${branch ?? "this worktree"} has its own database, ${checkout.dbName} — \`branchkit rm ${checkout.dbName}\` drops it first`,
      { code: "HAS_OWN_DATABASE" }
    );
  }

  // Not its state: that is not "primary" while the branch still has a record of a database that is gone.
  if (isPrimary && branch !== null) {
    await forgetBranchDb(path, branch);
  }

  const main = await mainBranch(context);
  const isRemembered = (!isPrimary || ![null, main].includes(branch)) && (await recordBaseChoice(path));

  return { ...(await redirectWorktree(context, baseDbName, path)), isRemembered };
}
