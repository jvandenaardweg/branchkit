/**
 * `branchkit cleanup` — list the branch databases whose worktree is gone, and drop them with their checkpoints
 * after a yes. Which ones those are is core's decision (`judgeOrphans`), made again for each right before its
 * drop: the question can stay open for a long time.
 */
import { homedir } from "node:os";

import { judgeOrphans, type SkipReason } from "@branchkit/core/orphans";
import type { DbWithMeta } from "@branchkit/core/worktree-link";
import {
  type CheckpointInfo,
  dropCheckpoint,
  dropWorktreeDb,
  listCheckpoints,
  listWorktreeDbsWithMeta,
} from "@branchkit/core/worktree-ops";
import { databaseSizeBytes } from "@branchkit/node/pg-client";
import { listLocalBranches } from "@branchkit/node/worktree-link";
import { listWorktreeRecords, worktreeStillAt } from "@branchkit/node/worktree-records";

import { confirmed, type Globals, type Io, print, progress } from "./commands";
import { listBackends } from "./connections";
import { type CliContext, withContext } from "./context";
import { escaped } from "./diff-lines";
import { table } from "./text-width";
import { formatAge, formatSize, plural, tilde } from "./tree";

/** A database to drop, as it is shown and as `--json` has it. */
export interface Orphan {
  /** The branch its worktree had; null when that was on a detached HEAD. */
  branch: string | null;
  /** Null when git can't say. */
  branchExists: boolean | null;
  /** Labels of the checkpoints that are dropped with it. */
  checkpoints: string[];
  clonedAt: string | null;
  name: string;
  sizeBytes: number | null;
  worktreePath: string | null;
}

/** A database that is left alone. */
export interface Skipped {
  message: string;
  name: string;
  /** `changed`, `claimed` and `dropped`: what happened to it while the question was open. */
  reason: SkipReason | "changed" | "claimed" | "dropped";
}

interface Found {
  checkpoints: CheckpointInfo[];
  names: Set<string>;
  orphans: DbWithMeta[];
  skipped: Skipped[];
}

/** Why a database is left alone, and what to do about it where there is something. */
function skipMessage(reason: SkipReason, detail: string | null, clients: string[], home: string): string {
  const where = tilde(detail ?? "", home);
  return {
    absent: `its worktree ${where} is locked, and its folder is not there now`,
    clone: `made for a worktree of another clone: ${where}`,
    "in-use": `${plural(clients.length, "open connection")} (${[...new Set(clients)].join(", ")})`,
    older: "made by an older Branchkit, which did not record the clone it is for",
    pinned: "pinned",
    project: `belongs to another project, whose base is ${where}`,
    unlinked: "nothing records which worktree it was made for",
    unpruned: `the folder of its worktree is gone, but git still lists it: ${where}. If you deleted it, run \`git worktree prune\` first`,
    unreadable: `git can't read what is in the folder of its worktree: ${where}`,
  }[reason];
}

/** The state of things right now. The databases are read before the worktrees: one that is made meanwhile then has its worktree too. */
async function look(context: CliContext): Promise<Found> {
  const { connector } = context.ctx;
  const [dbs, checkpoints, backends] = await Promise.all([
    listWorktreeDbsWithMeta(connector, context.naming),
    listCheckpoints(connector, context.naming),
    listBackends(connector),
  ]);
  const { repo, worktrees } = await listWorktreeRecords(context.mainWorktreeRoot);
  const tokens = new Set(worktrees.map((worktree) => worktree.token));
  const folders = new Map<string, "clone" | "unreadable">();
  for (const { meta, name } of dbs) {
    if (meta.worktreePath !== undefined && meta.worktreeToken !== undefined && !tokens.has(meta.worktreeToken)) {
      const still = await worktreeStillAt(meta.worktreePath, meta.worktreeToken);
      if (still !== null) {
        folders.set(name, still);
      }
    }
  }
  // A connection to what is dropped along with a database, its shadow or a checkpoint, is one to that database.
  const parents = new Map([
    ...checkpoints.map(({ dbName, of }) => [dbName, of] as const),
    ...dbs.flatMap(({ meta, name }) => (meta.shadowOf === undefined ? [] : [[name, meta.shadowOf] as const])),
  ]);
  const clients = backends.map(({ application, database }) => {
    const parent = parents.get(database);
    return { database: parent ?? database, name: `${application || "unnamed"}${parent === undefined ? "" : ` in ${database}`}` };
  });
  const connected = new Set(clients.map((client) => client.database));
  const { orphans, skipped } = judgeOrphans({ connected, dbs, folders, naming: context.naming, repo, worktrees });
  return {
    checkpoints,
    names: new Set(dbs.map((db) => db.name)),
    orphans,
    skipped: skipped.map(({ db, detail, reason }) => {
      const names = clients.filter((client) => client.database === db.name).map((client) => client.name);
      return { message: skipMessage(reason, detail, names, homedir()), name: db.name, reason };
    }),
  };
}

const checkpointsOf = (found: Found, name: string): CheckpointInfo[] => found.checkpoints.filter((checkpoint) => checkpoint.of === name);

/** All that was shown of a database: a drop is for exactly that. */
const fingerprint = (found: Found, db: DbWithMeta): string =>
  JSON.stringify([db.meta, checkpointsOf(found, db.name).map((checkpoint) => [checkpoint.name, checkpoint.savedAt])]);

/** Why `db`, shown as in `before`, is no longer one to drop; null when it still is. */
function changedSince(before: Found, db: DbWithMeta, now: Found): Skipped | null {
  const { name } = db;
  const current = now.orphans.find((orphan) => orphan.name === name);
  if (current !== undefined) {
    return fingerprint(before, db) === fingerprint(now, current)
      ? null
      : { message: "it changed after it was listed", name, reason: "changed" };
  }
  const skipped = now.skipped.find((other) => other.name === name);
  if (skipped !== undefined) {
    return skipped;
  }
  return now.names.has(name)
    ? { message: "a worktree uses it now", name, reason: "claimed" }
    : { message: "something else dropped it already", name, reason: "dropped" };
}

const describeOrphans = (orphans: Orphan[], home: string, now: number): string[] =>
  orphans.flatMap(({ branch, branchExists, checkpoints, clonedAt, name, sizeBytes, worktreePath }) => {
    const facts = [
      sizeBytes === null ? null : formatSize(sizeBytes),
      clonedAt === null ? null : `created ${formatAge(clonedAt, now)}`,
      branch === null ? null : `branch ${escaped(branch)}${branchExists === null ? "" : branchExists ? " still exists" : " is gone too"}`,
    ];
    return [
      `  ${escaped(name)}`,
      `    ${facts.filter((fact) => fact !== null).join(" · ")}`,
      ...(worktreePath === null ? [] : [`    worktree was ${escaped(tilde(worktreePath, home))}`]),
      ...(checkpoints.length === 0 ? [] : [`    with its ${plural(checkpoints.length, "checkpoint")}: ${escaped(checkpoints.join(", "))}`]),
    ];
  });

const describeSkipped = (skipped: Skipped[]): string[] =>
  skipped.length === 0 ? [] : ["", "Left alone:", table(skipped.map(({ message, name }) => [`  ${escaped(name)}`, escaped(message)]))];

/** `2 databases and 1 checkpoint`. */
const count = (databases: number, checkpoints: number): string =>
  `${plural(databases, "database")}${checkpoints === 0 ? "" : ` and ${plural(checkpoints, "checkpoint")}`}`;

/** Postgres's code for a database that has clients. */
const OBJECT_IN_USE = "55006";

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

export function runCleanup(globals: Globals, io: Io, opts: { dryRun?: boolean } = {}): Promise<void> {
  return withContext(globals, progress(io), async (context) => {
    const { ctx } = context;
    const status = (line: string | null): void => (globals.json ? undefined : io.status?.(line));
    const [found, localBranches] = await Promise.all([look(context), listLocalBranches(context.mainWorktreeRoot)]);
    const orphans = await Promise.all(
      found.orphans.map(async ({ meta, name }): Promise<Orphan> => ({
        branch: meta.worktreeBranch ?? null,
        branchExists: meta.worktreeBranch === undefined ? null : (localBranches?.has(meta.worktreeBranch) ?? null),
        checkpoints: checkpointsOf(found, name).map((checkpoint) => checkpoint.name),
        clonedAt: meta.clonedAt ?? null,
        name,
        sizeBytes: await databaseSizeBytes(ctx.connector, name),
        worktreePath: meta.worktreePath ?? null,
      }))
    );
    const listing = [
      ...(orphans.length === 0
        ? [found.skipped.length === 0 ? "nothing to clean up: no branch database has lost its worktree" : "nothing to drop"]
        : [`${plural(orphans.length, "database")} whose worktree is gone:`, "", ...describeOrphans(orphans, homedir(), Date.now())]),
      ...describeSkipped(found.skipped),
    ];
    if (opts.dryRun || orphans.length === 0) {
      print(globals, io, { dropped: [], failed: [], orphans, skipped: found.skipped }, listing.join("\n"));
      return;
    }
    for (const line of [...listing, ""]) {
      io.err(line);
    }
    const total = count(
      orphans.length,
      orphans.reduce((sum, orphan) => sum + orphan.checkpoints.length, 0)
    );
    if (!(await confirmed(globals, io, `This DROPS ${total}. There is no backup of them.`))) {
      return;
    }

    const dropped: Array<{ checkpoints: string[]; name: string }> = [];
    const failed: Array<{ error: string; name: string }> = [];
    const skipped = [...found.skipped];
    for (const [index, db] of found.orphans.entries()) {
      status(`dropping ${index + 1} of ${orphans.length}: ${escaped(db.name)}`);
      try {
        const change = changedSince(found, db, await look(context));
        if (change !== null) {
          skipped.push(change);
          continue;
        }
        // Not forced: when something connected just now, or this role can't see that it did, Postgres refuses.
        await dropWorktreeDb(ctx, db.name, { force: false });
      } catch (error) {
        if ((error as { code?: unknown }).code === OBJECT_IN_USE) {
          skipped.push({ message: "something is connected to it", name: db.name, reason: "in-use" });
          continue;
        }
        failed.push({ error: messageOf(error), name: db.name });
        continue;
      }
      const checkpoints: string[] = [];
      for (const checkpoint of checkpointsOf(found, db.name)) {
        try {
          await dropCheckpoint(ctx, db.name, checkpoint.name);
          checkpoints.push(checkpoint.name);
        } catch (error) {
          failed.push({ error: messageOf(error), name: checkpoint.dbName });
        }
      }
      dropped.push({ checkpoints, name: db.name });
    }
    status(null);

    const late = skipped.slice(found.skipped.length);
    const human = [
      `dropped ${count(
        dropped.length,
        dropped.reduce((sum, db) => sum + db.checkpoints.length, 0)
      )}`,
      ...dropped.map(
        ({ checkpoints, name }) =>
          `  ${escaped(name)}${checkpoints.length === 0 ? "" : ` with checkpoints: ${escaped(checkpoints.join(", "))}`}`
      ),
      // The others are in the list above the question.
      ...describeSkipped(late),
      ...(failed.length === 0 ? [] : ["", "Not dropped:", table(failed.map(({ error, name }) => [`  ${escaped(name)}`, escaped(error)]))]),
    ];
    print(globals, io, { dropped, failed, orphans, skipped }, human.join("\n"));
    if (failed.length > 0) {
      throw new Error(`${plural(failed.length, "database")} could not be dropped`);
    }
  });
}
