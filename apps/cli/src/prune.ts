/**
 * `branchkit prune` — list the branch databases whose worktree is gone, or whose branch when it was made in the primary
 * checkout, and drop them with their checkpoints after a yes. Which ones those are is core's decision (`judgeOrphans`),
 * made again for each right before its drop: the question can stay open for a long time.
 */
import { homedir } from "node:os";

import { branchNow, carriersOf, isOfPrimary, type LocalBranches } from "@branchkit/core/branch-id";
import { messageOf } from "@branchkit/core/errors";
import { judgeOrphans, type SkipReason } from "@branchkit/core/orphans";
import type { DbWithMeta } from "@branchkit/core/worktree-link";
import {
  type CheckpointInfo,
  dropCheckpoint,
  dropWorktreeDb,
  isObjectInUse,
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
  /** The branch its worktree had, by the name it has now; null when that was on a detached HEAD. */
  branch: string | null;
  /** Null when git can't say: a branch that is not there was deleted, or renamed before it had an id. */
  branchExists: boolean | null;
  /** Labels of the checkpoints that are dropped with it. */
  checkpoints: string[];
  clonedAt: string | null;
  name: string;
  /** What `branch` was called when the database was linked to it; null when that has not changed. */
  renamedFrom: string | null;
  sizeBytes: number | null;
  /** Null for one that was made in the primary checkout. */
  worktreePath: string | null;
}

/** A database that is left alone. */
export interface Skipped {
  message: string;
  name: string;
  /** `changed`: while the question was open; `claimed`: a worktree or a branch has it; `missing`: there is no such branch database. */
  reason: SkipReason | "changed" | "claimed" | "missing";
}

interface Found {
  checkpoints: CheckpointInfo[];
  localBranches: LocalBranches;
  names: Set<string>;
  orphans: DbWithMeta[];
  skipped: Skipped[];
}

/** Why a database is left alone, and what to do about it where there is something. */
function skipMessage(reason: SkipReason, detail: string | null, clients: string[], home: string): string {
  const where = tilde(detail ?? "", home);
  return {
    absent: `its worktree ${where} is locked, and its folder is not there now`,
    clone: detail === null ? "another clone of the repo may use it too" : `made for a worktree of another clone: ${where}`,
    "in-use": `${plural(clients.length, "open connection")} (${[...new Set(clients)].join(", ")})`,
    older: "nothing records which clone it was made in, as with an older Branchkit",
    pinned: "pinned",
    primary: `the main checkout is on its branch: ${where}`,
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
  const { orphans, skipped } = judgeOrphans({
    connected: new Set(clients.keys()),
    dbs,
    folders,
    localBranches,
    naming: context.naming,
    repo,
    worktrees,
  });
  return {
    checkpoints,
    localBranches,
    names: new Set(dbs.map((db) => db.name)),
    orphans,
    skipped: skipped.map(({ db, detail, reason }) => ({
      message: skipMessage(reason, detail, clients.get(db.name) ?? [], homedir()),
      name: db.name,
      reason,
    })),
  };
}

const checkpointsOf = (found: Found, name: string): CheckpointInfo[] => found.checkpoints.filter((checkpoint) => checkpoint.of === name);

/** All that was shown of a database: a drop is for exactly that. */
const fingerprint = (found: Found, db: DbWithMeta): string =>
  JSON.stringify([db.meta, checkpointsOf(found, db.name).map((checkpoint) => [checkpoint.name, checkpoint.savedAt])]);

/** Why the database called `name` is not one to drop. */
const whyNot = (found: Found, name: string): Skipped =>
  found.skipped.find((other) => other.name === name) ??
  (found.names.has(name)
    ? { message: "a worktree or a branch uses it", name, reason: "claimed" }
    : { message: "there is no branch database with this name", name, reason: "missing" });

/** `found` for only the databases called `names`; all of it without any. */
function onlyNamed(found: Found, names: string[]): Found {
  if (names.length === 0) {
    return found;
  }
  const orphans = found.orphans.filter((db) => names.includes(db.name));
  const others = [...new Set(names)].filter((name) => !orphans.some((db) => db.name === name));
  return { ...found, orphans, skipped: others.map((name) => whyNot(found, name)) };
}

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

/** The branch of a database with `meta`: its name now, and whether it is there. */
function branchOf(meta: DbWithMeta["meta"], branches: LocalBranches): Pick<Orphan, "branch" | "branchExists" | "renamedFrom"> {
  const { worktreeBranch: recorded = null, worktreeBranchId: id } = meta;
  const branch = branchNow(meta, branches) ?? null;
  const renamedFrom = branch === recorded ? null : recorded;
  if (branch === null || branches.has(branch)) {
    return { branch, branchExists: branch === null ? null : true, renamedFrom };
  }
  // Git takes the id away with a branch that is deleted. Without one, or with copies that have it too, there is no telling.
  const isGone = id !== undefined && carriersOf(id, branches).length === 0;
  return { branch, branchExists: isGone ? false : null, renamedFrom };
}

function branchFact({ branch, branchExists, renamedFrom, worktreePath }: Orphan): string | null {
  if (branch === null) {
    return null;
  }
  const state =
    branchExists === null ? "was deleted or renamed" : branchExists ? "still exists" : worktreePath === null ? "is gone" : "is gone too";
  return `branch ${escaped(branch)} ${state}${renamedFrom === null ? "" : ` (it was called ${escaped(renamedFrom)})`}`;
}

const describeOrphans = (orphans: Orphan[], home: string, now: number): string[] =>
  orphans.flatMap((orphan) => {
    const { checkpoints, clonedAt, name, sizeBytes, worktreePath } = orphan;
    const facts = [
      sizeBytes === null ? null : formatSize(sizeBytes),
      clonedAt === null ? null : `created ${formatAge(clonedAt, now)}`,
      branchFact(orphan),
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
function count(dbs: Array<{ checkpoints: string[] }>): string {
  const checkpoints = dbs.flatMap((db) => db.checkpoints).length;
  return `${plural(dbs.length, "database")}${checkpoints === 0 ? "" : ` and ${plural(checkpoints, "checkpoint")}`}`;
}

/** Drops all it finds, or only the databases called `names`: so that a yes to an earlier list is not one to what came after it. */
export function runPrune(globals: Globals, io: Io, names: string[], opts: { dryRun?: boolean } = {}): Promise<void> {
  return withContext(globals, progress(io), async (context) => {
    const { ctx } = context;
    const found = onlyNamed(await look(context), names);
    const orphans = await Promise.all(
      found.orphans.map(async ({ meta, name }): Promise<Orphan> => ({
        ...branchOf(meta, found.localBranches),
        checkpoints: checkpointsOf(found, name).map((checkpoint) => checkpoint.name),
        clonedAt: meta.clonedAt ?? null,
        name,
        sizeBytes: await databaseSizeBytes(ctx.connector, name),
        worktreePath: isOfPrimary(meta) ? null : (meta.worktreePath ?? null),
      }))
    );
    const listing = [
      ...(orphans.length === 0
        ? [found.skipped.length === 0 ? "nothing to prune: no branch database has lost its worktree or branch" : "nothing to drop"]
        : [
            `${plural(orphans.length, "database")} whose worktree or branch is gone:`,
            "",
            ...describeOrphans(orphans, homedir(), Date.now()),
          ]),
      ...describeSkipped(found.skipped),
    ];
    if (opts.dryRun || orphans.length === 0) {
      print(globals, io, { dropped: [], failed: [], orphans, skipped: found.skipped }, listing.join("\n"));
      return;
    }
    for (const line of [...listing, ""]) {
      io.err(line);
    }
    if (!(await confirmed(globals, io, `This DROPS ${count(orphans)}. There is no backup of them.`))) {
      return;
    }

    const dropped: Array<{ checkpoints: string[]; name: string }> = [];
    const failed: Array<{ error: string; name: string }> = [];
    /** Left alone after the yes. */
    const late: Skipped[] = [];
    let current = "";
    io.err(`→ drop ${count(orphans)}`);
    io.loading?.(() => current);
    for (const [index, db] of found.orphans.entries()) {
      current = `${index + 1} of ${orphans.length}: ${escaped(db.name)}`;
      try {
        const change = changedSince(found, db, await look(context));
        if (change !== null) {
          late.push(change);
          continue;
        }
        // Not forced: when something connected just now, or this role can't see that it did, Postgres refuses.
        await dropWorktreeDb(ctx, db.name, { force: false });
      } catch (error) {
        if (isObjectInUse(error)) {
          late.push({ message: "something is connected to it", name: db.name, reason: "in-use" });
        } else {
          failed.push({ error: messageOf(error), name: db.name });
        }
        continue;
      }
      const checkpoints: string[] = [];
      for (const checkpoint of checkpointsOf(found, db.name)) {
        try {
          await dropCheckpoint(ctx, db.name, checkpoint.name, { force: false });
          checkpoints.push(checkpoint.name);
        } catch (error) {
          failed.push({ error: messageOf(error), name: checkpoint.dbName });
        }
      }
      dropped.push({ checkpoints, name: db.name });
    }
    io.loading?.(null);

    const human = [
      `dropped ${count(dropped)}`,
      ...dropped.map(
        ({ checkpoints, name }) =>
          `  ${escaped(name)}${checkpoints.length === 0 ? "" : ` with checkpoints: ${escaped(checkpoints.join(", "))}`}`
      ),
      // The others are in the list above the question.
      ...describeSkipped(late),
      ...(failed.length === 0 ? [] : ["", "Not dropped:", table(failed.map(({ error, name }) => [`  ${escaped(name)}`, escaped(error)]))]),
    ];
    print(globals, io, { dropped, failed, orphans, skipped: [...found.skipped, ...late] }, human.join("\n"));
    if (failed.length > 0) {
      throw new Error(`${plural(failed.length, "database")} could not be dropped`);
    }
  });
}
