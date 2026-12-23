/**
 * Rows that a migration adds. It adds them to base, to the branch and to the start, and a counter gives each a
 * number there: the same one everywhere, unless one of the three gave out more numbers before. The start only keeps
 * those that are the same row in both databases. The others are new on both sides, like rows that people add.
 */
import { quoteIdent } from "@branchkit/core/data-diff";
import type { Client } from "pg";

import { copyRows, queryRow } from "../snapshot-sync";
import { type Catalog, catalogDifferences, type Counted, plain, qualified, readCatalog, STATE_SCHEMA as S, type Table } from "./catalog";
import { type Change, keyColumns } from "./changes";
import { columnList, hasRow, queryRows, rowKey, rowOrder, sameValue } from "./session";
import { type Counter, IS_NEW, pointsAt, readCounters } from "./stays";

/** What to know of the start before a migration adds rows to it. */
export interface BeforeRows {
  counters: Counter[];
  /** The number of the first transaction that is not there yet. */
  since: string;
}

export async function readBeforeRows(client: Client): Promise<BeforeRows> {
  const counters = await readCounters(client);
  return { counters, ...(await queryRow<{ since: string }>(client, "SELECT pg_snapshot_xmax(pg_current_snapshot())::xid::text AS since")) };
}

/** Notes what was added since `before`, by one migration or by `several`. */
export async function noteRows(client: Client, before: BeforeRows, several: boolean): Promise<void> {
  await client.query(`INSERT INTO ${S}.migrated VALUES ($1)`, [before.since]);
  for (const { last, oid } of await readCounters(client)) {
    const above = before.counters.find((counter) => counter.oid === oid)?.last ?? null;
    if (last !== above) {
      await client.query(`INSERT INTO ${S}.numbers VALUES ($1, $2, $3, $4)`, [oid, above, last, several]);
    }
  }
}

/** Moves the start's counters past the rows that merges brought there, so that a migration goes on from the number it went on from in the others. */
export async function followNumbers(start: Client, others: Client[]): Promise<void> {
  const counters = (await Promise.all(others.map(readCounters))).flat();
  for (const { counted, from } of (await readCatalog(start)).tables.values()) {
    const given = counters.flatMap(({ last, name }) => (name === counted?.sequence ? (last ?? []) : []));
    if (counted === null || given.length < others.length) {
      continue;
    }
    const { column, down, sequence } = counted;
    const [beyond, last] = down ? ["<", "min"] : [">", "max"];
    // Not past a number that was written by hand: neither of the two came that far.
    await start.query(
      `SELECT setval(${start.escapeLiteral(sequence)}::regclass, f.id) FROM ${sequence} s,
        (SELECT ${last}(t.${column}) AS id FROM ${from} t WHERE ${given.map((id) => `NOT t.${column} ${beyond} ${id}`).join(" AND ")}) f
        WHERE f.id ${beyond} s.last_value OR (f.id = s.last_value AND NOT s.is_called)`
    );
  }
}

/** The numbers that a migration gave out in the start. */
interface Range {
  above: string | null;
  sequence: string;
  several: boolean;
  upto: string | null;
}

const isPast = ({ column, down }: Counted, { above }: Range): string =>
  above === null ? "true" : `t.${column} ${down ? "<" : ">"} ${above}`;
const isIn = (counted: Counted, range: Range): string =>
  `(${isPast(counted, range)} AND t.${counted.column} ${counted.down ? ">=" : "<="} ${range.upto})`;

/** Columns that get another value in every database: a random id, a number, a time. */
const VARYING_SQL = `SELECT n.nspname AS schema, c.relname AS name, a.attname AS column
  FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid JOIN pg_namespace n ON n.oid = c.relnamespace
  LEFT JOIN pg_attrdef f ON f.adrelid = a.attrelid AND f.adnum = a.attnum
  WHERE c.relkind IN ('r', 'p') AND a.attnum > 0 AND NOT a.attisdropped AND a.attgenerated = '' AND (a.attidentity <> ''
    OR a.atttypid IN ('timestamptz'::regtype, 'timestamp'::regtype, 'date'::regtype, 'time'::regtype, 'timetz'::regtype)
    OR EXISTS (SELECT FROM regexp_matches(f.adbin::text, ':funcid (\\d+)', 'g') AS m JOIN pg_proc p ON p.oid = m[1]::oid WHERE p.provolatile = 'v'))`;

/** Per table. What points at a random id varies along with it. */
async function readVarying(client: Client, { foreignKeys, tables }: Catalog): Promise<Map<string, Set<string>>> {
  const varying = new Map([...tables.keys()].map((name) => [name, new Set<string>()]));
  for (const { column, name, schema } of await queryRows<{ column: string; name: string; schema: string }>(client, VARYING_SQL)) {
    varying.get(qualified(schema, name))?.add(quoteIdent(column));
  }
  for (let more = true; more;) {
    more = false;
    for (const { child, childColumns, parent, parentColumns } of foreignKeys) {
      for (const [i, column] of parentColumns.entries()) {
        const isRandom = column !== tables.get(parent)?.counted?.column && varying.get(parent)?.has(column);
        if (isRandom && !varying.get(child)?.has(childColumns[i])) {
          varying.get(child)?.add(childColumns[i]);
          more = true;
        }
      }
    }
  }
  return varying;
}

const AGE = "branchkit_age";
/** Enough rows of a migration to tell which numbers it gave. */
const ENOUGH = 100;
const [IN_BASE, IN_BRANCH] = ["pg_temp.in_base", "pg_temp.in_branch"];

/** Takes the rows that migrations added out of the start, but for those that are the same row in base and in the branch. */
export async function sortOutRows(start: Client, base: Client, branch: Client, own: Map<string, string[]>): Promise<void> {
  const ranges = await queryRows<Range>(
    start,
    `SELECT format('%I.%I', n.nspname, c.relname) AS sequence, above::text, upto::text, several FROM ${S}.numbers
      JOIN pg_class c ON c.oid = sequence JOIN pg_namespace n ON n.oid = c.relnamespace`
  );
  if ((await queryRows(start, `SELECT FROM ${S}.migrated LIMIT 1`)).length === 0) {
    return;
  }
  const [catalog, ...others] = [await readCatalog(start, own), await readCatalog(base), await readCatalog(branch)];
  if (others.some((other) => catalogDifferences({ catalog, name: "" }, { catalog: other, name: "" }).length > 0)) {
    return; // Then a merge is refused.
  }
  const varying = await readVarying(start, catalog);

  await start.query("BEGIN");
  /** The tables that rows were taken out of. */
  const out = new Set<string>();
  const takeOut = async ({ counted, from, name }: Table, where: string): Promise<boolean> => {
    const ignored = [...(varying.get(name) as Set<string>), ...(counted ? [counted.column] : [])].map(plain);
    const { rowCount } = await start.query(
      `WITH gone AS (DELETE FROM ${from} t WHERE ${where} RETURNING t.*) INSERT INTO ${S}.added_rows SELECT $1, to_jsonb(gone) - $2::text[] FROM gone`,
      [name, ignored]
    );
    if (rowCount) {
      out.add(name);
    }
    return Boolean(rowCount);
  };
  /** Copies the rows of both databases that are `wanted`, as far as their `columns` go. */
  const load = async (table: Table, columns: string[], wanted: string): Promise<void> => {
    for (const [copy, database] of [
      [IN_BASE, base],
      [IN_BRANCH, branch],
    ] as const) {
      await start.query(`CREATE TABLE ${copy} AS SELECT ${columnList(columns)}, 0 AS ${AGE} FROM ${table.name} LIMIT 0`);
      await copyRows(database, `SELECT ${columnList(columns, "t")}, age(t.xmin) FROM ${table.from} t WHERE ${wanted}`, start, copy);
    }
  };

  for (const table of catalog.tables.values()) {
    const { columns, compared, counted, from, key, name } = table;
    const varies = varying.get(name) as Set<string>;
    if (key.some((column) => varies.has(column.name) && column.name !== counted?.column)) {
      // No row that was added here is in the others. One that isn't there may also have been deleted in both, which is as good as gone.
      const isNew = `age(t.xmin) <= (SELECT max(age(since)) FROM ${S}.migrated)`;
      if ((await queryRows(start, `SELECT FROM ${from} t WHERE ${isNew} LIMIT 1`)).length > 0) {
        await load(table, keyColumns(table), "true");
        const isThere = [IN_BASE, IN_BRANCH].map((copy) => hasRow(copy, "t", table));
        await takeOut(table, `${isNew} AND NOT (${isThere.join(" OR ")})`);
        await start.query(`DROP TABLE ${IN_BASE}, ${IN_BRANCH}`);
      }
      continue;
    }
    const mine = ranges.filter(({ sequence }) => sequence === counted?.sequence);
    if (counted === null || mine.length === 0) {
      continue;
    }
    await load(table, columns, mine.map((range) => isPast(counted, range)).join(" OR "));
    const hasNumber = `o.${counted.column} = t.${counted.column}`;
    const isAlike =
      compared
        .filter((column) => column !== counted.column && !varies.has(column))
        .map((column) => sameValue(`o.${column}`, `t.${column}`))
        .join(" AND ") || "true";
    const isSame = `${hasNumber} AND ${isAlike}`;
    for (const range of mine) {
      /**
       * Whether the migration gave the rows the same numbers there. More of them are alike then than with numbers that are
       * some further on, unless the table is new. And a row that is not the same was changed since: one that is as old
       * as the others has the number of another row.
       */
      const linesUp = async (copy: string): Promise<boolean> => {
        const { yes } = await queryRow<{ yes: boolean }>(
          start,
          `SELECT (${range.above === null} OR (SELECT coalesce(max(rows) FILTER (WHERE shift = 0) > coalesce(max(rows) FILTER (WHERE shift <> 0), 0), false)
              FROM (SELECT o.${counted.column} - t.${counted.column} AS shift, count(*) AS rows
                FROM (SELECT * FROM ${from} t WHERE ${isIn(counted, range)} LIMIT ${ENOUGH}) t JOIN ${copy} o ON ${isAlike} GROUP BY 1) r))
            AND NOT EXISTS (SELECT FROM (SELECT same, age, max(age) FILTER (WHERE same) OVER () AS oldest
              FROM (SELECT ${isSame} AS same, o.${AGE} AS age FROM ${from} t JOIN ${copy} o ON ${hasNumber} WHERE ${isIn(counted, range)}) r) r
              WHERE NOT same AND (${range.several} OR age >= oldest)) AS yes`
        );
        return yes;
      };
      if (!((await linesUp(IN_BASE)) && (await linesUp(IN_BRANCH)))) {
        const isInBoth = [IN_BASE, IN_BRANCH].map((copy) => `EXISTS (SELECT FROM ${copy} o WHERE ${isSame})`).join(" AND ");
        await takeOut(table, `${isIn(counted, range)} AND NOT (${isInBoth})`);
      }
    }
    // What differs everywhere is nobody's change. The branch's is as good as any.
    const values = columns
      .filter((column) => column !== counted.column && varies.has(column))
      .map((column) => `${column} = CASE WHEN ${sameValue(`b.${column}`, `o.${column}`)} THEN t.${column} ELSE o.${column} END`);
    if (values.length > 0) {
      const both = `${IN_BRANCH} o JOIN ${IN_BASE} b USING (${counted.column})`;
      await start.query(`UPDATE ${from} t SET ${values.join(", ")} FROM ${both} WHERE ${hasNumber}`);
    }
    await start.query(`DROP TABLE ${IN_BASE}, ${IN_BRANCH}`);
  }

  // A row whose key has the number of one that is gone can't be told apart by that key.
  for (let more = true; more;) {
    more = false;
    for (const foreignKey of catalog.foreignKeys) {
      const [child, parent] = [foreignKey.child, foreignKey.parent].map((name) => catalog.tables.get(name) as Table);
      if (out.has(parent.name) && keyColumns(child).some((column) => foreignKey.childColumns.includes(column))) {
        const isSet = foreignKey.childColumns.map((column) => `t.${column} IS NOT NULL`).join(" AND ");
        const isLeft = `${isSet} AND NOT EXISTS (SELECT FROM ${parent.from} p WHERE ${pointsAt("p", "t", foreignKey)})`;
        more = (await takeOut(child, isLeft)) || more;
      }
    }
  }
  await start.query(`TRUNCATE ${S}.numbers, ${S}.migrated`);
  await start.query("COMMIT");
}

/** The new rows that come over although the target has them already, under another number: a migration added them. */
export async function findDoubled(target: Client, start: Client, changes: Iterable<Change>): Promise<string[]> {
  const added = new Map<string, string[]>();
  for (const { name, row } of await queryRows<{ name: string; row: string }>(
    start,
    `SELECT name, row::text AS row FROM ${S}.added_rows WHERE row <> '{}'`
  )) {
    added.set(name, [...(added.get(name) ?? []), row]);
  }
  const doubled: string[][] = [];
  for (const { after, table } of changes) {
    if (added.has(table.name)) {
      const rows = await queryRows<{ key: string[] }>(
        target,
        `SELECT ${rowKey("a", table)} AS key FROM ${after} a WHERE a.${IS_NEW} AND to_jsonb(a) @> ANY ($1::jsonb[]) ORDER BY ${rowOrder("a", table)}`,
        [added.get(table.name)]
      );
      doubled.push(rows.map(({ key }) => `${table.label} ${key.join("/")}`));
    }
  }
  return doubled.flat();
}
