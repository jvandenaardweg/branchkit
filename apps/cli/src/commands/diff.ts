/**
 * `branchkit diff`: a branch's database beside the base. The comparison itself is in ../diff.
 */
import { type DataDiff, tableKey } from "@branchkit/core/data-diff";
import { RefusalError } from "@branchkit/core/errors";
import { listDifferingRows, readRow } from "@branchkit/core/table-rows";
import { type BranchDb, findBranchDb } from "@branchkit/node/checkout";
import { askingGitOnce } from "@branchkit/node/exec-git";

import { canMatchTables } from "../actions/merge";
import { compareData, compareSchemas, findTable } from "../diff";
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

/** `typed` with the branch in front of the table, for who typed them the other way round: `diff products add-sale`. */
async function branchFirst(target: Target, typed: string[]): Promise<string[]> {
  const [first, second, ...rest] = typed;
  const { ctx, mainWorktreeRoot } = target;

  if (second === undefined) {
    return typed;
  }

  const isOne = async (name: string): Promise<boolean> =>
    (await isBaseName(target, name)) || (await findBranchDb(ctx, mainWorktreeRoot, name)).exists;

  // The usual order first: then the second word, which is a table, isn't looked for among the branches.
  return !(await isOne(first)) && (await isOne(second)) ? [second, first, ...rest] : typed;
}

/**
 * Where the primary checkout works on the base, the first word is the branch, as with `merge`. Elsewhere it is a table of the
 * checkout's own database, unless that has none: then the branch it can be too. `table`: the one of `--table`, so the first word is none.
 */
async function whatIsAsked(target: Target, given: string[], table: string | undefined): Promise<Asked> {
  const { checkout, ctx, mainWorktreeRoot, naming, worktreePath } = target;
  // With a database of its own, the second word can be the key of a row: that is looked up first.
  const typed = checkout.state === "own" || table !== undefined ? given : await branchFirst(target, given);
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

/**
 * Says of what differs that the base can have changed it too, and what tells who did. That is a merge, which refuses while
 * migrations or tables differ, and without the data the branch began with.
 */
async function noteSides(io: Io, target: Target, { branchArg, schemas: { comparison, tools } }: Asked, data: DataDiff): Promise<void> {
  if (data.tables.length === 0) {
    return;
  }

  const { base, branch, database, migrations } = comparison;
  const name = branch ?? database;
  const command = `branchkit merge ${branchArg.map((arg) => `${quoted(arg)} `).join("")}--dry-run`;
  const isMigrated = migrations === null || migrations.onlyInBase.length + migrations.onlyInBranch.length === 0;
  // Not a reason for a diff to fail: another process can be replacing the data the branch began with.
  const canMerge = isMigrated && (await canMatchTables(target, database, tools).catch(() => false));
  const how = branchArg.length === 0 || target.checkout.state === "primary" ? `\`${command}\`` : await onTheBase(target, command);

  io.err(
    `note: ${base} can have changed too since ${name} began, so not every difference is a change of ${name}${canMerge ? `. What ${name} changed itself: ${how}` : ""}`
  );
}

/**
 * `diff` — what a branch's database has that the base has not, and the other way round, in three steps:
 * the tables that differ, one table, and one row of it by its primary key. Only reads.
 * Row values are printed only for that one row: agents may run the bare command unasked.
 * `typed`: the branch, the table and the key. The branch is only needed while the primary checkout works on the base, and can come
 * after the table.
 * `opts.table`: the table, when that is not one of them.
 */
export function runDiff(globals: Globals, io: Io, typed: string[], opts: { table?: string }): Promise<void> {
  return withTarget(
    globals,
    io,
    askingGitOnce((context) => showDiff(globals, io, context, typed, opts.table))
  );
}

/** {@link runDiff} of `target`. */
async function showDiff(globals: Globals, io: Io, target: Target, typed: string[], table: string | undefined): Promise<void> {
  const { ctx, naming } = target;
  const asked = await whatIsAsked(target, typed, table);
  const { branchArg, dbName, schemas, words } = asked;
  const { comparison, logs, tables } = schemas;
  const [wanted, ...pk] = words;
  const columns = io.columns ?? DIFF_COLUMNS;
  const show = (json: object, lines: string[]): void => print(globals, io, json, lines.join("\n"));

  if (wanted === undefined) {
    const { data } = await compareData(target, dbName, { without: logs });
    const diff = { ...comparison, data };
    const [item] = tableItems(diff);
    const more = item === undefined ? [] : ["", painter(io.color)("dim", `One table: ${diffCommand([...branchArg, item.name])}`)];

    show({ ...diff, notCompared: NOT_COMPARED }, [...overviewLines(diff, io.color, io.columns), ...more]);
    await noteSides(io, target, asked, data);

    return;
  }

  const ref = findTable(tables, wanted);

  // A word that is no table or key here can be the branch, behind the table.
  const typedAgain = async (): Promise<string[]> => (table === undefined ? branchFirst(target, typed) : typed);

  if (ref === undefined) {
    const turned = await typedAgain();

    if (turned !== typed) {
      return showDiff(globals, io, target, turned, table);
    }

    throw new RefusalError(`neither ${naming.baseDbName} nor ${dbName} has a table ${wanted}`, { code: "NOT_FOUND" });
  }

  const name = tableName(ref);

  if (pk.length > 0) {
    const { base, branch, database } = comparison;
    const { pkColumns, row } = await readRow(ctx.connector, naming.baseDbName, dbName, ref, pk);
    const turned = row === null ? await typedAgain() : typed;

    if (turned !== typed) {
      return showDiff(globals, io, target, turned, table);
    }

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
  const { data, detail } = await compareData(target, dbName, { limit, only: ref });
  const [entry] = data.tables;
  const rows = entry === undefined ? [] : await listDifferingRows(ctx.connector, naming.baseDbName, dbName, entry, { detail, limit });
  const schema = { enums: [], tables: comparison.schema.tables.filter((other) => tableKey(other.ref) === tableKey(ref)) };
  const [item = { name, ref }] = tableItems({ data, schema });

  show({ ...comparison, data, rows, schema }, tableLines(item, rows, io.color, columns, branchArg));
  await noteSides(io, target, asked, data);
}
