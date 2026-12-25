/**
 * `branchkit diff`: a branch's database beside the base. The comparison itself is in ../diff.
 */
import { type DataDiff, tableKey } from "@branchkit/core/data-diff";
import { RefusalError } from "@branchkit/core/errors";
import { listDifferingRows, readRow } from "@branchkit/core/table-rows";
import { readDbMeta } from "@branchkit/core/worktree-ops";
import { type BranchDb, findBranchDb } from "@branchkit/node/checkout";

import { compareData, compareSchemas, findTable, type SchemaComparison } from "../diff";
import { type Globals, type Io, print } from "../io";
import { diffCommand, NOT_COMPARED, overviewLines, rowLines, tableItems, tableLines, tableName } from "../output/diff-lines";
import { quoted } from "../output/text";
import { painter } from "../output/text-width";
import { isBaseName, namedBranchDb, onTheBase, ownDb, type Target, withTarget } from "./target";

/** Off a terminal there is no width to stay in, but a long value must still not make a line of pages. */
const DIFF_COLUMNS = 160;

/** How many of the rows that differ in a table `diff` lists, of each kind: to read, and for a program. */
const DIFF_ROWS = 10;
const DIFF_ROWS_JSON = 1000;

/** The database `diff` compares with the base: in the primary checkout that of the branch it is given, as with `merge`, elsewhere the worktree's own. */
async function comparedDb(target: Target, name: string | undefined): Promise<Pick<BranchDb, "dbName" | "path">> {
  if (target.checkout.state === "primary") {
    const { baseDbName } = target.naming;
    return namedBranchDb(target, name, {
      base: "Name the branch to compare with it: `branchkit diff <branch>`",
      none: `say which branch to compare with ${baseDbName}: \`branchkit diff <branch>\``,
      verb: "compare",
    });
  }
  return { dbName: await ownDb(target, "compare"), path: target.worktreePath };
}

/** Says of what differs that the base can have changed it too, and what tells who did. That is a merge, which refuses while migrations differ, and without a record of what the branch began with. */
async function noteSides(io: Io, target: Target, { base, branch, database, migrations }: SchemaComparison, data: DataDiff): Promise<void> {
  if (data.tables.length === 0) {
    return;
  }
  const name = branch ?? database;
  const command = `branchkit merge ${quoted(name)} --dry-run`;
  const { start } = await readDbMeta(target.ctx.connector, database);
  const isSame = migrations === null || migrations.onlyInBase.length + migrations.onlyInBranch.length === 0;
  const how = target.checkout.state === "primary" ? `\`${command}\`` : await onTheBase(target, command);
  io.err(
    `note: ${base} can have changed too since ${name} began, so not every difference is a change of ${name}${isSame && start !== undefined ? `. What ${name} changed itself: ${how}` : ""}`
  );
}

/**
 * `diff` — what a branch's database has that the base has not, and the other way round, in three steps:
 * the tables that differ, one table, and one row of it by its primary key. Only reads.
 * Row values are printed only for that one row: agents may run the bare command unasked.
 * `typed`: the branch, the table and the key. The branch is only needed while the primary checkout works on the base.
 */
export function runDiff(globals: Globals, io: Io, typed: string[]): Promise<void> {
  return withTarget(globals, io, async (context) => {
    const { checkout, ctx, mainWorktreeRoot, naming } = context;
    const [first] = typed;
    const { dbName, path } = await comparedDb(context, first);
    const onBase = checkout.state === "primary";
    const columns = io.columns ?? DIFF_COLUMNS;
    const show = (json: object, lines: string[]): void => print(globals, io, json, lines.join("\n"));
    const { comparison, tables } = await compareSchemas(context, dbName, path);
    const branchArg = onBase ? [first] : [];
    // In a worktree `diff main` is what `diff` does anyway, and so is its own branch or database. A table with that name comes first.
    const hasBranch =
      onBase ||
      (first !== undefined &&
        findTable(tables, first) === undefined &&
        ([comparison.branch, dbName].includes(first) || (await isBaseName(context, first))));
    const [wanted, ...pk] = hasBranch ? typed.slice(1) : typed;
    if (wanted === undefined) {
      const { data } = await compareData(context, dbName);
      const diff = { ...comparison, data };
      const [item] = tableItems(diff);
      const more = item === undefined ? [] : ["", painter(io.color)("dim", `One table: ${diffCommand([...branchArg, item.name])}`)];
      show({ ...diff, notCompared: NOT_COMPARED }, [...overviewLines(diff, io.color, io.columns), ...more]);
      await noteSides(io, context, comparison, data);
      return;
    }
    const ref = findTable(tables, wanted);
    if (ref === undefined) {
      const other = !onBase && (await findBranchDb(ctx, mainWorktreeRoot, wanted)).exists;
      throw new RefusalError(
        other
          ? `here \`branchkit diff\` compares ${dbName} with ${naming.baseDbName}. For ${wanted}: ${await onTheBase(context, diffCommand([wanted]))}`
          : `neither ${naming.baseDbName} nor ${dbName} has a table ${wanted}`,
        { code: other ? "wrong-checkout" : "not-found" }
      );
    }
    const name = tableName(ref);
    if (pk.length > 0) {
      const { base, branch, database } = comparison;
      const { pkColumns, row } = await readRow(ctx.connector, naming.baseDbName, dbName, ref, pk);
      if (pkColumns.length === 0) {
        throw new RefusalError(`${name} has no primary key that both databases have, so none of its rows can be looked up`, {
          code: "no-primary-key",
        });
      }
      if (pkColumns.length !== pk.length) {
        throw new RefusalError(
          `a row of ${name} is found by its ${pkColumns.join(" and ")}: ${diffCommand([...branchArg, name])} ${pkColumns.map((column) => `<${column}>`).join(" ")}`,
          { code: "usage" }
        );
      }
      if (row === null) {
        throw new RefusalError(`neither ${naming.baseDbName} nor ${dbName} has a row ${pk.join(" ")} in ${name}`, { code: "not-found" });
      }
      const { worktree, ...found } = row;
      show({ base, branch, database, row: { ...found, branch: worktree }, table: ref }, rowLines(name, row, io.color, columns, branchArg));
      return;
    }
    const limit = globals.json ? DIFF_ROWS_JSON : DIFF_ROWS;
    const { data, detail } = await compareData(context, dbName, { limit, only: ref });
    const [entry] = data.tables;
    const rows = entry === undefined ? [] : await listDifferingRows(ctx.connector, naming.baseDbName, dbName, entry, { detail, limit });
    const schema = { enums: [], tables: comparison.schema.tables.filter((other) => tableKey(other.ref) === tableKey(ref)) };
    const [item = { name, ref }] = tableItems({ data, schema });
    show({ ...comparison, data, rows, schema }, tableLines(item, rows, io.color, columns, branchArg));
    await noteSides(io, context, comparison, data);
  });
}
