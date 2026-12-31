/**
 * `branchkit merge` and `branchkit sync`: bring over what one side of a branch changed since it began. `merge` brings the changes of a
 * branch into the base, `sync` those of the base into a branch. What does it is one and the same thing of @branchkit/node; this
 * module works out which databases are meant and what `--take` settles, asks, and prints. The rest is in ../actions/merge.
 */
import { listStartCopies } from "@branchkit/core/db-catalog";
import { RefusalError } from "@branchkit/core/errors";
import { assertNotProtectedDb, privateStart, readDbMeta, readDbMetas, withBranchLock, withStartCopies } from "@branchkit/core/worktree-ops";
import type { Take } from "@branchkit/node/merge/classify";
import { bringsUpMore, type MergePlan } from "@branchkit/node/merge/merge";
import type { MergeSide } from "@branchkit/node/merge/state";
import { hasMerge, type KeptMerge, keptMerges, undoMerge, type UndoRequest } from "@branchkit/node/merge/undo";

import { codeOf, looseText, openMerge, type Place, resultOf, takeName, verbOf, writeMerge } from "../actions/merge";
import { type CliContext, locateRepo, withContext } from "../context";
import { confirmed, folderOf, type Globals, type Io, print, silent } from "../io";
import {
  cameOver,
  changedTables,
  DONE,
  isNothing,
  keptLines,
  mergeFlags,
  mergeLines,
  type MergeResult,
  nothingLine,
} from "../output/merge-lines";
import { escaped, formatAge, quoted } from "../output/text";
import { painter } from "../output/text-width";
import { mergeSettingsBeside, SETTINGS_FILENAME } from "../settings";
import { isBaseName, namedBranchDb, onBranch, onTheBase, ownDb, refuseUnnamed, sameBranch, type Target, withTarget } from "./target";

export interface MergeOptions {
  dryRun?: boolean;
  list?: boolean;
  plan?: string;
  skip?: string[];
  take?: string[];
  undo?: boolean;
}

/** What `--take` says: which side wins everywhere, in a table (`orders`) or in a row (`orders:1`). The closest one counts. */
interface Choices {
  all: MergeSide | null;
  named: Map<string, MergeSide>;
}

const isSide = (text: string): text is MergeSide => text === "base" || text === "branch";

export function parseTake(typed: string[]): Choices {
  const choices: Choices = { all: null, named: new Map() };

  // A key can hold a comma or a `=`, so only what a side ends counts as the end of one.
  for (const one of typed.flatMap((text) => text.split(/(?<=(?:^|=)(?:base|branch)),/))) {
    const at = one.lastIndexOf("=");
    const side = one.slice(at + 1);

    if (!isSide(side) || at === 0) {
      throw new RefusalError(
        `--take ${quoted(one)} does not say which side wins: give base or branch, for everything or as <table>=<side> or <table>:<key>=<side>`,
        { code: "USAGE" }
      );
    }

    if (at === -1) {
      choices.all = side;
    } else {
      choices.named.set(one.slice(0, at), side);
    }
  }

  return choices;
}

/**
 * Which databases `merge <name>` means here. It goes into the base, except where the base is what is named: that is `sync`, as
 * `merge main` was all there was for it. In a branch's folder another branch is refused, which git would merge into this one.
 */
async function resolvePlace(context: Target, name: string | undefined): Promise<Place> {
  const { checkout, naming, worktreePath } = context;
  const { baseDbName } = naming;

  const dbOf = (branch: string): ReturnType<typeof namedBranchDb> =>
    namedBranchDb(context, branch, { base: "`branchkit sync <branch>` brings its changes into a branch", verb: "merge" });

  const isPrimary = checkout.state === "primary";

  if (isPrimary && name === undefined) {
    return refuseUnnamed(context, `say whose changes to bring into ${baseDbName}: \`branchkit merge <branch>\``);
  }

  const isOwnName = [undefined, checkout.identity.branch, checkout.dbName].includes(name);

  // Without a database here it can only be about the one that is named.
  if (name !== undefined && (isPrimary || (checkout.state !== "own" && !(isOwnName || (await isBaseName(context, name)))))) {
    const { dbName, path } = await dbOf(name);

    return { branchDb: dbName, branchPath: path, from: "branch", named: name };
  }

  const own = await ownDb(context, "merge");
  const place = { branchDb: own, branchPath: worktreePath, named: context.named };

  if (name === undefined || isOwnName) {
    return { ...place, from: "branch" };
  }

  if (await isBaseName(context, name)) {
    return { ...place, from: "base" };
  }

  await dbOf(name);

  throw new RefusalError(
    `a branch gets another one's changes through ${baseDbName}: first ${await onTheBase(context, `branchkit merge ${quoted(name)}`)}, then \`branchkit sync\` here`,
    { code: "WRONG_CHECKOUT" }
  );
}

/**
 * Refuses a `--take` for a table or a row without a conflict, and one that a row can't be given. Settling a conflict can
 * end another one: `findAll` gives those that are there while nothing is settled.
 */
async function assertChoicesFit({ named }: Choices, { conflicts }: MergeResult, findAll: () => Promise<MergeResult>): Promise<void> {
  const isAbout = (name: string, { table, take }: MergeResult["conflicts"][number]): boolean => take === name || table === name;
  let all: MergeResult["conflicts"] | undefined;

  for (const [name, side] of named) {
    const meant = conflicts.filter((conflict) => isAbout(name, conflict));

    if (meant.length === 0) {
      all ??= (await findAll()).conflicts;

      if (all.some((conflict) => isAbout(name, conflict))) {
        continue;
      }

      throw new RefusalError(
        `there is no conflict in ${name}, so --take ${quoted(`${name}=${side}`)} settles nothing. Nothing was changed`,
        { code: "NOT_FOUND" }
      );
    }

    if (meant.some(({ choices, take }) => take === name && !choices.includes(side))) {
      const other = side === "base" ? "branch" : "base";

      throw new RefusalError(
        `${name} can't be taken from the ${side}: that would break a rule of the tables. --take ${quoted(`${name}=${other}`)} leaves the row as it is there`,
        { code: "BREAKS_RULE" }
      );
    }
  }
}

/** The way back for what a branch brought over to a base that was replaced since: for a merge, the base has it. */
const aboutReplaced = (place: Place): string =>
  `note: to bring back what ${place.branchDb} brought over before, first run \`${sameBranch("sync", place)}\`: it asks about each row that is missing or older. Then run \`${sameBranch("merge", place)}\` again`;

/** `merge [branch]`. Resolves to the exit code: 2 when a conflict is left open, and nothing was written. */
export function runMerge(globals: Globals, io: Io, name: string | undefined, opts: MergeOptions): Promise<number> {
  const choices = parseTake(opts.take ?? []);

  return withTarget(globals, io, async (context) => {
    if (opts.list) {
      return list(globals, io, context, name, opts);
    }

    if (opts.undo) {
      assertOnlyUndo(opts);

      return undoDone(globals, io, context, await mergeToUndo(context, name));
    }

    return bring(globals, io, context, await resolvePlace(context, name), choices, opts);
  });
}

/** `sync [branch]`, which `merge main` is on a branch. Resolves to the exit code, as {@link runMerge} does. */
export async function runSync(globals: Globals, io: Io, name: string | undefined, opts: MergeOptions): Promise<number> {
  const choices = parseTake(opts.take ?? []);

  if (opts.list) {
    return withTarget(globals, io, (context) => list(globals, io, context, name, opts));
  }

  if (opts.undo) {
    assertOnlyUndo(opts);
  }

  const into = async (context: CliContext, branchDb: string, branchPath: string | null, named?: string): Promise<number> =>
    opts.undo
      ? undoDone(globals, io, context, await syncToUndo(context, branchDb))
      : bring(globals, io, context, { branchDb, branchPath, from: "base", named }, choices, opts);

  // As with git's own words for it, `sync main` says where the changes come from.
  const place = await locateRepo(folderOf(globals));
  const isBase = name !== undefined && (await withContext({ ...globals, place }, silent, (context) => isBaseName(context, name)));

  return onBranch(
    { ...globals, place },
    io,
    isBase ? undefined : name,
    async (target) => {
      const { checkout, naming, worktreePath } = target;

      if (checkout.state === "primary") {
        return refuseUnnamed(target, `say which branch to bring the changes of ${naming.baseDbName} into: \`branchkit sync <branch>\``);
      }

      return into(target, await ownDb(target, "sync"), worktreePath, target.named);
    },
    { onDb: (context, dbName) => into(context, dbName, null, name) }
  );
}

/** Whether a merge left nothing in the branch's database that is only there, and `rm` would drop that. */
async function isAllOver({ ctx }: CliContext, { branchDb }: Place, result: MergeResult, skipped: string[]): Promise<boolean> {
  const { conflicts, heldBack, merged, stayed, warnings } = result;
  const lost = conflicts.filter(({ taken }) => taken === "base");

  if (!merged || heldBack.length + lost.length + skipped.length + stayed.length + warnings.length > 0) {
    return false;
  }

  return (await readDbMeta(ctx.connector, branchDb)).protectedAt === undefined;
}

/** Brings over what one side of `place` changed. */
async function bring(globals: Globals, io: Io, context: CliContext, place: Place, choices: Choices, opts: MergeOptions): Promise<number> {
  const { skip: skipped = [], take: takes = [] } = opts;
  const skip = skipped.flatMap((text) => text.split(","));
  const { from } = place;
  const verb = verbOf(from);
  const done = DONE[verb];

  const take: Take = (conflict) => {
    const side = choices.named.get(takeName(conflict)) ?? choices.named.get(conflict.table) ?? choices.all;

    return side && (side === from ? "source" : "target");
  };

  const show = (title: string, result: MergeResult): void =>
    print(globals, io, result, mergeLines(title, result, from === "branch", io.color).join("\n"));

  // The second one is what a dry run without --take shows.
  const looked: Take[] = [take, ...(opts.plan !== undefined && takes.length > 0 ? [() => null] : [])];

  return openMerge(context, place, { skip, takes: looked }, async ({ merge, notes, plans: [plan, open], settings }) => {
    for (const note of notes) {
      io.err(`note: ${note}`);
    }

    const planned = resultOf(context, plan, place, false);
    const { from: fromDb, into, tables } = planned;
    const title = painter(io.color)("bold", `${fromDb} into ${into}`);
    const isLost = from === "branch" && merge.isReplaced;
    const nothing = (result: MergeResult): string => nothingLine(result, { isLost, verb });

    const refuseOther = (now: MergePlan, why: string): never => {
      const result = { ...resultOf(context, now, place, false), plan: null };

      for (const line of mergeLines(isNothing(result) ? nothing(result) : title, result, from === "branch", io.color)) {
        io.err(line);
      }

      throw new RefusalError(
        `nothing is ${done}, as ${why}. Show the user what it does now, and pass --yes --plan ${codeOf(now)} once they agree to that`,
        { code: "PLAN_CHANGED" }
      );
    };

    const noLonger = `this is not plan ${opts.plan} any more: ${fromDb} or ${into} changed since, or --take or --skip is another`;

    if (opts.plan !== undefined && opts.plan !== codeOf(plan)) {
      // Its conflicts were shown, and `--take` is the answer to them. Nobody saw what comes up only then.
      if (open === undefined || opts.plan !== codeOf(open)) {
        refuseOther(plan, noLonger);
      } else if (bringsUpMore(open, plan)) {
        refuseOther(plan, `--take brings up what plan ${opts.plan} did not show`);
      }
    }

    await assertChoicesFit(choices, planned, async () => resultOf(context, (await merge.plan(() => null))[0], place, false));

    if (isLost) {
      io.err(aboutReplaced(place));
    }

    if (opts.dryRun) {
      show(isNothing(planned) ? nothing(planned) : `${title}, if you ${done} it now${cameOver(planned)}`, planned);

      return 0;
    }

    if (planned.conflicts.some(({ taken }) => taken === null)) {
      show(`${title}: nothing is ${done} yet`, planned);

      return 2;
    }

    if (from === "base") {
      await assertNotProtectedDb(context.ctx.connector, place.branchDb);
    }

    if (!isNothing(planned) && !globals.yes) {
      // Whoever answers says yes to what is above the question. A script gets the plan with the refusal.
      for (const line of mergeLines(title, { ...planned, plan: null }, from === "branch", io.color)) {
        io.err(line);
      }

      const prompt = `This writes these changes to ${into}. \`${sameBranch("undo", place)}\` takes them back.\n${from === "branch" ? "Merge" : "Sync"} is experimental.`;

      if (!(await confirmed(globals, io, prompt, `--yes --plan ${codeOf(plan)}`))) {
        return 0;
      }
    }

    if (globals.yes && tables.length > 0) {
      for (const loose of plan.loose) {
        io.err(`warning: ${escaped(looseText(loose, into))}`);
      }
    }

    // Without a plan, `--yes` is a yes to whatever is there to merge.
    const isExact = opts.plan !== undefined || !globals.yes;
    const { merged, ...written } = await writeMerge(context, place, merge, { isExact, shown: plan, take });
    const result = resultOf(context, written, place, merged);

    if (!merged) {
      if (opts.plan !== undefined) {
        refuseOther(written, noLonger);
      }

      show(`${title}: nothing is ${done} yet, as ${into} changed in the meantime`, result);

      return 2;
    }

    const once = mergeSettingsBeside({ skip }, settings);

    if (once.skip.length > 0) {
      io.err(
        `note: ${mergeFlags(once).join(" ")} was for this ${verb} only. For all of them, put "merge": ${JSON.stringify(once)} in ${SETTINGS_FILENAME}`
      );
    }

    show(isNothing(result) ? nothing(result) : `${done} ${fromDb} into ${into}${cameOver(result)}`, result);
    // What an earlier merge brought to a base that was replaced since is in the branch only.
    const asked = !globals.yes && !isNothing(planned);

    if (asked && from === "branch" && !isLost && (await isAllOver(context, place, result, [...skip, ...settings.skip]))) {
      // With the folder of the branch as `--worktree`, a bare `rm` would be about the folder this runs in.
      const named = place.named ?? (globals.worktree === undefined ? undefined : place.branchDb);

      io.err(`Done with this branch? \`${sameBranch("rm", { named })}\` drops its database.`);
    }

    return 0;
  });
}

/** The flags that say how to merge, as they were given. They mean nothing to `--undo` and `--list`. */
function givenFlags({ dryRun, plan, skip, take }: MergeOptions): string[] {
  const flags = { "--dry-run": dryRun, "--plan": plan, "--skip": skip, "--take": take };

  return Object.entries(flags).flatMap(([flag, value]) => (value === undefined ? [] : [flag]));
}

export const findKept = async ({ connectionStringForDb, ctx, naming }: CliContext): Promise<KeptMerge[]> =>
  keptMerges(connectionStringForDb(naming.baseDbName), await listStartCopies(ctx.connector, naming));

/** `--list`: the merges that `--undo` can take back, of the whole project, in both directions. */
async function list(globals: Globals, io: Io, context: CliContext, name: string | undefined, opts: MergeOptions): Promise<number> {
  const given = [...(name === undefined ? [] : [quoted(name)]), ...(opts.undo ? ["--undo"] : []), ...givenFlags(opts)];

  if (given.length > 0) {
    throw new RefusalError(`--list shows everything that can be undone: leave ${given.join(", ")} out`, { code: "USAGE" });
  }

  const merges = await findKept(context);

  print(globals, io, { merges }, keptLines(merges, Date.now(), painter(io.color)).join("\n"));

  return 0;
}

function assertOnlyUndo(opts: MergeOptions): void {
  const given = givenFlags(opts);

  if (given.length > 0) {
    throw new RefusalError(`--undo takes back all of it: leave ${given.join(", ")} out`, { code: "USAGE" });
  }
}

/** One merge or sync that was done, by the names of its databases. */
export type Done = Pick<KeptMerge, "from" | "into" | "mergedAt">;

/**
 * The last one into one of `targets` that is about `branch`. When that is null, it is the last one that wrote to the target, which is
 * there once: a second `--undo` does not go on with the one before. One that is not in the list any more is still the last one, and
 * the undo says why it can't be undone. `kept`: all that can be undone.
 */
export async function findLast(
  context: CliContext,
  targets: string[],
  branch: string | null
): Promise<{ found: Done | undefined; kept: KeptMerge[] }> {
  const metas = await readDbMetas(context.ctx.connector, targets);

  const last = targets.flatMap((into): Done[] => {
    const { mergedAt, mergedFrom: from } = metas.get(into) ?? {};

    return mergedAt === undefined || from === undefined ? [] : [{ from, into, mergedAt }];
  });

  const kept = await findKept(context);

  const [found] = [...(branch === null ? [] : kept), ...last]
    .filter(({ from, into }) => targets.includes(into) && (branch === null || from === branch || into === branch))
    .toSorted((a, b) => b.mergedAt.localeCompare(a.mergedAt));

  return { found, kept };
}

/** Refuses with `none`, and says where to look when something else can be undone. */
export function refuseNothing(none: string, kept: KeptMerge[]): never {
  const others = kept.length > 0 ? "\n`branchkit undo --list` shows what can be undone, and how" : "";

  throw new RefusalError(`${none}${others}`, { code: "NOTHING_TO_UNDO" });
}

/** {@link findLast}. Refuses with `none` when there is none. */
async function lastOne(context: CliContext, targets: string[], branch: string | null, none: string): Promise<Done> {
  const { found, kept } = await findLast(context, targets, branch);

  return found ?? refuseNothing(none, kept);
}

const syncToUndo = (context: CliContext, own: string): Promise<Done> => lastOne(context, [own], own, `there is no sync of ${own} to undo`);

/**
 * What `merge --undo` takes back. For a branch that is named, its last merge into the base, and where the base is used that of any
 * branch. On a branch it is what was done last with that one, which can be a sync: until there was a `sync`, `merge` was that too.
 */
async function mergeToUndo(context: Target, name: string | undefined): Promise<Done> {
  const { checkout, naming } = context;
  const { baseDbName } = naming;

  if (checkout.state !== "primary" && name !== undefined && (await isBaseName(context, name))) {
    return syncToUndo(context, await ownDb(context, "undo a sync of"));
  }

  if (checkout.state !== "primary" && (name === undefined || name === checkout.identity.branch)) {
    const own = await ownDb(context, "undo a merge of");

    return lastOne(context, [baseDbName, own], own, `there is no merge of ${own} into ${baseDbName} to undo, and no sync either`);
  }

  if (name === undefined) {
    return lastOne(context, [baseDbName], null, `there is no merge into ${baseDbName} to undo`);
  }

  const { dbName } = await namedBranchDb(context, name, {
    base: "Name the branch whose merge to undo",
    verb: "undo a merge of. What an undo puts back goes when the branch's database does",
  });

  const only = `Only the last merge of a branch can, where a sync of it counts too. A migration that changes the tables ends that, and so does a later merge into ${baseDbName} that can't be undone itself`;

  return lastOne(context, [baseDbName], dbName, `there is no merge of ${dbName} into ${baseDbName} that can be undone. ${only}`);
}

/** Takes `done` out of the database it went into. */
export async function undoDone(globals: Globals, io: Io, context: CliContext, { from, into, mergedAt }: Done): Promise<number> {
  const { ctx, naming } = context;
  const isInBase = into === naming.baseDbName;
  const branch = isInBase ? from : into;

  if (!(await readDbMetas(ctx.connector, [branch])).has(branch)) {
    throw new RefusalError(`${branch}, whose changes were merged into ${into}, is gone, and with it the rows that an undo puts back`, {
      code: "UNDO_LOST",
    });
  }

  const what = DONE[isInBase ? "merge" : "sync"];

  if (
    !(await confirmed(globals, io, `This takes what was ${what} from ${from} ${formatAge(mergedAt, Date.now())} out of ${into} again.`))
  ) {
    return 0;
  }

  if (!isInBase) {
    await assertNotProtectedDb(ctx.connector, into);
  }

  const connectionString = context.connectionStringForDb(naming.baseDbName);
  const merge = { mergedAt, target: into };

  const takeBack = async (starts: UndoRequest["starts"]): ReturnType<typeof undoMerge> =>
    undoMerge({ ...merge, branch, connectionString, others: await listStartCopies(ctx.connector, naming), starts });

  const tables = await withBranchLock(ctx, branch, async () =>
    // A checkpoint or a fork that was made since has what came out of base again as a change of its own.
    isInBase
      ? withStartCopies(ctx, branch, (copy) => hasMerge(connectionString, copy, merge), takeBack)
      : takeBack([{ dbName: (await privateStart(ctx, branch)).dbName, usedBy: [branch] }])
  );

  const title = isInBase ? `took the merge of ${from} out of ${into}` : `took the sync with ${from} out of ${into}`;

  const human =
    tables.length === 0 ? `${title}: no row had to change` : [title, "", ...changedTables(tables, painter(io.color))].join("\n");

  print(globals, io, { from, into, tables, undone: true }, human);

  return 0;
}
