/**
 * `branchkit prune` — list the branch databases whose worktree is gone, or whose branch when it was made in the primary
 * checkout, and drop them with their checkpoints after a yes. Which ones those are is core's decision (`judgeOrphans`),
 * made again for each right before its drop: the question can stay open for a long time.
 */
import { homedir } from "node:os";

import { branchNow, carriersOf, isOfPrimary, type LocalBranches } from "@branchkit/core/branch-id";
import { formatSize } from "@branchkit/core/format-size";
import type { DbWithMeta } from "@branchkit/core/worktree-link";
import { databaseSizeBytes } from "@branchkit/node/pg-client";

import {
  checkpointsOf,
  type Dropped,
  dropLeftOver,
  type Failed,
  type Found,
  lookForLeftOver,
  type Skipped,
  whyNot,
} from "../actions/left-over";
import { withContext } from "../context";
import { confirmed, type Globals, type Io, print, progress } from "../io";
import { escaped, formatAge, plural, quoted, tilde } from "../output/text";
import { table } from "../output/text-width";
import { leftBehindText } from "./target";

/** A database to drop, as it is shown and as `--json` has it. */
export interface Orphan {
  /** The branch its worktree had, by the name it has now; null when that was on a detached HEAD. */
  branch: string | null;
  /** Null when git can't say: a branch that is not there was deleted, or renamed before it had an id. */
  branchExists: boolean | null;
  /** Labels of the checkpoints that are dropped with it. */
  checkpoints: string[];
  clonedAt: string | null;
  /** How many of its rows the last merge into the base left behind: those are nowhere else. */
  leftBehind: number;
  name: string;
  /** What `branch` was called when the database was linked to it; null when that has not changed. */
  renamedFrom: string | null;
  sizeBytes: number | null;
  /** Null for one that was made in the primary checkout. */
  worktreePath: string | null;
}

/** `found` for only the databases called `names`; all of it without any. */
function onlyNamed(found: Found, names: string[]): Found {
  if (names.length === 0) {
    return found;
  }
  const orphans = found.orphans.filter((db) => names.includes(db.name));
  const others = [...new Set(names)].filter((name) => !orphans.some((db) => db.name === name));
  return { ...found, orphans, skipped: others.map((name) => whyNot(found, name)) };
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

/** `isThere`: its worktree is, on another branch. */
function branchFact({ branch, branchExists, renamedFrom, worktreePath }: Orphan, isThere: boolean): string | null {
  if (branch === null) {
    return null;
  }
  const state =
    branchExists === null
      ? "was deleted or renamed"
      : branchExists
        ? "still exists"
        : worktreePath === null || isThere
          ? "is gone"
          : "is gone too";
  return `branch ${escaped(branch)} ${state}${renamedFrom === null ? "" : ` (it was called ${escaped(renamedFrom)})`}`;
}

const describeOrphans = (orphans: Orphan[], { switched }: Found, base: string, home: string, now: number): string[] =>
  orphans.flatMap((orphan) => {
    const { checkpoints, clonedAt, name, sizeBytes, worktreePath } = orphan;
    const facts = [
      sizeBytes === null ? null : formatSize(sizeBytes),
      clonedAt === null ? null : `created ${formatAge(clonedAt, now)}`,
      branchFact(orphan, switched.has(name)),
    ];
    const warning = orphan.leftBehind === 0 ? null : leftBehindText(name, { leftBehind: String(orphan.leftBehind) }, base);
    return [
      `  ${escaped(name)}`,
      `    ${facts.filter((fact) => fact !== null).join(" · ")}`,
      ...(worktreePath === null
        ? []
        : [
            `    ${switched.has(name) ? "its worktree is still there, on another branch:" : "worktree was"} ${escaped(tilde(worktreePath, home))}`,
          ]),
      ...(checkpoints.length === 0 ? [] : [`    with its ${plural(checkpoints.length, "checkpoint")}: ${escaped(checkpoints.join(", "))}`]),
      ...(warning === null ? [] : [`    warning: ${escaped(warning)}`]),
    ];
  });

const describeSkipped = (skipped: Skipped[]): string[] =>
  skipped.length === 0 ? [] : ["", "Left alone:", table(skipped.map(({ message, name }) => [`  ${escaped(name)}`, escaped(message)]))];

/** `2 databases and 1 checkpoint`. */
function count(dbs: Array<Pick<Dropped, "checkpoints">>): string {
  const checkpoints = dbs.flatMap((db) => db.checkpoints).length;
  return `${plural(dbs.length, "database")}${checkpoints === 0 ? "" : ` and ${plural(checkpoints, "checkpoint")}`}`;
}

/**
 * Drops all it finds, or only the databases called `names`: so that a yes to an earlier list is not one to what came after it.
 * Resolves to the exit code: 1 when one could not be dropped.
 */
export function runPrune(globals: Globals, io: Io, names: string[], opts: { dryRun?: boolean } = {}): Promise<number> {
  return withContext(globals, progress(io), async (context) => {
    const { ctx } = context;
    const found = onlyNamed(await lookForLeftOver(context, names), names);
    const orphans = await Promise.all(
      found.orphans.map(async ({ meta, name }): Promise<Orphan> => ({
        ...branchOf(meta, found.localBranches),
        checkpoints: checkpointsOf(found, name).map((checkpoint) => checkpoint.name),
        clonedAt: meta.clonedAt ?? null,
        leftBehind: Number(meta.leftBehind ?? 0),
        name,
        sizeBytes: await databaseSizeBytes(ctx.connector, name),
        // One without a path is never taken for an orphan.
        worktreePath: isOfPrimary(meta) ? null : (found.switched.get(name) ?? (meta.worktreePath as string)),
      }))
    );
    const listing = [
      ...(orphans.length === 0
        ? [found.skipped.length === 0 ? "nothing to prune: no branch database has lost its worktree or branch" : "nothing to drop"]
        : [
            `${plural(orphans.length, "database")} whose worktree or branch is gone:`,
            "",
            ...describeOrphans(orphans, found, context.naming.baseDbName, homedir(), Date.now()),
          ]),
      ...describeSkipped(found.skipped),
    ];
    if (opts.dryRun || orphans.length === 0) {
      print(globals, io, { dropped: [], failed: [], orphans, skipped: found.skipped }, listing.join("\n"));
      return 0;
    }
    for (const line of [...listing, ""]) {
      io.err(line);
    }
    if (!(io.interactive || globals.yes || names.length > 0)) {
      const these = orphans.map(({ name }) => quoted(name)).join(" ");
      io.err(`note: \`branchkit prune ${these} --yes\` drops only these. Without names, \`--yes\` also drops what is left over by then`);
    }
    if (!(await confirmed(globals, io, `This DROPS ${count(orphans)}. There is no backup of them.`))) {
      return 0;
    }

    const dropped: Dropped[] = [];
    const failed: Failed[] = [];
    /** Left alone after the yes. */
    const late: Skipped[] = [];
    let current = "";
    io.err(`→ drop ${count(orphans)}`);
    io.loading?.(() => current);
    for (const [index, db] of found.orphans.entries()) {
      current = `${index + 1} of ${orphans.length}: ${escaped(db.name)}`;
      const done = await dropLeftOver(context, found, db, names);
      failed.push(...done.failed);
      if (done.dropped !== null) {
        dropped.push(done.dropped);
      }
      if (done.skipped !== null) {
        late.push(done.skipped);
      }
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
      io.err(`error: ${plural(failed.length, "database")} could not be dropped`);
      return 1;
    }
    return 0;
  });
}
