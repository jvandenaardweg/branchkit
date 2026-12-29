/**
 * Bringing over what one side of a branch changed: whether that is possible, what it would do, and doing it. For `merge`, `sync` and
 * the interactive view, which show the plan in their own way and ask.
 */
import type { MigrationAdapter } from "@branchkit/core/adapters/adapter";
import { RefusalError } from "@branchkit/core/errors";
import {
  assertNotProtectedDb,
  assertSameDrizzleLog,
  noteLeftBehind,
  privateStart,
  step,
  withBranchLock,
} from "@branchkit/core/worktree-ops";
import type { Conflict, Take } from "@branchkit/node/merge/classify";
import type { LooseId } from "@branchkit/node/merge/loose-ids";
import { type Merge, type MergePlan, withMerge } from "@branchkit/node/merge/merge";
import { migrateStart } from "@branchkit/node/merge/start-schema";
import type { MergeSide } from "@branchkit/node/merge/state";
import { assertCanMerge } from "@branchkit/node/merge/write";

import { type CliContext, mainBranch, migrationsProblem, primaryOnBase, shownSettings } from "../context";
import { compareMigrations } from "../diff";
import { findLogs } from "../drizzle-logs";
import { aboutStayed, mergeFlags, type MergeResult } from "../output/merge-lines";
import { inDoubleQuotes, plural, quoted } from "../output/text";
import { mergedSettings, type MergeSettings, SETTINGS_FILENAME } from "../settings";

/** What a conflict's row is called in `--take`. */
export const takeName = ({ key, table }: Pick<Conflict, "key" | "table">): string =>
  `${table}:${key.length === 1 ? key[0] : key.map((part) => part.replaceAll(/[\\/]/g, String.raw`\$&`)).join("/")}`;

/** The databases of one merge or sync. */
export interface Place {
  branchDb: string;
  /** The branch's worktree; null when that is gone. */
  branchPath: string | null;
  from: MergeSide;
  /** How the branch was named; undefined when the command runs on it. */
  named?: string;
}

/** The verb for what goes from this side to the other. */
export const verbOf = (from: MergeSide): "merge" | "sync" => (from === "branch" ? "merge" : "sync");

/** Refuses while one of the two databases has migrations of `migrations` that the other lacks: then their rows can't be compared. */
async function assertSameMigrations(
  context: CliContext,
  { branchDb, branchPath }: Place,
  journals: string[],
  migrations: MigrationAdapter
): Promise<void> {
  const { ctx, mainWorktreeRoot, naming } = context;
  const compared = await compareMigrations(context, branchDb, journals, migrations);

  if (compared === null || compared.onlyInBase.length + compared.onlyInBranch.length === 0) {
    return;
  }

  const { onlyInBase, onlyInBranch } = compared;
  const { migrateCommand } = migrations;
  const mainFolder = (await primaryOnBase(context)) === null ? `${mainWorktreeRoot}, on ${await mainBranch(context)}` : mainWorktreeRoot;

  /** What `database` lacks, and how it gets that. */
  const describe = async (database: string, other: string, names: string[], how: (run: string) => string): Promise<string[]> => {
    if (names.length === 0) {
      return [];
    }

    const passed = (await migrations.listPassedOver?.(ctx.connector, database, names, journals)) ?? [];

    const commands = [
      ...(passed.length > 0
        ? [`psql -1 -v ON_ERROR_STOP=1 ${passed.map(({ file, record }) => `-f ${quoted(file)} -c "${inDoubleQuotes(record)}"`).join(" ")}`]
        : []),
      ...(passed.length < names.length ? [migrateCommand] : []),
    ];

    const isElsewhere = migrations !== ctx.migrations && passed.length < names.length;
    const where = isElsewhere ? ` (from the folder with the Drizzle config of ${migrations.migrationsRelativePath})` : "";
    // Without `run`, the shell or an env file can lead it to another branch's database.
    const run = `run ${commands.map((command) => `\`branchkit run -- ${command}\``).join(" and then ")}${where}`;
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

export function looseText({ column, direct, example, of, rows, table }: LooseId, into: string): string {
  const said = `${table}.${column} seems to hold the id of a row of ${of.join(" or ")} that stays behind, in ${plural(rows, "row")} (${example}). In ${into} that is another row, or none`;

  return `${said}. If it is one, leave the table out with --skip ${quoted(table)}${direct ? ", or give the column a foreign key" : ""}`;
}

/** The code for `--plan`. It has to tell a plan from what that turns into, and not from any other, so a part of the digest will do. */
export const codeOf = ({ digest }: MergePlan): string => digest.slice(0, 8);

/** The plan as it is printed: with base and branch, as `--take` calls them, for source and target. */
export function resultOf({ ctx, naming }: CliContext, plan: MergePlan, { branchDb, from }: Place, merged: boolean): MergeResult {
  const base = naming.baseDbName;
  const target: MergeSide = from === "branch" ? "base" : "branch";
  const into = target === "base" ? base : branchDb;
  // Of base's own rows, nothing is lost with the branch.
  const about = from === "branch" ? aboutStayed({ from: branchDb, into, stayed: plan.stayed }, ctx.shareCounters !== undefined) : null;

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
 * The tables that every merge leaves alone: what the project says, and what versions up to 0.7.0 saved of `--skip`. With what to say of
 * that each time, as nobody typed it now.
 */
function alwaysSkipped(context: CliContext, folder: string): { notes: string[]; settings: MergeSettings } {
  const { settings } = context;
  const { project, saved } = settings.at(folder).merge;
  const [theirs, own] = [project, saved].map((merge) => mergeFlags(merge).join(" "));
  const file = shownSettings(context);

  return {
    notes: [
      ...(theirs === "" ? [] : [`with ${theirs}, from the project's ${SETTINGS_FILENAME}`]),
      ...(own === ""
        ? []
        : [
            `with ${own}, which an earlier version saved in ${file}: take \`merge\` out of that file to end it, or run \`branchkit config share\` to give it to your team`,
          ]),
    ],
    settings: mergedSettings(project, saved),
  };
}

/** A merge that was looked up, and can still be done. */
interface OpenMerge<Takes extends Take[]> {
  merge: Merge;
  /** What to say about the tables that every merge leaves alone. */
  notes: string[];
  /** One for each of `takes`. */
  plans: { [K in keyof Takes]: MergePlan };
  /** What every merge goes by. */
  settings: MergeSettings;
}

/** Runs `fn` with what the merge of `place` would do, by each of `takes`. Meanwhile, nothing else works on the branch's database. `signal` gives up the search. */
export async function openMerge<Takes extends Take[], T>(
  context: CliContext,
  place: Place,
  { signal, skip = [], takes }: { signal?: AbortSignal; skip?: string[]; takes: Takes },
  fn: (open: OpenMerge<Takes>) => Promise<T>
): Promise<T> {
  const { ctx, mainWorktreeRoot, naming } = context;
  const { branchDb: branch, branchPath, from } = place;
  const base = naming.baseDbName;
  const connectionString = context.connectionStringForDb(base);
  const dirs = branchPath === null ? [mainWorktreeRoot] : [branchPath, mainWorktreeRoot];

  const problem = migrationsProblem(context.migration, context.settings.main);

  if (problem !== null) {
    throw new RefusalError(`refusing to merge: ${problem}`, { code: "BAD_PROJECT_FILE" });
  }

  await assertSameDrizzleLog(ctx, branch, dirs);
  const { unchecked, ...logs } = await findLogs(context, branch, dirs);

  for (const migrations of [ctx.migrations, ...unchecked]) {
    await assertSameMigrations(context, place, dirs, migrations);
  }

  await assertCanMerge(connectionString, base);

  return withBranchLock(ctx, branch, async () => {
    signal?.throwIfAborted();
    const { connector, migrations: adapter, onEvent } = ctx;
    const own = await privateStart(ctx, branch);

    signal?.throwIfAborted();
    const start = await migrateStart({ adapter, connectionString, connector, dirs, logs, onEvent }, own, { base, branch });
    // Not those of where the command runs: the same merge does the same from every folder.
    const { notes, settings } = alwaysSkipped(context, from === "branch" || branchPath === null ? mainWorktreeRoot : branchPath);
    const finding = { data: `find what changed in ${from === "base" ? base : branch}`, step: "find-changes" };

    ctx.onEvent({ ...finding, type: "step:start" });

    return withMerge({ base, branch, connectionString, from, logs, remembered: settings.skip, signal, skip, start }, async (merge) => {
      const plans = await merge.plan(...takes);

      ctx.onEvent({ ...finding, type: "step:done" });

      return fn({ merge, notes, plans, settings });
    });
  });
}

/** Writes what `shown` is, or with `isExact` false what it is by now. `merged` is false, and nothing is written, when that asks something new. */
export async function writeMerge(
  context: CliContext,
  { branchDb, from }: Place,
  merge: Merge,
  { isExact, shown, take }: { isExact: boolean; shown: MergePlan; take: Take }
): Promise<MergePlan & { merged: boolean }> {
  const { ctx, naming } = context;

  if (from === "base") {
    // Asked again: it can have been protected while the question was open.
    await assertNotProtectedDb(ctx.connector, branchDb);
  }

  const write = (): ReturnType<Merge["write"]> => merge.write(take, shown, isExact);
  const into = from === "branch" ? naming.baseDbName : branchDb;
  const written = await (shown.tables.length > 0 ? step(ctx, "write-changes", `write to ${into}`, write) : write());

  if (written.merged && from === "branch") {
    await noteLeftBehind(ctx, branchDb, written.stayed.length);
  }

  return written;
}
