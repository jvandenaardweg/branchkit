/**
 * What a branch database has that the base has not, and the other way round: what a promote
 * brings in and what it discards. The comparison is @branchkit/core's; this module lays it out.
 */
import { computeDataDiff, type DataDiff, type DataDiffTableRef, ROW_DIFF_CAP, type TableDataDiff } from "@branchkit/core/data-diff";
import { dataDiffSummaryLine } from "@branchkit/core/promote-presentation";
import { missingFrom } from "@branchkit/core/worktree-migrations";

import type { CliContext } from "./context";
import { painter, table } from "./text-width";

export interface BranchDiff {
  base: string;
  /** The tables that differ, in rows or in columns. */
  data: DataDiff;
  /** Applied in one of the two only; null when there is no migration history to compare. */
  migrations: { onlyInBase: string[]; onlyInBranch: string[] } | null;
  name: string;
}

async function compareMigrations(context: CliContext, name: string, worktreePath: string): Promise<BranchDiff["migrations"]> {
  const { connector, migrations } = context.ctx;
  if (!migrations.guardsPromote) {
    return null;
  }
  const journals = [worktreePath, context.mainWorktreeRoot];
  const [base, branch] = await Promise.all(
    [context.naming.baseDbName, name].map((db) => migrations.listAppliedMigrations(connector, db, journals))
  );
  return base === null || branch === null ? null : { onlyInBase: missingFrom(branch, base), onlyInBranch: missingFrom(base, branch) };
}

/** Compare the database of the worktree at `worktreePath` with the base as it is now. Reads every table of both. */
export async function compareWithBase(context: CliContext, name: string, worktreePath: string, signal?: AbortSignal): Promise<BranchDiff> {
  const { ctx, naming } = context;
  const [migrations, { summary }] = await Promise.all([
    compareMigrations(context, name, worktreePath),
    computeDataDiff(ctx.connector, naming.baseDbName, name, { signal }),
  ]);
  const differs = (entry: TableDataDiff): boolean =>
    entry.status !== "identical" || entry.columnsOnlyInBase.length + entry.columnsOnlyInWorktree.length > 0;
  return {
    base: naming.baseDbName,
    data: { ...summary, tables: summary.tables.filter(differs) },
    migrations,
    name,
  };
}

const tableName = ({ schema, table: name }: DataDiffTableRef): string => (schema === "public" ? name : `${schema}.${name}`);
const count = (rows: number): string => rows.toLocaleString("en-US");

/** Both databases have the table, but which rows differ is not known. */
const isUncounted = (entry: TableDataDiff): boolean => entry.status === "differs" && entry.counts === null;

/** What a promote loses in rows and columns, in one line, naming the tables whose rows it can't speak for. */
export function lostDataLine({ data }: BranchDiff, color: boolean): string {
  const { text, tone } = dataDiffSummaryLine(data);
  const uncounted = data.tables.filter(isUncounted).map((entry) => tableName(entry.ref));
  const columns = data.tables.flatMap(({ columnsOnlyInBase, ref }) => columnsOnlyInBase.map((column) => `${tableName(ref)}.${column}`));
  const line = [
    // Rows are compared by the columns both have, so equal rows are not all there is to lose.
    data.totals.tablesDiffering === 0 && columns.length > 0 ? "Data: rows match in the columns both have" : text,
    ...(columns.length > 0 ? [`base columns lost: ${columns.join(", ")}`] : []),
    ...(uncounted.length > 0 ? [`not counted: rows of ${uncounted.join(", ")}`] : []),
  ].join(" · ");
  return tone === "red" || uncounted.length + columns.length > 0 ? painter(color)("red", line) : line;
}

/** The comparison as text: the schema, then the rows per table. */
export function diffLines({ base, data, migrations, name }: BranchDiff, color: boolean): string[] {
  const paint = painter(color);
  const added = (text: string): string => paint("green", `  + ${text}`);
  const gone = (text: string): string => paint("red", `  - ${text}`);
  const schema = [
    ...(migrations?.onlyInBranch ?? []).map((migration) => added(`migration ${migration}`)),
    ...(migrations?.onlyInBase ?? []).map((migration) => gone(`migration ${migration}`)),
    ...data.tables.flatMap(({ columnsOnlyInBase, columnsOnlyInWorktree, ref, status }) => [
      ...(status === "new" ? [added(`table ${tableName(ref)}`)] : []),
      ...(status === "dropped" ? [gone(`table ${tableName(ref)}`)] : []),
      ...columnsOnlyInWorktree.map((column) => added(`column ${tableName(ref)}.${column}`)),
      ...columnsOnlyInBase.map((column) => gone(`column ${tableName(ref)}.${column}`)),
    ]),
  ];
  const rows = data.tables.flatMap((entry) => {
    // A table only the base has is not compared: all of its rows are the base's alone.
    const lost = entry.status === "dropped" ? { added: 0, changed: 0, removed: entry.rowCount.base ?? 0 } : null;
    const counts = entry.counts ?? lost;
    const cells = counts === null ? [] : [counts.added, counts.changed, counts.removed];
    return cells.some((n) => n > 0) ? [[`  ${tableName(entry.ref)}`, ...cells.map((n) => (n === 0 ? "-" : count(n)))]] : [];
  });
  const uncounted = data.tables.filter(isUncounted).map(({ mode, ref, rowCount }) => {
    const why = mode === "too-large" ? `over ${count(ROW_DIFF_CAP)} rows` : "no primary key to match them by";
    return `  ${tableName(ref)}: ${count(rowCount.base ?? 0)} rows in ${base}, ${count(rowCount.worktree ?? 0)} here (${why})`;
  });
  return [
    `${paint("bold", name)} compared with ${base}`,
    ...(schema.length > 0 ? ["", "Schema", ...schema] : []),
    ...(rows.length > 0 ? ["", ...table([["Rows", "ADDED", "CHANGED", "ONLY IN BASE"], ...rows]).split("\n")] : []),
    ...(uncounted.length > 0 ? ["", "Rows differ, not counted one by one", ...uncounted] : []),
  ];
}
