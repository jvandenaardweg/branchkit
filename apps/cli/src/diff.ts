/**
 * What a branch database has that the base has not, and the other way round: what `diff` shows,
 * and what a promote brings in and discards. The comparison is @branchkit/core's; this module
 * puts its parts together, and ./diff-lines lays them out.
 */
import type { MigrationAdapter } from "@branchkit/core/adapters/adapter";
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
import { listLocalBranches, readWorktreeIdentity } from "@branchkit/node/worktree-link";

import type { CliContext } from "./context";
import { findLogs } from "./drizzle-logs";
import { comparedSoFar, tableName } from "./output/diff-lines";

export interface SchemaComparison {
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
}

/** `journals`: the checkouts to read migration names from. */
export async function compareMigrations(
  { ctx, naming }: CliContext,
  name: string,
  journals: string[],
  migrations: MigrationAdapter
): Promise<SchemaComparison["migrations"]> {
  if (!migrations.guardsPromote) {
    return null;
  }

  const [base, branch] = await Promise.all(
    [naming.baseDbName, name].map((db) => migrations.listAppliedMigrations(ctx.connector, db, journals))
  );

  return base === null || branch === null ? null : { onlyInBase: missingFrom(branch, base), onlyInBranch: missingFrom(base, branch) };
}

/**
 * Compare the schema of `name` with the base's, reading no rows. `worktreePath`: its worktree, null when that is gone. `logs`: the
 * tables that were left out, as a migration tool's own.
 */
export async function compareSchemas(
  context: CliContext,
  name: string,
  worktreePath: string | null
): Promise<{ comparison: SchemaComparison; logs: DataDiffTableRef[]; tables: DataDiffTableRef[] }> {
  const { ctx, mainWorktreeRoot, naming } = context;

  // A branch that is not checked out has no worktree, but can have a database from the primary checkout.
  const notCheckedOut = async (): Promise<string | undefined> =>
    branchOfPrimary(name, await readDbMeta(ctx.connector, name), await listLocalBranches(mainWorktreeRoot));

  const journals = worktreePath === null ? [mainWorktreeRoot] : [worktreePath, mainWorktreeRoot];
  const compare = (folder: MigrationAdapter): ReturnType<typeof compareMigrations> => compareMigrations(context, name, journals, folder);

  const [branch = null, checked, { logs, unchecked }, { diff, tables }] = await Promise.all([
    worktreePath === null ? notCheckedOut() : readWorktreeIdentity(worktreePath).then((identity) => identity.branch),
    compare(ctx.migrations),
    findLogs(context, name, journals),
    computeSchemaDiff(ctx.connector, naming.baseDbName, name),
  ]);

  const read = [checked, ...(await Promise.all(unchecked.map(compare)))].filter((one) => one !== null);
  const all = (side: "onlyInBase" | "onlyInBranch"): string[] => read.flatMap((one) => one[side]);
  const migrations = read.length === 0 ? null : { onlyInBase: all("onlyInBase"), onlyInBranch: all("onlyInBranch") };

  const left = new Set(logs.map(tableKey));
  const isData = (ref: DataDiffTableRef): boolean => !left.has(tableKey(ref));
  const schema = { ...diff, tables: diff.tables.filter(({ ref }) => isData(ref)) };

  return { comparison: { base: naming.baseDbName, branch, database: name, migrations, schema }, logs, tables: tables.filter(isData) };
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
  const { comparison, logs } = await compareSchemas(context, name, worktreePath);
  const { data, detail } = await compareData(context, name, { ...options, without: logs });

  return { detail, diff: { ...comparison, data } };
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
