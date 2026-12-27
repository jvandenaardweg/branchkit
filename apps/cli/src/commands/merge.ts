/**
 * `branchkit merge` and `branchkit sync`: bring over what one side of a branch changed since it began. `merge` brings the changes of a
 * branch into the base, `sync` those of the base into a branch. What does it is one and the same thing of @branchkit/node; this
 * module works out which databases are meant and what `--take` settles, asks, and prints.
 */
import { homedir } from "node:os";

import { listStartCopies } from "@branchkit/core/db-catalog";
import { RefusalError } from "@branchkit/core/errors";
import {
  assertNotProtectedDb,
  noteLeftBehind,
  privateStart,
  readDbMetas,
  step,
  withBranchLock,
  withStartCopies,
} from "@branchkit/core/worktree-ops";
import type { Conflict, Take } from "@branchkit/node/merge/classify";
import type { LooseId } from "@branchkit/node/merge/loose-ids";
import { bringsUpMore, type MergePlan, withMerge } from "@branchkit/node/merge/merge";
import { migrateStart } from "@branchkit/node/merge/start-schema";
import type { MergeSide } from "@branchkit/node/merge/state";
import { hasMerge, type KeptMerge, keptMerges, undoMerge, type UndoRequest } from "@branchkit/node/merge/undo";
import { assertCanMerge } from "@branchkit/node/merge/write";

import { type CliContext, locateRepo, mainBranch, migrationsProblem, withContext } from "../context";
import { compareMigrations } from "../diff";
import { confirmed, folderOf, type Globals, type Io, print } from "../io";
import { aboutStayed, cameOver, changedTables, keptLines, mergeFlags, mergeLines, type MergeResult } from "../output/merge-lines";
import { escaped, formatAge, plural, quoted, tilde } from "../output/text";
import { painter } from "../output/text-width";
import { changeSettings, mergedSettings, type MergeSettings, mergeSettingsBeside, SETTINGS_FILENAME, shownSettingsPath } from "../settings";
import { isBaseName, namedBranchDb, onBranch, onTheBase, ownDb, primaryOnBase, type Target, withTarget } from "./target";

export interface MergeOptions {
  dryRun?: boolean;
  list?: boolean;
  plan?: string;
  skip?: string[];
  take?: string[];
  undo?: boolean;
}

/** What `--take` says: which side wins everywhere, in a table (`orders`) or in a row (`orders:1`). The closest one counts. */
export interface Choices {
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

/** What a conflict's row is called in `--take`. */
export const takeName = ({ key, table }: Pick<Conflict, "key" | "table">): string =>
  `${table}:${key.length === 1 ? key[0] : key.map((part) => part.replaceAll(/[\\/]/g, String.raw`\$&`)).join("/")}`;

/** The databases of one merge. */
interface Place {
  branchDb: string;
  /** The branch's worktree; null when that is gone. */
  branchPath: string | null;
  from: MergeSide;
  /** How the branch was named; undefined when the command runs on it. */
  named?: string;
  /** Whether new branches take their ids from the base: see `config`. */
  sharesIds: boolean;
}

/** The verb for what goes from this side to the other. */
const verbOf = (from: MergeSide): "merge" | "sync" => (from === "branch" ? "merge" : "sync");

/** `verb` for the branch of `place`, from where the command ran. */
const commandFor = (verb: string, { named }: Pick<Place, "named">): string =>
  `branchkit ${verb}${named === undefined ? "" : ` ${quoted(named)}`}`;

/**
 * Which databases `merge <name>` means here. It goes into the base, except where the base is what is named: that is `sync`, as
 * `merge main` was all there was for it. In a branch's folder another branch is refused, which git would merge into this one.
 */
async function resolvePlace(context: Target, name: string | undefined): Promise<Place> {
  const { checkout, ctx, naming, worktreePath } = context;
  const { baseDbName } = naming;
  const sharesIds = ctx.shareCounters !== undefined;
  const namedDb = (): ReturnType<typeof namedBranchDb> =>
    namedBranchDb(context, name, {
      base: "`branchkit sync <branch>` brings its changes into a branch",
      none: `say whose changes to bring into ${baseDbName}: \`branchkit merge <branch>\``,
      verb: "merge",
    });
  if (checkout.state === "primary") {
    const { dbName, path } = await namedDb();
    return { branchDb: dbName, branchPath: path, from: "branch", named: name, sharesIds };
  }

  const own = await ownDb(context, "merge");
  const place = { branchDb: own, branchPath: worktreePath, sharesIds };
  if (name === undefined || name === checkout.identity.branch || name === own) {
    return { ...place, from: "branch" };
  }
  if (await isBaseName(context, name)) {
    return { ...place, from: "base" };
  }
  await namedDb();
  throw new RefusalError(
    `a branch gets another one's changes through ${baseDbName}: first ${await onTheBase(context, `branchkit merge ${quoted(name)}`)}, then \`branchkit sync\` here`,
    { code: "WRONG_CHECKOUT" }
  );
}

/** Refuses while one of the two databases has migrations that the other lacks: then their rows can't be compared. */
async function assertSameMigrations(context: CliContext, { branchDb, branchPath }: Place, journals: string[]): Promise<void> {
  const { ctx, mainWorktreeRoot, naming } = context;
  const problem = migrationsProblem(context.migration, context.settings.main);
  if (problem !== null) {
    throw new RefusalError(`refusing to merge: ${problem}`, { code: "BAD_PROJECT_FILE" });
  }
  const migrations = await compareMigrations(context, branchDb, journals);
  if (migrations === null || migrations.onlyInBase.length + migrations.onlyInBranch.length === 0) {
    return;
  }
  const { onlyInBase, onlyInBranch } = migrations;
  const mainFolder = (await primaryOnBase(context)) === null ? `${mainWorktreeRoot}, on ${await mainBranch(context)}` : mainWorktreeRoot;
  /** What `database` lacks, and how it gets that. */
  const describe = async (database: string, other: string, names: string[], how: (run: string) => string): Promise<string[]> => {
    if (names.length === 0) {
      return [];
    }
    const { migrateCommand } = ctx.migrations;
    const passed = (await ctx.migrations.listPassedOver?.(ctx.connector, database, names, journals)) ?? [];
    const commands = [
      ...(passed.length > 0
        ? [`psql -1 -v ON_ERROR_STOP=1 ${passed.map(({ file, record }) => `-f ${quoted(file)} -c "${record}"`).join(" ")}`]
        : []),
      ...(passed.length < names.length ? [migrateCommand] : []),
    ];
    // Without `run`, the shell or an env file can lead it to another branch's database.
    const run = `run ${commands.map((command) => `\`branchkit run -- ${command}\``).join(" and then ")}`;
    const skipped = passed.map(({ name }) => name).join(", ");
    return [
      `${database} lacks migrations that ${other} has: ${names.join(", ")}`,
      how(run),
      ...(passed.length > 0
        ? [
            `\`${migrateCommand}\` never runs ${skipped} on ${database}, which already has a newer migration. The psql command runs and records what it leaves out`,
          ]
        : []),
    ];
  };
  const lines = [
    ...(await describe(
      naming.baseDbName,
      branchDb,
      onlyInBranch,
      (run) => `Merge the code first and ${run} in ${mainFolder}, then merge the data`
    )),
    ...(await describe(
      branchDb,
      naming.baseDbName,
      onlyInBase,
      (run) => `Merge the main branch into the code of ${branchPath ?? "its worktree"} and ${run} there, then merge the data`
    )),
  ];
  throw new RefusalError(lines.join("\n"), { code: "MIGRATIONS_DIFFER" });
}

function looseText({ column, direct, example, of, rows, table }: LooseId, into: string): string {
  const said = `${table}.${column} seems to hold the id of a row of ${of.join(" or ")} that stays behind, in ${plural(rows, "row")} (${example}). In ${into} that is another row, or none`;
  return `${said}. If it is one, leave the table out with --skip ${quoted(table)}${direct ? ", or give the column a foreign key" : ""}`;
}

/** The code for `--plan`. It has to tell a plan from what that turns into, and not from any other, so a part of the digest will do. */
const codeOf = ({ digest }: MergePlan): string => digest.slice(0, 8);

/** The plan as it is printed: with base and branch, as `--take` calls them, for source and target. */
function resultOf(plan: MergePlan, place: Place, base: string, merged: boolean): MergeResult {
  const { branchDb, from, sharesIds } = place;
  const target: MergeSide = from === "branch" ? "base" : "branch";
  const into = target === "base" ? base : branchDb;
  // Of base's own rows, nothing is lost with the branch.
  const about = from === "branch" ? aboutStayed({ from: branchDb, into, stayed: plan.stayed }, sharesIds) : null;
  return {
    conflicts: plan.conflicts.map((conflict) => ({
      because: conflict.because,
      choices: conflict.oneSided ? [target] : ["base", "branch"],
      key: conflict.key,
      kind: conflict.kind,
      table: conflict.table,
      take: takeName(conflict),
      taken: conflict.taken && (conflict.taken === "source" ? from : target),
      values: conflict.values.map((value) => ({
        base: from === "base" ? value.source : value.target,
        branch: from === "branch" ? value.source : value.target,
        column: value.column,
        start: value.start,
      })),
    })),
    from: from === "base" ? base : branchDb,
    heldBack: plan.held,
    into,
    merged,
    plan: merged ? null : codeOf(plan),
    stayed: plan.stayed,
    tables: plan.tables,
    warnings: [...(about === null ? [] : [about]), ...plan.warnings, ...plan.loose.map((loose) => looseText(loose, into))],
  };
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
  `note: to bring back what ${place.branchDb} brought over before, first run \`${commandFor("sync", place)}\`: it asks about each row that is missing or older. Then run \`${commandFor("merge", place)}\` again`;

const shownSettings = ({ inPrimary, mainWorktreeRoot, settingsFile }: CliContext): string =>
  tilde(shownSettingsPath(settingsFile, mainWorktreeRoot, inPrimary), homedir());

/** Remembers those of `typed` in the saved setup that the project's file says nothing of, and says so. */
function remember(context: CliContext, folder: string, typed: MergeSettings, io: Io): void {
  const { project } = context.settings.at(folder).merge;
  const own = mergeSettingsBeside(typed, project);
  if (mergeFlags(own).length === 0) {
    return;
  }
  const isSaved = changeSettings(context.settingsFile, ({ merge }) => ({ merge: mergedSettings(merge, own) }));
  io.err(
    isSaved
      ? `note: --skip is remembered in ${shownSettings(context)}, until \`branchkit config --forget <table>\`. To give it to your team: \`branchkit config --share\``
      : "note: --skip holds for this merge only. `branchkit init` saves a setup, and then it is remembered in that"
  );
}

/** What the project says of merges, and what earlier ones remembered. It is said every time: nobody typed it now. */
function recall(context: CliContext, folder: string, io: Io): MergeSettings {
  const { project, saved } = context.settings.at(folder).merge;
  const [theirs, own] = [project, saved].map((merge) => mergeFlags(merge).join(" "));
  if (theirs !== "") {
    io.err(`note: with ${theirs}, from the project's ${SETTINGS_FILENAME}`);
  }
  if (own !== "") {
    const forget = "`branchkit config --forget <table>` ends that";
    io.err(`note: with ${own}, as remembered in ${shownSettings(context)}. ${forget}`);
  }
  return mergedSettings(project, saved);
}

/** `merge [branch]`. Resolves to the exit code: 2 when a conflict is left open, and nothing was written. */
export function runMerge(globals: Globals, io: Io, name: string | undefined, opts: MergeOptions): Promise<number> {
  const choices = parseTake(opts.take ?? []);
  return withTarget(globals, io, async (context) => {
    if (opts.list) {
      return list(globals, io, context, name, opts);
    }
    if (opts.undo) {
      assertOnlyUndo(opts);
      return undo(globals, io, context, await mergeToUndo(context, name));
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
      ? undo(globals, io, context, await syncToUndo(context, branchDb))
      : bring(globals, io, context, { branchDb, branchPath, from: "base", named, sharesIds: false }, choices, opts);
  // As with git's own words for it, `sync main` says where the changes come from.
  const place = await locateRepo(folderOf(globals));
  const isBase =
    name !== undefined &&
    (await withContext(
      { ...globals, place },
      () => {},
      (context) => isBaseName(context, name)
    ));
  return onBranch(
    { ...globals, place },
    io,
    isBase ? undefined : name,
    async (target) => {
      const { checkout, naming, worktreePath } = target;
      if (checkout.state === "primary") {
        await namedBranchDb(target, undefined, {
          base: "",
          none: `say which branch to bring the changes of ${naming.baseDbName} into: \`branchkit sync <branch>\``,
          verb: "",
        });
      }
      return into(target, await ownDb(target, "sync"), worktreePath, target.named);
    },
    { onDb: (context, dbName) => into(context, dbName, null, name) }
  );
}

/** Brings over what one side of `place` changed. */
async function bring(globals: Globals, io: Io, context: CliContext, place: Place, choices: Choices, opts: MergeOptions): Promise<number> {
  const { skip: skipped = [], take: takes = [] } = opts;
  const skip = skipped.flatMap((text) => text.split(","));
  const { ctx, mainWorktreeRoot, naming } = context;
  const base = naming.baseDbName;
  const { branchDb: branch, branchPath, from } = place;
  const verb = verbOf(from);
  /** The verb as it is said of what is done. */
  const done = from === "branch" ? "merged" : "synced";
  // Not those of where the command runs: the same merge does the same from every folder.
  const settingsOf = from === "branch" || branchPath === null ? mainWorktreeRoot : branchPath;
  const connectionString = context.connectionStringForDb(base);
  const dirs = branchPath === null ? [mainWorktreeRoot] : [branchPath, mainWorktreeRoot];
  await assertSameMigrations(context, place, dirs);

  const take: Take = (conflict) => {
    const side = choices.named.get(takeName(conflict)) ?? choices.named.get(conflict.table) ?? choices.all;
    return side && (side === from ? "source" : "target");
  };
  const show = (title: string, result: MergeResult): void =>
    print(globals, io, result, mergeLines(title, result, from === "branch", io.color).join("\n"));

  await assertCanMerge(connectionString, base);
  return withBranchLock(ctx, branch, async () => {
    const { connector, migrations: adapter, onEvent } = ctx;
    const start = await migrateStart({ adapter, connectionString, connector, dirs, onEvent }, await privateStart(ctx, branch), {
      base,
      branch,
    });
    const { skip: remembered } = recall(context, settingsOf, io);
    const finding = { data: `find what changed in ${from === "base" ? base : branch}`, step: "find-changes" };
    ctx.onEvent({ ...finding, type: "step:start" });
    return withMerge({ base, branch, connectionString, from, remembered, skip, start }, async (merge) => {
      // The second one is what a dry run without --take shows.
      const [plan, open] = await merge.plan(take, ...(opts.plan !== undefined && takes.length > 0 ? [() => null] : []));
      ctx.onEvent({ ...finding, type: "step:done" });
      const planned = resultOf(plan, place, base, false);
      const { from: fromDb, into, tables } = planned;
      const title = painter(io.color)("bold", `${fromDb} into ${into}`);
      const isLost = from === "branch" && merge.isReplaced;
      const nothing = (result: MergeResult): string => {
        if (isLost) {
          return `nothing new to ${verb}: ${fromDb} was merged into ${into} before that was replaced`;
        }
        const some = cameOver(result);
        return some === ""
          ? `nothing to ${verb}: ${into} has what changed in ${fromDb}${result.stayed.length + result.heldBack.length > 0 ? ", except for what stays behind" : ""}`
          : `nothing ${done} from ${fromDb} into ${into}${some}`;
      };
      // Settling a conflict can change no row, and still says what the next merges do.
      const isNothing = ({ conflicts, tables: changed }: MergeResult): boolean => conflicts.length + changed.length === 0;
      const refuseOther = (now: MergePlan, why: string): never => {
        const result = { ...resultOf(now, place, base, false), plan: null };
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
      await assertChoicesFit(choices, planned, async () => resultOf((await merge.plan(() => null))[0], place, base, false));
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
        await assertNotProtectedDb(connector, branch);
      }
      if (!isNothing(planned) && !globals.yes) {
        for (const line of mergeLines(title, planned, from === "branch", io.color)) {
          io.err(line);
        }
        const simple =
          from === "branch"
            ? ` When only this branch has data to keep, \`branchkit promote\` on it is simpler: a copy of it replaces ${into}.`
            : "";
        const prompt = `This writes these changes to ${into}. \`${commandFor(`${verb} --undo`, place)}\` takes them back.\n${from === "branch" ? "Merge" : "Sync"} is experimental.${simple}`;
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
      const write = (): ReturnType<typeof merge.write> => merge.write(take, plan, isExact);
      const { merged, ...written } = await (tables.length > 0 ? step(ctx, "write-changes", `write to ${into}`, write) : write());
      const result = resultOf(written, place, base, merged);
      if (!merged) {
        if (opts.plan !== undefined) {
          refuseOther(written, noLonger);
        }
        show(`${title}: nothing is ${done} yet, as ${into} changed in the meantime`, result);
        return 2;
      }
      if (from === "branch") {
        await noteLeftBehind(ctx, branch, result.stayed.length);
      }
      remember(context, settingsOf, { skip }, io);
      show(isNothing(result) ? nothing(result) : `${done} ${fromDb} into ${into}${cameOver(result)}`, result);
      return 0;
    });
  });
}

/** The flags that say how to merge, as they were given. They mean nothing to `--undo` and `--list`. */
function givenFlags({ dryRun, plan, skip, take }: MergeOptions): string[] {
  const flags = { "--dry-run": dryRun, "--plan": plan, "--skip": skip, "--take": take };
  return Object.entries(flags).flatMap(([flag, value]) => (value === undefined ? [] : [flag]));
}

const findKept = async ({ connectionStringForDb, ctx, naming }: CliContext): Promise<KeptMerge[]> =>
  keptMerges(connectionStringForDb(naming.baseDbName), await listStartCopies(ctx.connector, naming));

/** `--list`: the merges that `--undo` can take back, of the whole project, in both directions. */
async function list(globals: Globals, io: Io, context: CliContext, name: string | undefined, opts: MergeOptions): Promise<number> {
  const given = [...(name === undefined ? [] : [quoted(name)]), ...(opts.undo ? ["--undo"] : []), ...givenFlags(opts)];
  if (given.length > 0) {
    throw new RefusalError(`--list shows everything that can be undone: leave ${given.join(", ")} out`, { code: "USAGE" });
  }
  const merges = await findKept(context);
  print(globals, io, { merges }, keptLines(merges, context.naming.baseDbName, Date.now(), painter(io.color)).join("\n"));
  return 0;
}

function assertOnlyUndo(opts: MergeOptions): void {
  const given = givenFlags(opts);
  if (given.length > 0) {
    throw new RefusalError(`--undo takes back all of it: leave ${given.join(", ")} out`, { code: "USAGE" });
  }
}

/** One merge or sync that was done, by the names of its databases. */
type Done = Pick<KeptMerge, "from" | "into" | "mergedAt">;

/**
 * The last one into one of `targets` that is about `branch`. When that is null, it is the last one that wrote to the target, which is
 * there once: a second `--undo` does not go on with the one before. Refuses with `none` when there is none. One that is not in the
 * list any more is still the last one, and the undo says why it can't be undone.
 */
async function lastOne(context: CliContext, targets: string[], branch: string | null, none: string): Promise<Done> {
  const metas = await readDbMetas(context.ctx.connector, targets);
  const last = targets.flatMap((into): Done[] => {
    const { mergedAt, mergedFrom: from } = metas.get(into) ?? {};
    return mergedAt === undefined || from === undefined ? [] : [{ from, into, mergedAt }];
  });
  const kept = await findKept(context);
  const [found] = [...(branch === null ? [] : kept), ...last]
    .filter(({ from, into }) => targets.includes(into) && (branch === null || from === branch || into === branch))
    .toSorted((a, b) => b.mergedAt.localeCompare(a.mergedAt));
  if (found === undefined) {
    const others = kept.length > 0 ? "\n`branchkit merge --list` shows what can be undone, and how" : "";
    throw new RefusalError(`${none}${others}`, { code: "NOTHING_TO_UNDO" });
  }
  return found;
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
    none: "",
    verb: "undo a merge of. What an undo puts back goes when the branch's database does",
  });
  const only = `Only the last merge of a branch can, where a sync of it counts too. A migration that changes the tables ends that, and so does a later merge into ${baseDbName} that can't be undone itself`;
  return lastOne(context, [baseDbName], dbName, `there is no merge of ${dbName} into ${baseDbName} that can be undone. ${only}`);
}

/** Takes `done` out of the database it went into. */
async function undo(globals: Globals, io: Io, context: CliContext, { from, into, mergedAt }: Done): Promise<number> {
  const { ctx, naming } = context;
  const isInBase = into === naming.baseDbName;
  const branch = isInBase ? from : into;
  if (!(await readDbMetas(ctx.connector, [branch])).has(branch)) {
    throw new RefusalError(`${branch}, whose changes were merged into ${into}, is gone, and with it the rows that an undo puts back`, {
      code: "UNDO_LOST",
    });
  }
  const what = isInBase ? "merged" : "synced";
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
