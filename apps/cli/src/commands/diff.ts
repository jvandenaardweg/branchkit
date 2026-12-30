/**
 * `branchkit diff`: a branch's database beside the base. The comparison itself is in ../diff.
 */
import { type DataDiff, tableKey } from "@branchkit/core/data-diff";
import { RefusalError } from "@branchkit/core/errors";
import type { SchemaDiff } from "@branchkit/core/schema-diff";
import { listDifferingRows, readRow } from "@branchkit/core/table-rows";
import { readDbMeta } from "@branchkit/core/worktree-ops";
import { type BranchDb, findBranchDb } from "@branchkit/node/checkout";

import { compareData, compareSchemas, findTable, type SchemaComparison } from "../diff";
import { type Globals, type Io, print } from "../io";
import { diffCommand, NOT_COMPARED, overviewLines, rowLines, tableItems, tableLines, tableName } from "../output/diff-lines";
import { quoted } from "../output/text";
import { painter } from "../output/text-width";
import { isBaseName, namedBranchDb, onTheBase, ownDb, refuseUnnamed, type Target, withTarget } from "./target";

/** Off a terminal there is no width to stay in, but a long value must still not make a line of pages. */
const DIFF_COLUMNS = 160;

/** How many of the rows that differ in a table `diff` lists, of each kind: to read, and for a program. */
const DIFF_ROWS = 10;
const DIFF_ROWS_JSON = 1000;

/** What `diff` was asked to compare with the base. */
interface Asked {
  /** The branch, for a command that says more: nothing when that is the one it runs on. */
  branchArg: string[];
  dbName: string;
  schemas: Awaited<ReturnType<typeof compareSchemas>>;
  /** The table and the key of a row, as far as they were given. */
  words: string[];
}

/**
 * Where the primary checkout works on the base, the first word is the branch, as with `merge`. Elsewhere it is a table of the
 * checkout's own database, unless that has none: then the branch it can be too. `table`: the one of `--table`, so the first word is none.
 */
async function whatIsAsked(target: Target, typed: string[], table: string | undefined): Promise<Asked> {
  const { checkout, ctx, mainWorktreeRoot, naming, worktreePath } = target;
  const [first, ...rest] = typed;
  const { baseDbName } = naming;
  const wordsOf = (words: string[]): string[] => (table === undefined ? words : [table, ...words]);

  const compare = async (db: Pick<BranchDb, "dbName" | "path">, branchArg: string[], words: string[]): Promise<Asked> => ({
    branchArg,
    dbName: db.dbName,
    schemas: await compareSchemas(target, db.dbName, db.path),
    words: wordsOf(words),
  });

  if (checkout.state === "primary") {
    if (first === undefined) {
      return refuseUnnamed(target, `say which branch to compare with ${baseDbName}: \`branchkit diff <branch>\``);
    }

    const words = { base: "Name the branch to compare with it: `branchkit diff <branch>`", verb: "compare" };

    return compare(await namedBranchDb(target, first, words), [first], rest);
  }

  const compareOwn = async (words: string[]): Promise<Asked> =>
    compare({ dbName: await ownDb(target, "compare"), path: worktreePath }, [], words);

  const isOwn = checkout.state === "own";
  // Its tables tell whether the first word is one.
  const own = isOwn && table === undefined ? await compareOwn(typed) : null;

  if (first !== undefined && findTable(own?.schemas.tables ?? [], first) === undefined) {
    // `diff main` is what `diff` does anyway, and so is the branch itself, or its database.
    if (isOwn && ([checkout.identity.branch, checkout.dbName].includes(first) || (await isBaseName(target, first)))) {
      return own === null ? compareOwn(rest) : { ...own, words: wordsOf(rest) };
    }

    const other = await findBranchDb(ctx, mainWorktreeRoot, first);

    if (other.exists) {
      return compare(other, [first], rest);
    }
  }

  return own ?? compareOwn(typed);
}

/** Whether a merge can match the tables: it refuses when one side lacks a table or a column, or has another type or primary key. A default or an index may differ. */
const canMatchTables = ({ tables }: SchemaDiff): boolean =>
  tables.every(
    ({ change, columns, constraints }) =>
      change === "changed" &&
      columns.every(({ base, branch }) => base !== null && branch !== null && base.type === branch.type) &&
      !constraints.some(({ definition }) => definition.startsWith("PRIMARY KEY"))
  );

/**
 * Says of what differs that the base can have changed it too, and what tells who did. That is a merge, which refuses while
 * migrations or tables differ, and without a record of what the branch began with.
 */
async function noteSides(
  io: Io,
  target: Target,
  branchArg: string[],
  { base, branch, database, migrations, schema }: SchemaComparison,
  data: DataDiff
): Promise<void> {
  if (data.tables.length === 0) {
    return;
  }

  const name = branch ?? database;
  const command = `branchkit merge ${branchArg.map((arg) => `${quoted(arg)} `).join("")}--dry-run`;
  const { start } = await readDbMeta(target.ctx.connector, database);
  const isMigrated = migrations === null || migrations.onlyInBase.length + migrations.onlyInBranch.length === 0;
  const canMerge = isMigrated && start !== undefined && canMatchTables(schema);
  const how = branchArg.length === 0 || target.checkout.state === "primary" ? `\`${command}\`` : await onTheBase(target, command);

  io.err(
    `note: ${base} can have changed too since ${name} began, so not every difference is a change of ${name}${canMerge ? `. What ${name} changed itself: ${how}` : ""}`
  );
}

/**
 * `diff` — what a branch's database has that the base has not, and the other way round, in three steps:
 * the tables that differ, one table, and one row of it by its primary key. Only reads.
 * Row values are printed only for that one row: agents may run the bare command unasked.
 * `typed`: the branch, the table and the key. The branch is only needed while the primary checkout works on the base.
 * `opts.table`: the table, when that is not one of them.
 */
export function runDiff(globals: Globals, io: Io, typed: string[], opts: { table?: string }): Promise<void> {
  return withTarget(globals, io, async (context) => {
    const { ctx, naming } = context;
    const { branchArg, dbName, schemas, words } = await whatIsAsked(context, typed, opts.table);
    const { comparison, logs, tables } = schemas;
    const [wanted, ...pk] = words;
    const columns = io.columns ?? DIFF_COLUMNS;
    const show = (json: object, lines: string[]): void => print(globals, io, json, lines.join("\n"));

    if (wanted === undefined) {
      const { data } = await compareData(context, dbName, { without: logs });
      const diff = { ...comparison, data };
      const [item] = tableItems(diff);
      const more = item === undefined ? [] : ["", painter(io.color)("dim", `One table: ${diffCommand([...branchArg, item.name])}`)];

      show({ ...diff, notCompared: NOT_COMPARED }, [...overviewLines(diff, io.color, io.columns), ...more]);
      await noteSides(io, context, branchArg, comparison, data);

      return;
    }

    const ref = findTable(tables, wanted);

    if (ref === undefined) {
      throw new RefusalError(`neither ${naming.baseDbName} nor ${dbName} has a table ${wanted}`, { code: "NOT_FOUND" });
    }

    const name = tableName(ref);

    if (pk.length > 0) {
      const { base, branch, database } = comparison;
      const { pkColumns, row } = await readRow(ctx.connector, naming.baseDbName, dbName, ref, pk);

      if (pkColumns.length === 0) {
        throw new RefusalError(`${name} has no primary key that both databases have, so none of its rows can be looked up`, {
          code: "NO_PRIMARY_KEY",
        });
      }

      if (pkColumns.length !== pk.length) {
        throw new RefusalError(
          `a row of ${name} is found by its ${pkColumns.join(" and ")}: ${diffCommand([...branchArg, name])} ${pkColumns.map((column) => `<${column}>`).join(" ")}`,
          { code: "USAGE" }
        );
      }

      if (row === null) {
        throw new RefusalError(`neither ${naming.baseDbName} nor ${dbName} has a row ${pk.join(" ")} in ${name}`, { code: "NOT_FOUND" });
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
    await noteSides(io, context, branchArg, comparison, data);
  });
}
