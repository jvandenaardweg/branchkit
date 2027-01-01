/**
 * What a branch database has that the base has not, and the other way round: what `diff` shows,
 * and what a promote brings in and discards. The comparison is @branchkit/core's; this module
 * puts its parts together, and ./diff-lines lays them out.
 */
import { posix } from "node:path";

import { byAge, type MigrationAdapter } from "@branchkit/core/adapters/adapter";
import { branchOfPrimary } from "@branchkit/core/branch-id";
import {
  computeDataDiff,
  type DataDiff,
  type DataDiffDetail,
  type DataDiffTableRef,
  type TableDataDiff,
  tableKey,
} from "@branchkit/core/data-diff";
import { dataDiffTableName } from "@branchkit/core/promote-presentation";
import { computeSchemaDiff, type SchemaDiff } from "@branchkit/core/schema-diff";
import { missingFrom } from "@branchkit/core/worktree-migrations";
import { readDbMeta } from "@branchkit/core/worktree-ops";
import type { MigrationHistory } from "@branchkit/node/merge/start-schema";
import { listLocalBranches, readWorktreeIdentity } from "@branchkit/node/worktree-link";

import type { CliContext } from "./context";
import { findMigrationLogs, type MigrationLogs } from "./migration-logs";
import { comparedSoFar, notComparedOf, tableName } from "./output/diff-lines";

interface SchemaComparison {
  base: string;
  /** The git branch the database belongs to; null when it has none. */
  branch: string | null;
  /** The branch's database. */
  database: string;
  /** Applied in one of the two only; null when there is no migration history to compare. */
  migrations: { onlyInBase: string[]; onlyInBranch: string[] } | null;
  schema: SchemaDiff;
}

export interface BranchDiff extends SchemaComparison {
  /** The tables that differ, in rows or in columns. */
  data: DataDiff;
  /** The kinds of things that it does not look at. */
  notCompared: string[];
}

/** A migration that one of two databases lacks. */
export interface Lacked {
  adapter: MigrationAdapter;
  /** Undefined when no checkout has it. */
  folder?: string;
  /** What it is called: with its folder where another one has the same name. */
  label: string;
  name: string;
}

/** What was run on only one of the base and `name`, the oldest first; null when that can't be read. `dirs`: the checkouts to read names from. */
export async function compareHistories(
  context: CliContext,
  name: string,
  dirs: string[],
  histories: MigrationHistory[]
): Promise<Record<"onlyInBase" | "onlyInBranch", Lacked[]> | null> {
  const { ctx, naming } = context;

  const compared = await Promise.all(
    histories.map(async ({ adapter }) => {
      const [base, branch] = await Promise.all(
        [naming.baseDbName, name].map((db) => adapter.listAppliedMigrations(ctx.connector, db, dirs))
      );

      return base && branch ? { adapter, onlyInBase: missingFrom(branch, base), onlyInBranch: missingFrom(base, branch) } : null;
    })
  );

  if (!compared.every((one) => one !== null)) {
    return null;
  }

  const lackedOf = async (side: "onlyInBase" | "onlyInBranch"): Promise<Lacked[]> => {
    const lists = compared.map(({ adapter, [side]: names }) =>
      Promise.all(
        names.map(async (one) => {
          // One that no checkout has, last.
          const { folder, madeAt = "9" } = (await adapter.locate?.(dirs, one)) ?? {};

          return { adapter, folder, madeAt, name: one };
        })
      )
    );

    const lacked = byAge(await Promise.all(lists));
    const last = lacked.map((one) => posix.basename(one.name));

    return lacked.map((one, index) => {
      const isTwice = last.indexOf(last[index]) !== last.lastIndexOf(last[index]);

      return { ...one, label: isTwice && one.folder !== undefined ? `${one.folder}/${last[index]}` : one.name };
    });
  };

  return { onlyInBase: await lackedOf("onlyInBase"), onlyInBranch: await lackedOf("onlyInBranch") };
}

/**
 * Compare the schema of `name` with the base's, reading no rows. `worktreePath`: its worktree, null when that is gone. `logs`: the
 * tables that were left out, as a migration tool's own. `tools`: where those are from, with the checkouts that were looked in.
 */
export async function compareSchemas(
  context: CliContext,
  name: string,
  worktreePath: string | null
): Promise<{
  comparison: SchemaComparison;
  logs: DataDiffTableRef[];
  /** For the overview, not for one table: the kinds of things that no comparison looks at. */
  notCompared: string[];
  tables: DataDiffTableRef[];
  tools: MigrationLogs & { dirs: string[] };
}> {
  const { ctx, mainWorktreeRoot, naming } = context;

  // A branch that is not checked out has no worktree, but can have a database from the primary checkout.
  const notCheckedOut = async (): Promise<string | undefined> =>
    branchOfPrimary(name, await readDbMeta(ctx.connector, name), await listLocalBranches(mainWorktreeRoot));

  const journals = worktreePath === null ? [mainWorktreeRoot] : [worktreePath, mainWorktreeRoot];

  const found = findMigrationLogs(context, name, journals);

  const [branch = null, compared, migrationLogs, { diff, tables, uncompared }] = await Promise.all([
    worktreePath === null ? notCheckedOut() : readWorktreeIdentity(worktreePath).then((identity) => identity.branch),
    found.then(({ histories: all }) => compareHistories(context, name, journals, all)),
    found,
    computeSchemaDiff(ctx.connector, naming.baseDbName, name),
  ]);

  const { histories, logs, severalFolders } = migrationLogs;
  const labels = (lacked: Lacked[]): string[] => lacked.map(({ label }) => label);

  const migrations =
    compared === null || (histories.length === 0 && !severalFolders)
      ? null
      : { onlyInBase: labels(compared.onlyInBase), onlyInBranch: labels(compared.onlyInBranch) };

  const left = new Set(logs.map(tableKey));
  const isData = (ref: DataDiffTableRef): boolean => !left.has(tableKey(ref));
  const schema = { ...diff, tables: diff.tables.filter(({ ref }) => isData(ref)) };

  return {
    comparison: { base: naming.baseDbName, branch, database: name, migrations, schema },
    logs,
    notCompared: notComparedOf(uncompared),
    tables: tables.filter(isData),
    tools: { ...migrationLogs, dirs: journals },
  };
}

interface CompareOptions {
  /** How many rows of each kind `detail` lists per table. */
  limit?: number;
  only?: DataDiffTableRef;
  signal?: AbortSignal;
  /** The `logs` of {@link compareSchemas}. */
  without?: DataDiffTableRef[];
}

/**
 * Compare the rows of `name` with the base's. Reads every table of both in full, or `only` one: a step of its
 * own, as that can take minutes.
 */
export async function compareData(
  context: CliContext,
  name: string,
  { limit, ...options }: CompareOptions = {}
): Promise<{ data: DataDiff; detail: DataDiffDetail }> {
  const { connector, onEvent } = context.ctx;
  const { baseDbName } = context.naming;
  const step = `compare ${options.only ? tableName(options.only) : name} with ${baseDbName}`;

  onEvent({ data: step, type: "step:start" });

  const { detail, summary } = await computeDataDiff(connector, baseDbName, name, {
    ...options,
    onProgress: (progress) => onEvent({ data: comparedSoFar(progress), type: "progress" }),
    pkListCap: limit,
    // Also when it fails, unlike core's steps: a promote goes on then.
  }).finally(() => onEvent({ data: step, type: "step:done" }));

  const isSame = (entry: TableDataDiff): boolean =>
    entry.status === "identical" && entry.columnsOnlyInBase.length + entry.columnsOnlyInWorktree.length === 0;

  return { data: { ...summary, tables: summary.tables.filter((entry) => !isSame(entry)) }, detail };
}

/** Compare the database `name` with the base as it is now. Reads every table of both. `worktreePath`: as in {@link compareSchemas}. */
export async function compareWithBase(
  context: CliContext,
  name: string,
  worktreePath: string | null,
  options?: CompareOptions
): Promise<{ detail: DataDiffDetail; diff: BranchDiff }> {
  // Not at the same time: a failure of this one would leave the long one running.
  const { comparison, logs, notCompared } = await compareSchemas(context, name, worktreePath);
  const { data, detail } = await compareData(context, name, { ...options, without: logs });

  return { detail, diff: { ...comparison, data, notCompared } };
}

/** The table a user means by `typed`: with or without its schema, and in any case when that leaves one. */
export function findTable(tables: DataDiffTableRef[], typed: string): DataDiffTableRef | undefined {
  const names = ({ schema, table }: DataDiffTableRef): string[] => [table, `${schema}.${table}`];
  const alike = tables.filter((ref) => names(ref).some((name) => name.toLowerCase() === typed.toLowerCase()));

  return (
    alike.find((ref) => dataDiffTableName(ref) === typed) ??
    alike.find((ref) => names(ref)[1] === typed) ??
    (alike.length === 1 ? alike[0] : undefined)
  );
}
