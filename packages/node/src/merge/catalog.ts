/** What a merge has to know of a database's tables: how to tell their rows apart, and what must hold between them. */
import type { DrizzleLogs } from "@branchkit/core/adapters/drizzle";
import { type DataDiffTableRef, isBookkeepingTable, quoteIdent, USER_TABLE } from "@branchkit/core/data-diff";
import { RefusalError } from "@branchkit/core/errors";
import { dataDiffTableName } from "@branchkit/core/promote-presentation";
import type { Client } from "pg";

import { queryRows } from "./session";

/** Schemas in a starting copy that hold branchkit's own notes, see ./state and ./undo. */
export const STATE_SCHEMA = "branchkit_merge";
export const UNDO_SCHEMA = "branchkit_undo";

/** A column of a key, and the operator by which that key finds two values equal: citext's, for one, ignores case. */
export interface KeyColumn {
  equals: string;
  name: string;
  /** Two rows without a value have the same one. */
  nullsEqual: boolean;
}

/** A column that a sequence fills. */
export interface Counted {
  column: string;
  /** The sequence counts down. */
  down: boolean;
  sequence: string;
}

/** A CHECK of a table: `sql` is about its columns without an alias. The column names are plain. */
interface CheckRule {
  columns: string[];
  name: string;
  sql: string;
}

/** All names in here are quoted, except `label` and those of `checks`. */
export interface Table {
  checks: CheckRule[];
  /** Without generated columns: they can't be written. */
  columns: string[];
  /** The columns that tell whether a row changed: all of them, but for those with other values in every database (see ./start-schema). */
  compared: string[];
  /** The counted column that says which row this is. */
  counted: Counted | null;
  /** All columns that a sequence fills, also as a part of a text. */
  counters: Counted[];
  /** The name to read and delete from: without the tables that inherit from it, but with its partitions. */
  from: string;
  /** The columns that Postgres computes from the others. */
  generated: string[];
  /** Empty when there is none: a row is then its whole content. */
  key: KeyColumn[];
  /** As a person writes it. */
  label: string;
  /** With its schema. */
  name: string;
  /** Why its rows can't be written: something that a merge can neither keep quiet nor check. */
  obstacle: string | null;
  /** Its rows are in other tables. */
  partitioned: boolean;
  /** Date and time columns named like `updated_at`: a change on both sides is no conflict, the later one wins. */
  touched: string[];
  types: Map<string, string>;
  /** The other unique rules on its columns. */
  uniques: KeyColumn[][];
}

export interface ForeignKey {
  child: string;
  childColumns: string[];
  /** False for one that is NOT ENFORCED: its rows may point at nothing. */
  enforced: boolean;
  /** One operator per column, for `parent <equals> child`. */
  equals: string[];
  /** Either all of its columns are empty or none. */
  full: boolean;
  parent: string;
  parentColumns: string[];
  /** One per column, for `parent <parentEquals> parent`. */
  parentEquals: string[];
}

/** The migration tool's own tables are not in it: they are not merged. */
export interface Catalog {
  foreignKeys: ForeignKey[];
  tables: Map<string, Table>;
}

const TOUCHED = /^(updated|modified|last_?modified|changed)_?(at|on|date|time)?$/i;

const TABLES_SQL = `SELECT n.nspname AS schema, c.relname AS name, c.relkind = 'p' AS partitioned,
  CASE WHEN EXISTS (SELECT FROM pg_trigger t WHERE t.tgenabled IN ('A', 'R')
        AND (t.tgrelid = c.oid OR t.tgrelid IN (SELECT relid FROM pg_partition_tree(c.oid)))) THEN 'has a trigger that always fires'
    WHEN EXISTS (SELECT FROM pg_rewrite r WHERE r.ev_class = c.oid AND r.ev_enabled IN ('A', 'R')) THEN 'has a rule that always fires'
    WHEN EXISTS (SELECT FROM pg_constraint x WHERE x.conrelid = c.oid AND x.condeferrable
        AND (x.contype = 'x' OR (x.contype IN ('p', 'u') AND to_jsonb(x) ->> 'conperiod' = 'true')))
      THEN 'has an exclusion constraint that is deferrable'
    WHEN EXISTS (SELECT FROM pg_constraint x WHERE x.contype = 'f' AND c.oid IN (x.conrelid, x.confrelid) AND to_jsonb(x) ->> 'conperiod' = 'true')
      THEN 'has a foreign key over a period'
    WHEN EXISTS (SELECT FROM pg_constraint x WHERE x.contype = 'f' AND x.conparentid = 0
        AND EXISTS (SELECT FROM pg_class r WHERE r.oid IN (x.conrelid, x.confrelid) AND r.relispartition)
        AND c.oid IN (coalesce(pg_partition_root(x.conrelid), x.conrelid), coalesce(pg_partition_root(x.confrelid), x.confrelid)))
      THEN 'has a foreign key from or to a single partition' END AS obstacle
  FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
  WHERE ${USER_TABLE} AND n.nspname NOT IN ('${STATE_SCHEMA}', '${UNDO_SCHEMA}') ORDER BY c.oid`;

// A sequence is the column's through its default (serial, or written by hand), or as its identity.
const COLUMNS_SQL = `SELECT n.nspname AS schema, c.relname AS tbl, a.attname AS name, format_type(a.atttypid, a.atttypmod)
    || coalesce((SELECT ' (' || string_agg(e.enumlabel, ', ' ORDER BY e.enumlabel) || ')' FROM pg_enum e WHERE e.enumtypid IN (a.atttypid, y.typelem, y.typbasetype)), '') AS type,
  a.attgenerated <> '' AS generated, s.name AS sequence, coalesce(s.down, false) AS down,
  coalesce(nullif(y.typbasetype, 0), a.atttypid) IN ('int2'::regtype, 'int4'::regtype, 'int8'::regtype) AS whole
  FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid JOIN pg_namespace n ON n.oid = c.relnamespace JOIN pg_type y ON y.oid = a.atttypid
  LEFT JOIN pg_attrdef f ON f.adrelid = a.attrelid AND f.adnum = a.attnum
  LEFT JOIN LATERAL (
    SELECT format('%I.%I', sn.nspname, sc.relname) AS name, q.seqincrement < 0 AS down
    FROM pg_depend d
    JOIN pg_sequence q ON q.seqrelid = CASE WHEN d.classid = 'pg_attrdef'::regclass THEN d.refobjid ELSE d.objid END
    JOIN pg_class sc ON sc.oid = q.seqrelid JOIN pg_namespace sn ON sn.oid = sc.relnamespace
    WHERE (d.classid = 'pg_attrdef'::regclass AND d.objid = f.oid AND d.refclassid = 'pg_class'::regclass)
      OR (d.classid = 'pg_class'::regclass AND d.refclassid = 'pg_class'::regclass AND d.refobjid = a.attrelid AND d.refobjsubid = a.attnum AND d.deptype = 'i')
    LIMIT 1
  ) s ON true
  WHERE ${USER_TABLE} AND a.attnum > 0 AND NOT a.attisdropped ORDER BY c.oid, a.attnum`;

// The operator is the one of the index: strategy 3 of a btree is equality. A key WITHOUT OVERLAPS is not one of equal values.
// Looked up once for all indexes: Postgres is slow at finding it for each.
const UNIQUES_SQL = `WITH equalities AS MATERIALIZED (SELECT p.oid AS class, format('OPERATOR(%I.%s)', n.nspname, o.oprname) AS equals FROM pg_opclass p
    JOIN pg_amop m ON m.amopfamily = p.opcfamily AND m.amopstrategy = 3 AND m.amoplefttype = p.opcintype AND m.amoprighttype = p.opcintype
    JOIN pg_operator o ON o.oid = m.amopopr JOIN pg_namespace n ON n.oid = o.oprnamespace)
  SELECT n.nspname AS schema, c.relname AS tbl,
  json_agg(json_build_object('name', a.attname, 'equals', e.equals, 'notNull', a.attnotnull,
    'generated', a.attgenerated <> '', 'nullsEqual', coalesce(to_jsonb(i) ->> 'indnullsnotdistinct' = 'true', false)) ORDER BY k.position) AS columns
  FROM pg_index i JOIN pg_class c ON c.oid = i.indrelid JOIN pg_namespace n ON n.oid = c.relnamespace
  CROSS JOIN LATERAL unnest((i.indkey::int2[])[0:i.indnkeyatts - 1], (i.indclass::oid[])[0:i.indnkeyatts - 1])
    WITH ORDINALITY AS k(num, class, position)
  JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = k.num
  JOIN equalities e ON e.class = k.class
  WHERE ${USER_TABLE} AND i.indisunique AND NOT i.indisexclusion AND i.indisvalid AND i.indpred IS NULL AND i.indexprs IS NULL
  GROUP BY n.nspname, c.relname, c.oid, i.indexrelid, i.indisprimary
  ORDER BY c.oid, i.indisprimary DESC, count(*), string_agg(a.attname, ',' ORDER BY k.position)`;

const FOREIGN_KEYS_SQL = `SELECT f.confmatchtype = 'f' AS full, bool_and(to_jsonb(f) ->> 'conenforced' IS DISTINCT FROM 'false') AS enforced,
  cn.nspname AS child_schema, c.relname AS child, pn.nspname AS parent_schema, p.relname AS parent,
  json_agg(json_build_object('child', ca.attname, 'parent', pa.attname, 'equals', format('OPERATOR(%I.%s)', op.nspname, o.oprname),
    'parentEquals', format('OPERATOR(%I.%s)', sp.nspname, s.oprname)) ORDER BY k.position) AS columns
  FROM pg_constraint f
  JOIN pg_class c ON c.oid = f.conrelid JOIN pg_namespace cn ON cn.oid = c.relnamespace
  JOIN pg_class p ON p.oid = f.confrelid JOIN pg_namespace pn ON pn.oid = p.relnamespace
  CROSS JOIN LATERAL unnest(f.conkey, f.confkey, f.conpfeqop, f.conppeqop) WITH ORDINALITY AS k(child, parent, operator, same, position)
  JOIN pg_attribute ca ON ca.attrelid = f.conrelid AND ca.attnum = k.child
  JOIN pg_attribute pa ON pa.attrelid = f.confrelid AND pa.attnum = k.parent
  JOIN pg_operator o ON o.oid = k.operator JOIN pg_namespace op ON op.oid = o.oprnamespace
  JOIN pg_operator s ON s.oid = k.same JOIN pg_namespace sp ON sp.oid = s.oprnamespace
  WHERE f.contype = 'f' AND f.conparentid = 0
  GROUP BY f.oid, f.conname, f.confmatchtype, cn.nspname, c.relname, pn.nspname, p.relname ORDER BY cn.nspname, c.relname, f.conname`;

// Not one about the whole row (column 0), which can't be asked of another table.
const CHECKS_SQL = `SELECT n.nspname AS schema, c.relname AS tbl, x.conname AS name, pg_get_expr(x.conbin, x.conrelid) AS sql,
  ARRAY(SELECT a.attname::text FROM pg_attribute a WHERE a.attrelid = c.oid AND a.attnum = ANY (x.conkey) ORDER BY a.attnum) AS columns
  FROM pg_constraint x JOIN pg_class c ON c.oid = x.conrelid JOIN pg_namespace n ON n.oid = c.relnamespace
  WHERE ${USER_TABLE} AND x.contype = 'c' AND 0 <> ALL (coalesce(x.conkey, '{}')) AND to_jsonb(x) ->> 'conenforced' IS DISTINCT FROM 'false'
  ORDER BY c.oid, x.conname`;

interface ColumnRow {
  down: boolean;
  generated: boolean;
  name: string;
  schema: string;
  sequence: string | null;
  tbl: string;
  type: string;
  /** It holds whole numbers. */
  whole: boolean;
}

interface UniqueRow {
  columns: { equals: string; generated: boolean; name: string; notNull: boolean; nullsEqual: boolean }[];
  schema: string;
  tbl: string;
}

interface ForeignKeyRow {
  child: string;
  child_schema: string;
  columns: { child: string; equals: string; parent: string; parentEquals: string }[];
  enforced: boolean;
  full: boolean;
  parent: string;
  parent_schema: string;
}

export const qualified = (schema: string, name: string): string => `${quoteIdent(schema)}.${quoteIdent(name)}`;

/** A name as it is, for people: undoes {@link quoteIdent}. */
export const plain = (quoted: string): string => quoted.slice(1, -1).replaceAll('""', '"');

const group = <T extends { schema: string; tbl: string }>(rows: T[]): Map<string, T[]> => {
  const groups = new Map<string, T[]>();

  for (const row of rows) {
    const name = qualified(row.schema, row.tbl);

    groups.set(name, [...(groups.get(name) ?? []), row]);
  }

  return groups;
};

const countersOf = (columns: ColumnRow[]): Counted[] =>
  columns.flatMap(({ down, name, sequence }) => (sequence === null ? [] : [{ column: quoteIdent(name), down, sequence }]));

/**
 * The counted column that says which row this is: the one in the key, else one that is unique by
 * itself, like an order number next to a uuid. Any other counted column is a value like the rest, and
 * one that refers to another table (in `references`) holds the number of a row of that one.
 */
function countedColumn(columns: ColumnRow[], key: KeyColumn[], uniques: KeyColumn[][], references: Set<string>): Counted | null {
  const found = countersOf(columns.filter(({ name, whole }) => whole && !references.has(name)));

  return (
    found.find(({ column }) => key.some(({ name }) => name === column)) ??
    found.find(({ column }) => uniques.some((unique) => unique.length === 1 && unique[0].name === column)) ??
    null
  );
}

/** Why a table is not merged that nothing tells apart from Drizzle's. Merging that would tell Drizzle that a migration ran which did not. */
const UNSURE = "may be where Drizzle notes its migrations, and none of those in it are in your code";

export interface CatalogOptions {
  /** Where Drizzle notes its migrations, for a project that gave that table another name. */
  logs?: DrizzleLogs;
  /** Per table, the columns to leave out of `compared`. */
  own?: Map<string, string[]>;
}

export async function readCatalog(client: Client, { logs, own }: CatalogOptions = {}): Promise<Catalog> {
  const tableRows = await queryRows<{ name: string; obstacle: string | null; partitioned: boolean; schema: string }>(client, TABLES_SQL);
  const columns = group(await queryRows<ColumnRow>(client, COLUMNS_SQL));
  const uniqueRows = group(await queryRows<UniqueRow>(client, UNIQUES_SQL));
  const checks = group(await queryRows<CheckRule & { schema: string; tbl: string }>(client, CHECKS_SQL));
  const foreignKeyRows = await queryRows<ForeignKeyRow>(client, FOREIGN_KEYS_SQL);
  const tables = new Map<string, Table>();

  for (const { name: table, obstacle, partitioned, schema } of tableRows) {
    const name = qualified(schema, table);
    const all = columns.get(name);
    const isThis = (ref: DataDiffTableRef): boolean => ref.schema === schema && ref.table === table;

    // Without columns there is nothing in it to merge.
    if (all === undefined || isBookkeepingTable({ schema, table }) || logs?.logs.some(isThis)) {
      continue;
    }

    const writable = all.filter(({ generated }) => !generated);
    const rules = uniqueRows.get(name) ?? [];
    // Rows are told apart by a rule that always holds: a NULL is not unique, and a generated value can't be written.
    const keyRule = rules.find((rule) => rule.columns.every(({ generated, notNull }) => notNull && !generated));

    // Where nothing is empty that rule is about nothing, and Postgres can't join by it.
    const quoted = (rule: UniqueRow): KeyColumn[] =>
      rule.columns.map(({ equals, name: column, notNull, nullsEqual }) => ({
        equals,
        name: quoteIdent(column),
        nullsEqual: nullsEqual && !notNull,
      }));

    const key = keyRule ? quoted(keyRule) : [];
    const uniques = rules.filter((rule) => rule !== keyRule).map(quoted);
    const references = foreignKeyRows.filter((row) => qualified(row.child_schema, row.child) === name).flatMap((row) => row.columns);

    tables.set(name, {
      checks: (checks.get(name) ?? []).map(({ columns: about, name: rule, sql }) => ({ columns: about, name: rule, sql })),
      columns: writable.map((column) => quoteIdent(column.name)),
      compared: writable.map((column) => quoteIdent(column.name)).filter((column) => !own?.get(name)?.includes(column)),
      counted: countedColumn(all, key, uniques, new Set(references.map(({ child }) => child))),
      counters: countersOf(all),
      from: partitioned ? name : `ONLY ${name}`,
      generated: all.filter(({ generated }) => generated).map((column) => quoteIdent(column.name)),
      key,
      label: dataDiffTableName({ schema, table }),
      name,
      obstacle: logs?.unsure.some(isThis) ? UNSURE : obstacle,
      partitioned,
      touched: writable
        .filter(({ name: column, type }) => TOUCHED.test(column) && /^(timestamp|date)/.test(type))
        .map((column) => quoteIdent(column.name)),
      types: new Map(all.map((column) => [quoteIdent(column.name), `${column.type}${column.generated ? " (generated)" : ""}`])),
      uniques,
    });
  }

  const foreignKeys = foreignKeyRows
    .map((row) => ({
      child: qualified(row.child_schema, row.child),
      childColumns: row.columns.map(({ child }) => quoteIdent(child)),
      enforced: row.enforced,
      equals: row.columns.map(({ equals }) => equals),
      full: row.full,
      parent: qualified(row.parent_schema, row.parent),
      parentColumns: row.columns.map(({ parent }) => quoteIdent(parent)),
      parentEquals: row.columns.map(({ parentEquals }) => parentEquals),
    }))
    .filter(({ child, parent }) => tables.has(child) && tables.has(parent));

  return { foreignKeys, tables };
}

/** Whether nothing that a merge knows of the tables differs. */
export function isSameCatalog(one: Catalog, other: Catalog): boolean {
  const all = ({ foreignKeys, tables }: Catalog): string =>
    JSON.stringify([foreignKeys, [...tables.values()].map((table) => ({ ...table, types: [...table.types] }))]);

  return all(one) === all(other);
}

/** Where `one` and `other` differ in tables, in columns or in the keys of their tables, as sentences. Empty when a merge can match them. */
export function catalogDifferences(one: { catalog: Catalog; name: string }, other: { catalog: Catalog; name: string }): string[] {
  const differences: string[] = [];
  const onlyIn = (what: string, database: string): number => differences.push(`${what} is only in ${database}`);
  const keyOf = ({ key }: Table): string => key.map(({ name }) => plain(name)).join(", ");

  for (const [here, there] of [
    [one, other],
    [other, one],
  ]) {
    for (const [name, table] of here.catalog.tables) {
      const match = there.catalog.tables.get(name);

      if (match === undefined) {
        onlyIn(`table ${table.label}`, here.name);
        continue;
      }

      for (const [column, type] of table.types) {
        const typeThere = match.types.get(column);

        if (typeThere === undefined) {
          onlyIn(`${table.label}.${plain(column)}`, here.name);
        } else if (typeThere !== type && here === one) {
          differences.push(`${table.label}.${plain(column)} is ${type} in ${one.name}, and ${typeThere} in ${other.name}`);
        }
      }

      if (here === one && keyOf(table) !== keyOf(match)) {
        differences.push(`the key of ${table.label} is (${keyOf(table)}) in ${one.name}, and (${keyOf(match)}) in ${other.name}`);
      }
    }
  }

  return differences;
}

/** The table a user means by `typed`: with or without its schema. */
export function findTable({ tables }: Catalog, typed: string): Table {
  const named = (pick: (table: Table) => string): Table | undefined => [...tables.values()].find((table) => pick(table) === typed);

  const found =
    named(({ label }) => label) ??
    named(({ name }) =>
      name
        .split(/(?<=")\.(?=")/)
        .map(plain)
        .join(".")
    );

  if (found === undefined) {
    throw new RefusalError(`there is no table ${typed} to merge`, { code: "NOT_FOUND" });
  }

  return found;
}
