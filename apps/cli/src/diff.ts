/**
 * What a branch database has that the base has not, and the other way round: what `diff` shows,
 * and what a promote brings in and discards. The comparison is @branchkit/core's; this module
 * puts its parts together, and ./diff-lines lays them out.
 */
import {
  computeDataDiff,
  type DataDiff,
  type DataDiffDetail,
  type DataDiffProgress,
  type DataDiffTableRef,
  type TableDataDiff,
} from "@branchkit/core/data-diff";
import { dataDiffTableName } from "@branchkit/core/promote-presentation";
import { computeSchemaDiff, type SchemaDiff } from "@branchkit/core/schema-diff";
import { missingFrom } from "@branchkit/core/worktree-migrations";
import { readWorktreeIdentity } from "@branchkit/node/worktree-link";

import type { CliContext } from "./context";
import { progressLine } from "./diff-lines";

export interface SchemaComparison {
  base: string;
  /** The git branch the database belongs to; null when it has none. */
  branch: string | null;
  /** Applied in one of the two only; null when there is no migration history to compare. */
  migrations: { onlyInBase: string[]; onlyInBranch: string[] } | null;
  name: string;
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
  const [identity, migrations, { diff, tables }] = await Promise.all([
    worktreePath === null ? null : readWorktreeIdentity(worktreePath),
    compareMigrations(context, name, worktreePath === null ? [mainWorktreeRoot] : [worktreePath, mainWorktreeRoot]),
    computeSchemaDiff(ctx.connector, naming.baseDbName, name),
  ]);
  return { comparison: { base: naming.baseDbName, branch: identity?.branch ?? null, migrations, name, schema: diff }, tables };
}

export type OnProgress = (progress: DataDiffProgress) => void;

/** Run a comparison, which can take minutes, and meanwhile `show` a moving line that says how far it is; null once it is over. */
export async function showingProgress<T>(show: (line: string | null) => void, compare: (onProgress: OnProgress) => Promise<T>): Promise<T> {
  let latest: DataDiffProgress | undefined;
  let startedAt = 0;
  const ticker = setInterval(() => {
    if (latest !== undefined) {
      show(progressLine(latest, Date.now() - startedAt, Date.now()));
    }
  }, 100);
  try {
    return await compare((progress) => {
      startedAt ||= Date.now();
      latest = progress;
    });
  } finally {
    clearInterval(ticker);
    show(null);
  }
}

interface CompareOptions {
  /** How many rows of each kind `detail` lists per table. */
  limit?: number;
  onProgress?: OnProgress;
  only?: DataDiffTableRef;
  signal?: AbortSignal;
}

/** Compare the rows of `name` with the base's. Reads every table of both in full, or `only` one. */
export async function compareData(
  context: CliContext,
  name: string,
  { limit, ...options }: CompareOptions = {}
): Promise<{ data: DataDiff; detail: DataDiffDetail }> {
  const { detail, summary } = await computeDataDiff(context.ctx.connector, context.naming.baseDbName, name, {
    ...options,
    pkListCap: limit,
  });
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
  const [{ comparison }, { data, detail }] = await Promise.all([
    compareSchemas(context, name, worktreePath),
    compareData(context, name, options),
  ]);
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
