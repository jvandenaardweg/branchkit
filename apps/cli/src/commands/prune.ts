/**
 * `branchkit prune` — list the branch databases whose worktree is gone, or whose branch when it was made in the primary
 * checkout, and drop them with their checkpoints after a yes. Which ones those are is core's decision (`judgeOrphans`),
 * made again for each right before its drop: the question can stay open for a long time. What a copy that was stopped left
 * goes with them.
 */
import { homedir } from "node:os";

import { branchNow, isOfPrimary, type LocalBranches, wasDeleted } from "@branchkit/core/branch-id";
import { codeOf, messageOf } from "@branchkit/core/errors";
import { formatSize } from "@branchkit/core/format-size";
import type { DbWithMeta } from "@branchkit/core/worktree-link";
import { dropUnfinishedCopies } from "@branchkit/core/worktree-ops";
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
import { lookForUnfinished, type Unfinished } from "../actions/unfinished";
import { type CliContext, withContext } from "../context";
import { confirmed, type Globals, type Io, print, progress } from "../io";
import { escaped, formatAge, leftBehindText, plural, quoted, tilde } from "../output/text";
import { table } from "../output/text-width";
import { unfinishedCount, unfinishedLines } from "../output/unfinished-lines";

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

/** `found` for only the databases called `names`; all of it without any. `unfinished`: what is no branch database, and is there to drop too. */
function onlyNamed(found: Found, names: string[], unfinished: Unfinished[]): Found {
  if (names.length === 0) {
    return found;
  }

  const orphans = found.orphans.filter((db) => names.includes(db.name));
  const others = [...new Set(names)].filter((name) => ![...orphans, ...unfinished].some((db) => db.name === name));

  return { ...found, orphans, skipped: others.map((name) => whyNot(found, name)) };
}

/** The branch of a database with `meta`: its name now, and whether it is there. */
function branchOf(meta: DbWithMeta["meta"], branches: LocalBranches): Pick<Orphan, "branch" | "branchExists" | "renamedFrom"> {
  const { worktreeBranch: recorded = null } = meta;
  const branch = branchNow(meta, branches) ?? null;
  const renamedFrom = branch === recorded ? null : recorded;

  if (branch === null || branches.has(branch)) {
    return { branch, branchExists: branch === null ? null : true, renamedFrom };
  }

  return { branch, branchExists: wasDeleted(meta, branches) ? false : null, renamedFrom };
}

/** `isThere`: its worktree is, on another branch. */
function branchState({ branchExists, worktreePath }: Orphan, isThere: boolean): string {
  if (branchExists === null) {
    return "was deleted or renamed";
  }

  if (branchExists) {
    return "still exists";
  }

  return worktreePath === null || isThere ? "is gone" : "is gone too";
}

function branchFact(orphan: Orphan, isThere: boolean): string | null {
  const { branch, renamedFrom } = orphan;

  if (branch === null) {
    return null;
  }

  const oldName = renamedFrom === null ? "" : ` (it was called ${escaped(renamedFrom)})`;

  return `branch ${escaped(branch)} ${branchState(orphan, isThere)}${oldName}`;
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

/** Drop `unfinished`, one by one. Never throws: what could not be done is in the result. */
async function dropUnfinished(
  { ctx }: CliContext,
  unfinished: Unfinished[],
  onEach: (name: string) => void
): Promise<{ dropped: Dropped[]; failed: Failed[]; skipped: Skipped[] }> {
  const done: Awaited<ReturnType<typeof dropUnfinished>> = { dropped: [], failed: [], skipped: [] };

  for (const { name } of unfinished) {
    onEach(name);

    try {
      if ((await dropUnfinishedCopies(ctx, [name])).length > 0) {
        done.dropped.push({ checkpoints: [], name });
      } else {
        // A copy that went on after all has it under its own name by now, or the next one dropped it.
        done.skipped.push({ message: "it is no longer there", name, reason: "missing" });
      }
    } catch (error) {
      done.failed.push({ code: codeOf(error), error: messageOf(error), name });
    }
  }

  return done;
}

/** `2 databases and 1 checkpoint`, with `and 1 unfinished copy` when there is one. */
function countAll(orphans: Orphan[], unfinished: Unfinished[]): string {
  const parts = [...(orphans.length === 0 ? [] : [count(orphans)]), ...(unfinished.length === 0 ? [] : [unfinishedCount(unfinished)])];

  return parts.join(" and ");
}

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
    const unfinished = (await lookForUnfinished(context)).filter(({ name }) => names.length === 0 || names.includes(name));
    const found = onlyNamed(await lookForLeftOver(context, names), names, unfinished);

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

    const toDrop = [...orphans, ...unfinished];

    const nothing = found.skipped.length === 0 ? "nothing to prune: no branch database has lost its worktree or branch" : "nothing to drop";

    const listing = [
      ...(orphans.length === 0
        ? []
        : [
            `${plural(orphans.length, "database")} whose worktree or branch is gone:`,
            "",
            ...describeOrphans(orphans, found, context.naming.baseDbName, homedir(), Date.now()),
          ]),
      ...(orphans.length > 0 && unfinished.length > 0 ? [""] : []),
      ...unfinishedLines(unfinished),
      ...(toDrop.length === 0 ? [nothing] : []),
      ...describeSkipped(found.skipped),
    ];

    if (opts.dryRun || toDrop.length === 0) {
      print(globals, io, { dropped: [], failed: [], orphans, skipped: found.skipped, unfinished }, listing.join("\n"));

      return 0;
    }

    for (const line of [...listing, ""]) {
      io.err(line);
    }

    if (!(io.interactive || globals.yes || names.length > 0)) {
      const these = toDrop.map(({ name }) => quoted(name)).join(" ");

      io.err(`note: \`branchkit prune ${these} --yes\` drops only these. Without names, \`--yes\` also drops what is left over by then`);
    }

    // Nothing of the user's is in an unfinished copy.
    const noBackup = orphans.length === 0 ? "" : " There is no backup of them.";

    if (!(await confirmed(globals, io, `This DROPS ${countAll(orphans, unfinished)}.${noBackup}`))) {
      return 0;
    }

    const dropped: Dropped[] = [];
    const failed: Failed[] = [];
    /** Left alone after the yes. */
    const late: Skipped[] = [];
    let current = "";
    let at = 0;

    const onEach = (name: string): void => {
      at += 1;
      current = `${at} of ${toDrop.length}: ${escaped(name)}`;
    };

    io.err(`→ drop ${countAll(orphans, unfinished)}`);
    io.loading?.(() => current);

    for (const db of found.orphans) {
      onEach(db.name);
      const done = await dropLeftOver(context, found, db, names);

      failed.push(...done.failed);

      if (done.dropped !== null) {
        dropped.push(done.dropped);
      }

      if (done.skipped !== null) {
        late.push(done.skipped);
      }
    }

    const rest = await dropUnfinished(context, unfinished, onEach);

    dropped.push(...rest.dropped);
    failed.push(...rest.failed);
    late.push(...rest.skipped);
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

    print(globals, io, { dropped, failed, orphans, skipped: [...found.skipped, ...late], unfinished }, human.join("\n"));

    if (failed.length > 0) {
      io.err(`error: ${plural(failed.length, "database")} could not be dropped`);

      return 1;
    }

    return 0;
  });
}
