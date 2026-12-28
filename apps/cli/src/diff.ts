/**
 * What a branch database has that the base has not, and the other way round: what `diff` shows,
 * and what a promote brings in and discards. The comparison is @branchkit/core's; this module
 * puts its parts together, and ./diff-lines lays them out.
 */
import { branchOfPrimary } from "@branchkit/core/branch-id";
import { computeDataDiff, type DataDiff, type DataDiffDetail, type DataDiffTableRef, type TableDataDiff } from "@branchkit/core/data-diff";
import { dataDiffTableName } from "@branchkit/core/promote-presentation";
import { computeSchemaDiff, type SchemaDiff } from "@branchkit/core/schema-diff";
import { missingFrom } from "@branchkit/core/worktree-migrations";
import { readDbMeta } from "@branchkit/core/worktree-ops";
import { listLocalBranches, readWorktreeIdentity } from "@branchkit/node/worktree-link";

import type { CliContext } from "./context";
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
export async function compareMigrations(context: CliContext, name: string, journals: string[]): Promise<SchemaComparison["migrations"]> {
  const { connector, migrations } = context.ctx;

  if (!migrations.guardsPromote) {
    return null;
  }

  const [base, branch] = await Promise.all(
    [context.naming.baseDbName, name].map((db) => migrations.listAppliedMigrations(connector, db, journals))
  );

  return base === null || branch === null ? null : { onlyInBase: missingFrom(branch, base), onlyInBranch: missingFrom(base, branch) };
}

/** Compare the schema of `name` with the base's, reading no rows. `worktreePath`: its worktree, null when that is gone. */
export async function compareSchemas(
  context: CliContext,
  name: string,
  worktreePath: string | null
): Promise<{ comparison: SchemaComparison; tables: DataDiffTableRef[] }> {
  const { ctx, mainWorktreeRoot, naming } = context;

  // A branch that is not checked out has no worktree, but can have a database from the primary checkout.
  const notCheckedOut = async (): Promise<string | undefined> =>
    branchOfPrimary(name, await readDbMeta(ctx.connector, name), await listLocalBranches(mainWorktreeRoot));

  const [branch = null, migrations, { diff, tables }] = await Promise.all([
    worktreePath === null ? notCheckedOut() : readWorktreeIdentity(worktreePath).then((identity) => identity.branch),
    compareMigrations(context, name, worktreePath === null ? [mainWorktreeRoot] : [worktreePath, mainWorktreeRoot]),
    computeSchemaDiff(ctx.connector, naming.baseDbName, name),
  ]);

  return { comparison: { base: naming.baseDbName, branch, database: name, migrations, schema: diff }, tables };
}

interface CompareOptions {
  /** How many rows of each kind `detail` lists per table. */
  limit?: number;
  only?: DataDiffTableRef;
  signal?: AbortSignal;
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
  const { comparison } = await compareSchemas(context, name, worktreePath);
  const { data, detail } = await compareData(context, name, options);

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
