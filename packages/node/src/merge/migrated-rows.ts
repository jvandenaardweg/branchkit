/**
 * Rows that a migration adds. It adds them to base, to the branch and to the start, and a counter gives each a
 * number there: the same one everywhere, unless one of the three gave out more numbers before. The start only keeps
 * those that are the same row in both databases. The others are new on both sides, like rows that people add.
 */
import { quoteIdent } from "@branchkit/core/data-diff";
import type { Client } from "pg";

import { copyRows, groupSql, inGroups, queryRow, readSequences, type Sequence } from "../snapshot-sync";
import {
  type Catalog,
  catalogDifferences,
  type CatalogOptions,
  type Counted,
  plain,
  qualified,
  readCatalog,
  STATE_SCHEMA as S,
  type Table,
} from "./catalog";
import { type Change, keyColumns } from "./changes";
import { columnList, hasRow, queryRows, rowKey, rowOrder, sameKey, sameValue } from "./session";
import { type Counter, IS_NEW, pointsAt, readCounters } from "./stays";

/** What to know of the start before a migration adds rows to it. */
export interface BeforeRows {
  counters: Counter[];
  /** The same counters, also with what was set for one that gave out no number yet. */
  sequences: Sequence[];
  /** The number of the first transaction that is not there yet. */
  since: string;
}

export async function readBeforeRows(client: Client): Promise<BeforeRows> {
  const [counters, sequences] = [await readCounters(client), await readSequences(client)];

  return {
    counters,
    sequences,
    ...(await queryRow<{ since: string }>(client, "SELECT pg_snapshot_xmax(pg_current_snapshot())::xid::text AS since")),
  };
}

/** Notes what was added since `before`, by one migration or by `several`. */
export async function noteRows(client: Client, before: BeforeRows, several: boolean): Promise<void> {
  await client.query(`INSERT INTO ${S}.migrated VALUES ($1)`, [before.since]);

  for (const { last, oid } of await readCounters(client)) {
    const known = before.counters.find((counter) => counter.oid === oid);

    if (last !== (known?.last ?? null)) {
      await client.query(`INSERT INTO ${S}.numbers VALUES ($1, $2, $3, $4, $5)`, [oid, known?.last, last, known === undefined, several]);
    }
  }
}

/** The copies that {@link keepOldRows} made. */
const OLD_ROWS_SQL = `pg_class k WHERE k.relnamespace = to_regnamespace('${S}') AND k.relname ~ '^old_[0-9]+$'`;

async function dropOldRows(client: Client): Promise<void> {
  for (const { copy } of await queryRows<{ copy: string }>(client, `SELECT k.oid::regclass::text AS copy FROM ${OLD_ROWS_SQL}`)) {
    await client.query(`DROP TABLE ${copy}`);
  }
}

/**
 * Keeps what the start's rows have in the columns of {@link VARYING_SQL}, as it was before the migrations that
 * {@link sortOutRows} has yet to look at. By numbers, which stay the same when a table or a column gets another name.
 */
export async function keepOldRows(client: Client): Promise<void> {
  if ((await queryRows(client, `SELECT FROM ${S}.migrated LIMIT 1`)).length > 0) {
    return;
  }

  const catalog = await readCatalog(client);
  const varying = await readVarying(client, catalog);

  await client.query("BEGIN");
  // Not something for an event trigger of the project to see.
  await client.query("SET LOCAL session_replication_role = replica");
  await dropOldRows(client);

  for (const table of catalog.tables.values()) {
    const keys = keyColumns(table);
    const columns = varyingValues(table, varying);

    if (keys.length > 0 && columns.length > 0) {
      const [{ copy, kept }] = await queryRows<{ copy: string; kept: string }>(
        client,
        `SELECT 'old_' || attrelid AS copy, string_agg(format('t.%I AS c%s', attname, attnum), ', ') AS kept
          FROM pg_attribute WHERE attrelid = $1::regclass AND attname = ANY ($2) GROUP BY attrelid`,
        [table.name, [...keys, ...columns].map(plain)]
      );

      await client.query(`CREATE TABLE ${S}.${copy} AS SELECT ${kept} FROM ${table.from} t`);
      await client.query(`ANALYZE ${S}.${copy}`);
    }
  }

  await client.query("COMMIT");
}

/** Per table, the copy of its old rows, and the name in there of each column that it has. */
async function readOldRows(client: Client): Promise<Map<string, { columns: Map<string, string>; copy: string }>> {
  const rows = await queryRows<{ column: string; copy: string; kept: string; name: string; schema: string }>(
    client,
    `SELECT n.nspname AS schema, c.relname AS name, a.attname AS column, ka.attname AS kept, k.oid::regclass::text AS copy
      FROM (SELECT k.oid, k.relname FROM ${OLD_ROWS_SQL}) k JOIN pg_attribute ka ON ka.attrelid = k.oid AND ka.attnum > 0
      JOIN pg_class c ON 'old_' || c.oid = k.relname JOIN pg_namespace n ON n.oid = c.relnamespace
      JOIN pg_attribute a ON a.attrelid = c.oid AND 'c' || a.attnum = ka.attname AND NOT a.attisdropped`
  );

  const old = new Map<string, { columns: Map<string, string>; copy: string }>();

  for (const { column, copy, kept, name, schema } of rows) {
    const table = qualified(schema, name);

    old.set(table, { columns: (old.get(table)?.columns ?? new Map<string, string>()).set(quoteIdent(column), kept), copy });
  }

  return old;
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
  /** The migration made the counter too. One that was there, and never gave out a number, can have done so elsewhere. */
  isNew: boolean;
  sequence: string;
  several: boolean;
  upto: string | null;
}

const isPast = ({ column, down }: Counted, { above }: Range): string =>
  above === null ? "true" : `t.${column} ${down ? "<" : ">"} ${above}`;

const isIn = (counted: Counted, range: Range): string =>
  `(${isPast(counted, range)} AND t.${counted.column} ${counted.down ? ">=" : "<="} ${range.upto})`;

/** Columns that can get another value in every database: a random id, a number, a time. `byDefault`: they do unless one is given. */
const VARYING_SQL = `SELECT n.nspname AS schema, c.relname AS name, a.attname AS column,
    a.attidentity <> '' OR coalesce(d.varies OR f.adbin::text LIKE '%SQLVALUEFUNCTION%', false) AS "byDefault"
  FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid JOIN pg_namespace n ON n.oid = c.relnamespace
  LEFT JOIN pg_attrdef f ON f.adrelid = a.attrelid AND f.adnum = a.attnum
  LEFT JOIN LATERAL (SELECT bool_or(p.provolatile = 'v') AS random, bool_or(p.provolatile <> 'i') AS varies
    FROM regexp_matches(f.adbin::text, ':funcid ([0-9]+)', 'g') AS m JOIN pg_proc p ON p.oid = m[1]::oid) d ON true
  WHERE c.relkind IN ('r', 'p') AND a.attnum > 0 AND NOT a.attisdropped AND a.attgenerated = '' AND (a.attidentity <> '' OR d.random
    OR a.atttypid IN ('timestamptz'::regtype, 'timestamp'::regtype, 'date'::regtype, 'time'::regtype, 'timetz'::regtype))`;

/** Per table, those columns, and whether it is by default. What points at a random id varies along with it. */
async function readVarying(client: Client, { foreignKeys, tables }: Catalog): Promise<Map<string, Map<string, boolean>>> {
  const varying = new Map([...tables.keys()].map((name) => [name, new Map<string, boolean>()]));
  const rows = await queryRows<{ byDefault: boolean; column: string; name: string; schema: string }>(client, VARYING_SQL);

  for (const { byDefault, column, name, schema } of rows) {
    varying.get(qualified(schema, name))?.set(quoteIdent(column), byDefault);
  }

  for (let more = true; more;) {
    more = false;

    for (const { child, childColumns, parent, parentColumns } of foreignKeys) {
      for (const [i, column] of parentColumns.entries()) {
        const isRandom = column !== tables.get(parent)?.counted?.column && varying.get(parent)?.has(column);

        if (isRandom && !varying.get(child)?.has(childColumns[i])) {
          varying.get(child)?.set(childColumns[i], true);
          more = true;
        }
      }
    }
  }

  return varying;
}

/** The varying columns of `table` that are no part of what tells its rows apart. */
function varyingValues(table: Table, varying: Map<string, Map<string, boolean>>): string[] {
  const { compared, counted, name } = table;
  const keys = keyColumns(table);

  return compared.filter((column) => varying.get(name)?.has(column) && column !== counted?.column && !keys.includes(column));
}

const AGE = "branchkit_age";
/** Enough rows of a migration to tell which numbers it gave. */
const ENOUGH = 100;

/** Below this many rows, two people can have changed every one of them. */
export const FEW_ROWS = 5;
const [IN_BASE, IN_BRANCH] = ["pg_temp.in_base", "pg_temp.in_branch"];

/** Takes the rows that migrations added out of the start, but for those that are the same row in base and in the branch. */
export async function sortOutRows(start: Client, base: Client, branch: Client, options: CatalogOptions): Promise<void> {
  const ranges = await queryRows<Range>(
    start,
    `SELECT format('%I.%I', n.nspname, c.relname) AS sequence, above::text, upto::text, is_new AS "isNew", several FROM ${S}.numbers
      JOIN pg_class c ON c.oid = sequence JOIN pg_namespace n ON n.oid = c.relnamespace`
  );

  if ((await queryRows(start, `SELECT FROM ${S}.migrated LIMIT 1`)).length === 0) {
    return;
  }

  const [catalog, ...others] = [await readCatalog(start, options), await readCatalog(base, options), await readCatalog(branch, options)];

  if (others.some((other) => catalogDifferences({ catalog, name: "" }, { catalog: other, name: "" }).length > 0)) {
    return; // Then a merge is refused.
  }

  const varying = await readVarying(start, catalog);
  const oldRows = await readOldRows(start);

  await start.query("BEGIN");
  /** The tables that rows were taken out of. */
  const out = new Set<string>();
  /** Those of which a migration can have made up the keys. */
  const madeUp = new Set<string>();

  const takeOut = async ({ counted, from, name }: Table, where: string, ids: string[] = []): Promise<boolean> => {
    const ignored = [...ids, ...(varying.get(name) as Map<string, boolean>).keys(), ...(counted ? [counted.column] : [])].map(plain);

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

  /** Takes out the rows of `table` that got their number from a migration, but have another one in one of the two, or are another row there. */
  const sortOutNumbers = async (table: Table, counted: Counted, mine: Range[]): Promise<void> => {
    const { columns, compared, from, name } = table;
    const varies = varying.get(name) as Map<string, boolean>;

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
       * some further on, unless the counter is new. And a row that is not the same was changed since: one that is as old
       * as the others has the number of another row.
       */
      const linesUp = async (copy: string): Promise<boolean> => {
        const { yes } = await queryRow<{ yes: boolean }>(
          start,
          `SELECT (${range.isNew} OR (SELECT coalesce(max(rows) FILTER (WHERE shift = 0) > coalesce(max(rows) FILTER (WHERE shift <> 0), 0), false)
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

    await start.query(`DROP TABLE ${IN_BASE}, ${IN_BRANCH}`);
  };

  const isWritten = `age(t.xmin) <= (SELECT max(age(since)) FROM ${S}.migrated)`;

  /**
   * What a migration wrote with another value in every database, like the time it ran, is nobody's change. So the start gets
   * the value of one of the two: of the one where nobody changed the row since, as what was changed in the other still is a change.
   * Not a value that the row had before: when that is another one in both now, two people changed it.
   */
  const evenOut = async (table: Table): Promise<void> => {
    const { from, key, name } = table;
    const varies = varying.get(name) as Map<string, boolean>;
    const keys = keyColumns(table);
    const columns = varyingValues(table, varying);

    if (key.length === 0 || columns.length === 0) {
      return;
    }

    const { rows } = await queryRow<{ rows: number }>(start, `SELECT count(*)::float8 AS rows FROM ${from}`);
    const group = groupSql(keys, rows);
    // One transaction wrote either such values or the same everywhere, so that is asked of some of its rows.
    const groups = new Map<string, string[]>();

    for (const { bucket, xmin } of await queryRows<{ bucket: string; xmin: string }>(
      start,
      `SELECT DISTINCT ${group}::text AS bucket, t.xmin::text AS xmin FROM ${from} t WHERE ${isWritten}`
    )) {
      groups.set(xmin, [...(groups.get(xmin) ?? []), bucket]);
    }

    if (groups.size === 0) {
      return;
    }

    await load(table, [...keys, ...columns], inGroups(group, [...new Set([...groups.values()].flatMap((all) => all.slice(0, ENOUGH)))]));
    // A table that the migrations made has no old rows, and neither has one that got another key.
    const old = oldRows.get(name);
    const known = old && keys.every((column) => old.columns.has(column)) ? old : null;
    // As text, as a migration can change a type.
    const isOld = keys.map((column) => `w.${known?.columns.get(column)}::text COLLATE "C" = t.${column}::text COLLATE "C"`).join(" AND ");

    const inAll = `${from} t JOIN ${IN_BASE} b ON ${sameKey("b", "t", key)} JOIN ${IN_BRANCH} o ON ${sameKey("o", "t", key)}
      ${known ? `LEFT JOIN ${known.copy} w ON ${isOld}` : ""} WHERE ${isWritten}`;

    /** Whether the row was there before the migrations, with a value of its own in `column`. */
    const wasThere = (column: string): string => (known?.columns.has(column) ? "w.ctid IS NOT NULL" : "false");

    /** Whether a migration gave the row its value in `column`. */
    const isGiven = (column: string): string => {
      const before = known?.columns.get(column);

      return `(t.${column} IS NOT NULL${before ? ` AND NOT (${wasThere(column)} AND ${sameValue(`w.${before}`, `t.${column}`)})` : ""})`;
    };

    const isSame = (column: string): string => `(${sameValue(`t.${column}`, `b.${column}`)} OR ${sameValue(`t.${column}`, `o.${column}`)})`;

    const isVaried = columns.map((column) => {
      const inGiven = `FILTER (WHERE ${isGiven(column)})`;
      const isNew = varies.get(column) ? `NOT bool_or(${wasThere(column)}) ${inGiven}` : "false";

      return `coalesce(NOT bool_or(${isSame(column)}) ${inGiven} AND (${isNew} OR count(*) ${inGiven} >= ${FEW_ROWS}), false)`;
    });

    const varied = await queryRows<{ columns: boolean[]; xmin: string }>(
      start,
      `SELECT t.xmin::text AS xmin, ARRAY[${isVaried.join(", ")}] AS columns FROM ${inAll} GROUP BY 1`
    );

    const values = columns.flatMap((column, i) => {
      const by = varied.filter((written) => written.columns[i]).map(({ xmin }) => xmin);

      return by.length === 0 ? [] : [{ by: `t.xmin::text = ANY ('{${by.join(",")}}') AND ${isGiven(column)}`, column }];
    });

    if (values.length > 0) {
      if ([...groups.values()].some((all) => all.length > ENOUGH)) {
        await start.query(`DROP TABLE ${IN_BASE}, ${IN_BRANCH}`);
        await load(table, [...keys, ...values.map(({ column }) => column)], "true");
      }

      const isChanged = (copy: string): string => `${copy}.${AGE} < max(${copy}.${AGE}) OVER (PARTITION BY t.xmin::text)`;

      const news = values.map(
        ({ by, column }) =>
          `CASE WHEN ${isSame(column)} OR NOT (${by}) THEN t.${column} WHEN ${isChanged("o")} AND NOT ${isChanged("b")} THEN b.${column} ELSE o.${column} END AS ${column}`
      );

      await start.query(
        `UPDATE ${from} t SET ${values.map(({ column }) => `${column} = n.${column}`).join(", ")}
          FROM (SELECT ${[columnList(keys, "t"), ...news].join(", ")} FROM ${inAll}) n WHERE ${sameKey("n", "t", key)}`
      );
    }

    await start.query(`DROP TABLE ${IN_BASE}, ${IN_BRANCH}`);
  };

  for (const table of catalog.tables.values()) {
    const { compared, counted, from, key, name } = table;
    const varies = varying.get(name) as Map<string, boolean>;
    const told = key.length === 0 && counted === null ? compared : keyColumns(table);
    const mine = ranges.filter(({ sequence }) => sequence === counted?.sequence);
    const isRandom = told.some((column) => varies.has(column) && column !== counted?.column);

    // The migration can have made up the ids too: a table of Prisma has no default for a uuid.
    if (isRandom || (key.length > 0 && mine.length === 0 && counted === null)) {
      // No row that was added here is in the others. One that isn't there may also have been deleted in both, which is as good as gone.
      if ((await queryRows(start, `SELECT FROM ${from} t WHERE ${isWritten} LIMIT 1`)).length > 0) {
        await load(table, told, "true");
        // One by one: Postgres goes through the whole copy for every row when it is NOT (… OR …).
        const isGone = [IN_BASE, IN_BRANCH].map((copy) => `NOT ${hasRow(copy, "t", table)}`);
        const pointing = new Set(catalog.foreignKeys.flatMap(({ child, childColumns }) => (child === name ? childColumns : [])));

        madeUp.add(name);
        await takeOut(table, [isWritten, ...isGone].join(" AND "), isRandom ? [] : told.filter((column) => !pointing.has(column)));
        await start.query(`DROP TABLE ${IN_BASE}, ${IN_BRANCH}`);
      }
    } else if (counted !== null && mine.length > 0) {
      await sortOutNumbers(table, counted, mine);
    }

    await evenOut(table);
  }

  for (const { child, childColumns, parent } of catalog.foreignKeys) {
    if (out.has(parent) && madeUp.has(child)) {
      // The row it points at has another key in the others.
      await start.query(`UPDATE ${S}.added_rows SET row = row - $2::text[] WHERE name = $1`, [child, childColumns.map(plain)]);
    }
  }

  // A row whose key has the number of one that is gone can't be told apart by that key.
  for (let more = true; more;) {
    more = false;

    for (const foreignKey of catalog.foreignKeys) {
      const [child, parent] = [foreignKey.child, foreignKey.parent].map((name) => catalog.tables.get(name) as Table);

      if (out.has(parent.name) && keyColumns(child).some((column) => foreignKey.childColumns.includes(column))) {
        const isSet = foreignKey.childColumns.map((column) => `t.${column} IS NOT NULL`).join(" AND ");
        // What pointed at nothing before the migrations is not theirs.
        const isLeft = `${isWritten} AND ${isSet} AND NOT EXISTS (SELECT FROM ${parent.from} p WHERE ${pointsAt("p", "t", foreignKey)})`;

        more = (await takeOut(child, isLeft)) || more;
      }
    }
  }

  await start.query(`TRUNCATE ${S}.numbers, ${S}.migrated`);
  await dropOldRows(start);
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
