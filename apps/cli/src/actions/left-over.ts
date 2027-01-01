/**
 * The databases that a removed worktree or a deleted branch left behind: finding them, dropping one, and what `new` does with
 * them by itself. Which ones those are is core's decision (`judgeOrphans`), made again for each right before its drop.
 */
import { homedir } from "node:os";

import type { LocalBranches } from "@branchkit/core/branch-id";
import { codeOf, type ErrorCode, messageOf } from "@branchkit/core/errors";
import { type SkippedDb, skipMessage, type SkipReason } from "@branchkit/core/orphans";
import type { DbWithMeta } from "@branchkit/core/worktree-link";
import {
  type CheckpointInfo,
  dropCheckpoint,
  dropWorktreeDb,
  isObjectInUse,
  listCheckpoints,
  listWorktreeDbsWithMeta,
  noteLeftOver,
} from "@branchkit/core/worktree-ops";
import { judgeBranchDbs } from "@branchkit/node/left-over";

import { listBackends } from "../connections";
import type { CliContext } from "../context";
import { plural, tilde } from "../output/text";

/** A database that was dropped, with the labels of the checkpoints that went with it. */
export interface Dropped {
  checkpoints: string[];
  name: string;
}

export interface Failed {
  code: ErrorCode;
  error: string;
  name: string;
}

/** A database that is left alone. */
export interface Skipped {
  message: string;
  name: string;
  /** `changed`: while the question was open; `claimed`: a worktree or a branch has it; `missing`: there is no such branch database. */
  reason: SkipReason | "changed" | "claimed" | "missing";
}

/** The branch databases that no worktree or branch has, at one moment. */
export interface Found {
  checkpoints: CheckpointInfo[];
  /** All branch databases, as they are on the server. */
  dbs: DbWithMeta[];
  localBranches: LocalBranches;
  orphans: DbWithMeta[];
  skipped: Skipped[];
  /** Where the worktrees are that went on with another branch, by the name of the database in `orphans` that was made for them. */
  switched: ReadonlyMap<string, string>;
}

const inUseMessage = (clients: string[]): string => `${plural(clients.length, "open connection")} (${[...new Set(clients)].join(", ")})`;

/** The state of things right now. One whose worktree is still there is only among the orphans when it is in `names`. The databases are read before the worktrees: one that is made meanwhile then has its worktree too. */
export async function lookForLeftOver(context: CliContext, names: string[]): Promise<Found> {
  const { connector } = context.ctx;

  const [dbs, checkpoints, backends] = await Promise.all([
    listWorktreeDbsWithMeta(connector, context.naming),
    listCheckpoints(connector, context.naming),
    listBackends(connector),
  ]);

  // A connection to what is dropped along with a database, its shadow or a checkpoint, is one to that database.
  const parents = new Map([
    ...checkpoints.map(({ dbName, of }) => [dbName, of] as const),
    ...dbs.flatMap(({ meta, name }) => (meta.shadowOf === undefined ? [] : [[name, meta.shadowOf] as const])),
  ]);

  const clients = new Map<string, string[]>();

  for (const { application, database } of backends) {
    const parent = parents.get(database);
    const client = `${application || "unnamed"}${parent === undefined ? "" : ` in ${database}`}`;

    clients.set(parent ?? database, [...(clients.get(parent ?? database) ?? []), client]);
  }

  const { localBranches, orphans, skipped } = await judgeBranchDbs(context.mainWorktreeRoot, context.naming, dbs, new Set(clients.keys()));
  const isAsked = ({ db, reason }: SkippedDb): boolean => reason === "switched" && names.includes(db.name);
  const switched = skipped.filter(isAsked);

  return {
    checkpoints,
    dbs,
    localBranches,
    orphans: [...orphans, ...switched.map(({ db }) => db)],
    skipped: skipped
      .filter((skip) => !isAsked(skip))
      .map(({ db, detail, reason }) => ({
        message:
          reason === "in-use"
            ? inUseMessage(clients.get(db.name) as string[])
            : `${skipMessage(reason, detail === null ? null : tilde(detail, homedir()))}${reason === "switched" ? `. \`branchkit prune ${db.name}\` drops it` : ""}`,
        name: db.name,
        reason,
      })),
    switched: new Map(switched.map(({ db, detail }) => [db.name, detail as string])),
  };
}

export const checkpointsOf = (found: Found, name: string): CheckpointInfo[] =>
  found.checkpoints.filter((checkpoint) => checkpoint.of === name);

/** All that was shown of a database: a drop is for exactly that. */
const fingerprint = (found: Found, db: DbWithMeta): string =>
  JSON.stringify([db.meta, checkpointsOf(found, db.name).map((checkpoint) => [checkpoint.name, checkpoint.savedAt])]);

const isMissing = (name: string): Skipped => ({ message: "there is no branch database with this name", name, reason: "missing" });

/** Why the database called `name` is not one to drop. */
export const whyNot = (found: Found, name: string): Skipped =>
  found.skipped.find((other) => other.name === name) ??
  (found.dbs.some((db) => db.name === name) ? { message: "a worktree or a branch uses it", name, reason: "claimed" } : isMissing(name));

/** Why `db`, shown as in `before`, is no longer one to drop; null when it still is. */
function changedSince(before: Found, db: DbWithMeta, now: Found): Skipped | null {
  const current = now.orphans.find((orphan) => orphan.name === db.name);

  if (current === undefined) {
    return whyNot(now, db.name);
  }

  return fingerprint(before, db) === fingerprint(now, current)
    ? null
    : { message: "it changed after it was listed", name: db.name, reason: "changed" };
}

/** What a drop of `name` that failed with `error` comes to: left alone while something is connected to it, failed for the rest. */
export const notDropped = (error: unknown, name: string): { dropped: null; failed: Failed[]; skipped: Skipped | null } =>
  isObjectInUse(error)
    ? { dropped: null, failed: [], skipped: { message: "something is connected to it", name, reason: "in-use" } }
    : { dropped: null, failed: [{ error: messageOf(error), code: codeOf(error), name }], skipped: null };

/** Drop `db` of `found` with its checkpoints, if it is still one to drop. Never throws: what could not be done is in the result. */
export async function dropLeftOver(
  context: CliContext,
  found: Found,
  db: DbWithMeta,
  names: string[] = []
): Promise<{ dropped: Dropped | null; failed: Failed[]; skipped: Skipped | null }> {
  const { ctx } = context;

  try {
    const skipped = changedSince(found, db, await lookForLeftOver(context, names));

    if (skipped !== null) {
      return { dropped: null, failed: [], skipped };
    }

    // Not forced: when something connected just now, or this role can't see that it did, Postgres refuses.
    if (!(await dropWorktreeDb(ctx, db.name, { force: false }))) {
      return { dropped: null, failed: [], skipped: isMissing(db.name) };
    }
  } catch (error) {
    return notDropped(error, db.name);
  }

  const checkpoints: string[] = [];
  const failed: Failed[] = [];

  for (const checkpoint of checkpointsOf(found, db.name)) {
    try {
      await dropCheckpoint(ctx, db.name, checkpoint.name, { force: false });
      checkpoints.push(checkpoint.name);
    } catch (error) {
      failed.push({ error: messageOf(error), code: codeOf(error), name: checkpoint.dbName });
    }
  }

  return { dropped: { checkpoints, name: db.name }, failed, skipped: null };
}

/** How long a database is left over before `new` drops it, where that is turned on. */
export const DAYS_KEPT = 7;
const MS_KEPT = DAYS_KEPT * 24 * 60 * 60 * 1000;

/** When a database was first seen to be left over; null when that is not known, or not a date. */
function leftOverSince({ leftOverSince: since }: DbWithMeta["meta"]): number | null {
  const at = Date.parse(since ?? "");

  return Number.isNaN(at) ? null : at;
}

/** What `new` did with the left-over databases, and what is still there. */
export interface Swept {
  dropped: Dropped[];
  failed: Failed[];
  /** `dropsAt`: when `new` drops it by itself; null for one that only `prune` drops. */
  leftOver: Array<{ dropsAt: string | null; name: string }>;
  /** The ones in `leftOver` that `new` did not know of yet. */
  noticed: string[];
  /** The folder of their worktree was deleted, but git still lists it: nothing is done with them until it doesn't. */
  unpruned: Skipped[];
}

/**
 * Look for left-over databases, and say which there are. With `autoPrune` on, also note since when each is, and drop the ones
 * that have been for {@link DAYS_KEPT} days. Not one with rows that a merge left behind: those are nowhere else.
 */
export async function sweepLeftOver(context: CliContext): Promise<Swept> {
  const { ctx, settings } = context;
  const autoPrune = settings.saved?.autoPrune;
  const found = await lookForLeftOver(context, []);
  const swept: Swept = { dropped: [], failed: [], leftOver: [], noticed: [], unpruned: [] };
  const goes = new Set(autoPrune ? found.orphans.filter(({ meta }) => meta.leftBehind === undefined).map(({ name }) => name) : []);
  // What another clone or another project noted is not ours to change.
  const theirs = new Set(found.skipped.filter(({ reason }) => reason === "clone" || reason === "project").map(({ name }) => name));
  const now = Date.now();

  for (const db of found.dbs) {
    const { meta, name } = db;
    const isNoted = goes.has(name) ? leftOverSince(meta) !== null : meta.leftOverSince !== undefined;

    if (theirs.has(name) || goes.has(name) === isNoted) {
      continue;
    }

    // One that is in use, or has its worktree back, starts again.
    const since = isNoted ? null : new Date(now).toISOString();

    try {
      if ((await noteLeftOver(ctx, db, since)) && since !== null) {
        swept.leftOver.push({ dropsAt: new Date(now + MS_KEPT).toISOString(), name });
        swept.noticed.push(name);
      }
    } catch (error) {
      swept.failed.push({ error: messageOf(error), code: codeOf(error), name });
    }
  }

  for (const db of found.orphans) {
    const { meta, name } = db;
    const since = leftOverSince(meta);

    if (!goes.has(name)) {
      swept.leftOver.push({ dropsAt: null, name });
      continue;
    }

    if (since === null) {
      continue;
    }

    const dropsAt = since + MS_KEPT;

    if (dropsAt > now) {
      swept.leftOver.push({ dropsAt: new Date(dropsAt).toISOString(), name });
      continue;
    }

    const { dropped, failed } = await dropLeftOver(context, found, db);

    swept.dropped.push(...(dropped === null ? [] : [dropped]));
    swept.failed.push(...failed);
  }

  return autoPrune ? { ...swept, unpruned: found.skipped.filter(({ reason }) => reason === "unpruned") } : swept;
}
