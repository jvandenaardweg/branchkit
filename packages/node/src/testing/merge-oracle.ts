/**
 * Test-only: the rules of a merge written a second time, in memory and without looking at the
 * first (../merge). Whole databases are maps of rows; every value is its text.
 */
import { quoteIdent } from "@branchkit/core/data-diff";
import type { Client } from "pg";

import type { Side } from "../merge/classify";

export interface OracleTable {
  /** What has to hold for every row. */
  checks?: ((values: Record<string, string | null>) => boolean)[];
  columns: string[];
  counted?: { column: string; down?: boolean; sequence: string };
  /** The sequences that fill its other columns. */
  counters?: { down?: boolean; sequence: string }[];
  /** Columns in which upper and lower case are the same (citext). */
  folded?: string[];
  key: string[];
  name: string;
  schema?: string;
  uniques?: string[][];
}

export interface OracleSchema {
  foreignKeys: { child: string; columns: string[]; parent: string; parentColumns: string[] }[];
  tables: OracleTable[];
}

type Values = Record<string, string | null>;
/** A row by its key. Without a key, a row by its content, and how many there are. */
export type Rows = Map<string, { count: number; values: Values }>;
export type State = Map<string, Rows>;

/** With its schema, as a merge reports it. */
export const nameOf = ({ name, schema }: OracleTable): string => (schema ? `${schema}.${name}` : name);

export async function readState(client: Client, { tables }: OracleSchema): Promise<State> {
  const state: State = new Map();
  for (const table of tables) {
    const { rows } = await client.query<Values>(
      `SELECT ${table.columns.map((column) => `${quoteIdent(column)}::text`).join(", ")} FROM ${quoteIdent(table.schema ?? "public")}.${quoteIdent(table.name)}`
    );
    const found: Rows = new Map();
    for (const values of rows) {
      const key = keyOf(table, values);
      found.set(key, { count: (found.get(key)?.count ?? 0) + 1, values });
    }
    state.set(nameOf(table), found);
  }
  return state;
}

const fold = ({ folded = [] }: OracleTable, column: string, value: string | null): string | null =>
  value !== null && folded.includes(column) ? value.toLowerCase() : value;

const keyOf = (table: OracleTable, values: Values): string =>
  JSON.stringify((table.key.length > 0 ? table.key : table.columns).map((column) => fold(table, column, values[column])));

/** The values of `columns` together; null when one of them is, as a NULL points at nothing and is not unique. */
const valueOf = (table: OracleTable, values: Values, columns: string[]): string | null =>
  columns.some((column) => values[column] === null) ? null : JSON.stringify(columns.map((column) => fold(table, column, values[column])));

const isSame = ({ columns }: OracleTable, one: Values, other: Values): boolean => columns.every((column) => one[column] === other[column]);

const rowsOf = (state: State, table: string): Rows => state.get(table) as Rows;
const tableOf = ({ tables }: OracleSchema, name: string): OracleTable => tables.find((table) => nameOf(table) === name) as OracleTable;

export interface States {
  source: State;
  start: State;
  target: State;
}

/**
 * What the target should be after the merge, and every conflict as `kind table key`. Without a side, the target's is used
 * where they clash. `replaced`: tables of which the source is not the database that the target was merged into, so that
 * what it changed or lacks is a conflict.
 */
export function mergeStates(
  schema: OracleSchema,
  { source, start, target }: States,
  side: Side | null,
  replaced: Set<string>
): { conflicts: string[]; result: State } {
  const result: State = new Map();
  const touched = new Map<string, Set<string>>();
  const conflicts = new Set<string>();
  for (const table of schema.tables) {
    const name = nameOf(table);
    const [before, after, there] = [start, source, target].map((state) => rowsOf(state, name));
    const rows: Rows = new Map(there);
    const written = new Set<string>();
    result.set(name, rows);
    touched.set(name, written);
    const conflict = (kind: string, key: string): void => {
      conflicts.add(`${kind} ${name} ${table.key.length > 0 ? key : ""}`);
    };
    const put = (key: string, values: Values, count = 1): void => {
      rows.set(key, { count, values });
      written.add(key);
    };
    const remove = (key: string): void => {
      rows.delete(key);
      written.add(key);
    };

    for (const key of new Set([...before.keys(), ...after.keys()])) {
      const [was, now, here] = [before.get(key), after.get(key), there.get(key)];
      if (table.key.length === 0) {
        const [old, wanted, have] = [was?.count ?? 0, now?.count ?? 0, here?.count ?? 0];
        const values = (now ?? was)?.values as Values;
        if (old === wanted || wanted === have) {
          continue;
        }
        if (replaced.has(name) && wanted < old) {
          conflict("replaced-deleted", key);
          continue;
        }
        if (have !== old && wanted > old !== have > old) {
          conflict("both-changed", key);
          continue;
        }
        const count = have === old ? wanted : wanted > old ? Math.max(wanted, have) : Math.min(wanted, have);
        if (count !== have) {
          remove(key);
          if (count > 0) {
            put(key, values, count);
          }
        }
        continue;
      }

      if (was && now && isSame(table, was.values, now.values)) {
        continue;
      }
      if (was === undefined) {
        if (now && here === undefined) {
          put(key, now.values);
        } else if (now && here && !isSame(table, now.values, here.values)) {
          conflict("both-added", key);
          if (side === "source") {
            put(key, now.values);
          }
        }
      } else if (now === undefined) {
        const isUntouched = here && isSame(table, was.values, here.values);
        const isAsked = !isUntouched || replaced.has(name);
        if (here && isAsked) {
          conflict(isUntouched ? "replaced-deleted" : "deleted-changed", key);
        }
        if (here && (!isAsked || side === "source")) {
          remove(key);
        }
      } else if (here === undefined) {
        conflict("changed-deleted", key);
        if (side === "source") {
          put(key, now.values);
        }
      } else {
        const merged: Values = {};
        let isClash = false;
        for (const column of table.columns) {
          const [old, theirs, ours] = [was.values[column], now.values[column], here.values[column]];
          if (theirs === old || theirs === ours) {
            merged[column] = ours;
          } else if (ours === old && !replaced.has(name)) {
            merged[column] = theirs;
          } else if (column === "updated_at") {
            merged[column] = String(theirs) > String(ours) ? theirs : ours;
          } else {
            isClash = true;
            merged[column] = side === "source" ? theirs : ours;
          }
        }
        if (isClash) {
          conflict(isSame(table, was.values, here.values) ? "replaced-changed" : "both-changed", key);
        }
        if (!isSame(table, merged, here.values)) {
          put(key, merged);
        }
      }
    }
  }

  for (;;) {
    const broken = brokenRules(schema, result, target, touched);
    for (const [kind, name, key] of broken) {
      conflicts.add(`${kind} ${name} ${tableOf(schema, name).key.length > 0 ? key : ""}`);
    }
    if (broken.length === 0 || side === null) {
      return { conflicts: [...conflicts].sort(), result };
    }
    for (const [, name, key] of broken) {
      const here = rowsOf(target, name).get(key);
      if (here) {
        rowsOf(result, name).set(key, here);
      } else {
        rowsOf(result, name).delete(key);
      }
      touched.get(name)?.delete(key);
    }
  }
}

/** The written rows that break a rule, as [kind, table, key]. */
function brokenRules(schema: OracleSchema, result: State, target: State, touched: Map<string, Set<string>>): [string, string, string][] {
  const broken: [string, string, string][] = [];
  for (const { child, columns, parent, parentColumns } of schema.foreignKeys) {
    const [childTable, parentTable] = [tableOf(schema, child), tableOf(schema, parent)];
    const parents = new Set([...rowsOf(result, parent).values()].map(({ values }) => valueOf(parentTable, values, parentColumns)));
    const lost = new Map(
      [...rowsOf(target, parent)]
        .filter(([key]) => touched.get(parent)?.has(key))
        .map(([key, { values }]) => [valueOf(parentTable, values, parentColumns), key])
    );
    for (const [key, { values }] of rowsOf(result, child)) {
      const reference = valueOf(childTable, values, columns);
      if (reference === null || parents.has(reference)) {
        continue;
      }
      broken.push(touched.get(child)?.has(key) ? ["missing-parent", child, key] : ["still-used", parent, String(lost.get(reference))]);
    }
  }
  for (const table of schema.tables) {
    const name = nameOf(table);
    for (const check of table.checks ?? []) {
      const wrong = [...rowsOf(result, name)].filter(([key, { values }]) => touched.get(name)?.has(key) && !check(values));
      broken.push(...wrong.map(([key]): [string, string, string] => ["broken-check", name, key]));
    }
    for (const unique of table.uniques ?? []) {
      const keys = new Map<string, string[]>();
      for (const [key, { values }] of rowsOf(result, name)) {
        const value = valueOf(table, values, unique);
        if (value !== null) {
          keys.set(value, [...(keys.get(value) ?? []), key]);
        }
      }
      for (const same of keys.values()) {
        broken.push(
          ...(same.length > 1 ? same : [])
            .filter((key) => touched.get(name)?.has(key))
            .map((key): [string, string, string] => ["duplicate", name, key])
        );
      }
    }
  }
  return broken;
}

/**
 * Which rows of the source stay behind. `own`: `table id` of the numbers that are the same row on both sides; `last`
 * and `given`: where the target's and the source's counters are, null before their first number; `skip`: tables that
 * are left alone. Returns the source as the merge should see it, and the numbers it keeps from the target's apps.
 */
export function keepBehind(
  schema: OracleSchema,
  { source, start, target }: States,
  own: Set<string>,
  last: Map<string, bigint | null>,
  given: Map<string, bigint | null>,
  skip: Set<string>
): { free: string[]; held: string[]; source: State; stayed: string[] } {
  const free: string[] = [];
  const isNew = new Map<string, Set<string>>();
  const stays = new Map<string, Set<string>>();
  for (const table of schema.tables) {
    const { counted } = table;
    const name = nameOf(table);
    const known = new Set(counted ? [...rowsOf(start, name).values()].map(({ values }) => values[counted.column]) : []);
    const added = [...rowsOf(source, name)].filter(
      ([key, { values }]) => !rowsOf(start, name).has(key) && !(counted && known.has(values[counted.column]))
    );
    isNew.set(name, new Set(added.map(([key]) => key)));
  }
  /** Whether something new points at the row, which the target does not have: then one that looks the same there is another one. */
  const hasMore = (table: OracleTable, row: Values): boolean =>
    schema.foreignKeys.some(
      ({ child, columns, parent, parentColumns }) =>
        parent === nameOf(table) &&
        !skip.has(child) &&
        [...(isNew.get(child) as Set<string>)].some((key) => {
          const reference = valueOf(tableOf(schema, child), rowsOf(source, child).get(key)?.values as Values, columns);
          return reference !== null && reference === valueOf(table, row, parentColumns) && !rowsOf(target, child).has(key);
        })
    );
  for (const table of schema.tables) {
    const { counted } = table;
    const name = nameOf(table);
    const used = new Set(counted ? [...rowsOf(target, name).values()].map(({ values }) => values[counted.column]) : []);
    const added = [...rowsOf(source, name)].filter(([key]) => isNew.get(name)?.has(key));
    stays.set(name, new Set());
    for (const [key, { values }] of counted ? added : []) {
      const id = String(values[(counted as NonNullable<typeof counted>).column]);
      const here = rowsOf(target, name).get(key);
      const counter = last.get(name) ?? null;
      const gave = (at: bigint | null | undefined): boolean => at != null && (counted?.down ? BigInt(id) >= at : BigInt(id) <= at);
      const isIdentical = here !== undefined && isSame(table, here.values, values) && !hasMore(table, values);
      if (own.has(`${name} ${id}`) || isIdentical || !(used.has(id) || gave(counter))) {
        if (!skip.has(name) && (isIdentical || gave(given.get(name)))) {
          free.push(`${name} ${id}`);
        }
      } else {
        stays.get(name)?.add(key);
      }
    }
    for (const [key] of skip.has(name) ? added : []) {
      if (!rowsOf(target, name).has(key)) {
        stays.get(name)?.add(key);
      }
    }
  }

  const values = (state: State, name: string, key: string): Values => rowsOf(state, name).get(key)?.values as Values;
  /** What the rows of `keys` can be pointed at by, or point at. */
  const valuesOf = (name: string, keys: Iterable<string>, columns: string[]): Set<string | null> =>
    new Set([...keys].map((key) => valueOf(tableOf(schema, name), values(source, name, key), columns)));
  const stayedOf = (name: string): Set<string> => stays.get(name) as Set<string>;
  for (let size = -1; size !== [...stays.values()].reduce((sum, keys) => sum + keys.size, 0);) {
    size = [...stays.values()].reduce((sum, keys) => sum + keys.size, 0);
    for (const { child, columns, parent, parentColumns } of schema.foreignKeys) {
      for (const [one, ones, other, others] of [
        [child, columns, parent, parentColumns],
        [parent, parentColumns, child, columns],
      ] as const) {
        if (skip.has(one) || (skip.has(other) && other !== parent)) {
          continue;
        }
        const linked = valuesOf(other, stayedOf(other), others);
        for (const key of isNew.get(one) ?? []) {
          const value = valueOf(tableOf(schema, one), values(source, one, key), ones);
          if (value !== null && linked.has(value)) {
            stayedOf(one).add(key);
          }
        }
      }
    }
  }

  const seen: State = new Map([...source].map(([name, rows]) => [name, new Map([...rows].filter(([key]) => !stayedOf(name).has(key)))]));
  const held = new Set<string>();
  for (const { child, columns, parent, parentColumns } of schema.foreignKeys) {
    if (skip.has(child)) {
      continue;
    }
    const table = tableOf(schema, child);
    const gone = valuesOf(parent, stayedOf(parent), parentColumns);
    for (const [key, row] of rowsOf(source, child)) {
      const value = valueOf(table, row.values, columns);
      if (isNew.get(child)?.has(key) || value === null || !gone.has(value)) {
        continue;
      }
      const old = values(start, child, key);
      if (valueOf(table, old, columns) === value) {
        continue; // It pointed there already: the row was deleted in one database, and kept in the other.
      }
      const now = values(seen, child, key);
      rowsOf(seen, child).set(key, { count: 1, values: { ...now, ...Object.fromEntries(columns.map((column) => [column, old[column]])) } });
      held.add(`${child} ${key}`);
    }
  }
  for (const name of skip) {
    seen.set(name, rowsOf(start, name));
    stays.delete(name);
  }
  const stayed = new Set(
    [...stays].flatMap(([name, keys]) => [...keys].map((key) => `${name} ${tableOf(schema, name).key.length > 0 ? key : ""}`))
  );
  return { free, held: [...held].sort(), source: seen, stayed: [...stayed].sort() };
}

/**
 * Where the target's other counters are after the merge, by sequence. `source`: without what stays behind; `last` and
 * `given`: where the target's and the source's are before it, null before their first number.
 */
export function countersAfter(
  { tables }: OracleSchema,
  { source, start }: Pick<States, "source" | "start">,
  last: Map<string, bigint | null>,
  given: Map<string, bigint | null>
): Map<string, bigint | null> {
  const after = new Map(last);
  for (const { counters = [], ...table } of tables) {
    const only = (state: State): State => new Map([[nameOf(table), rowsOf(state, nameOf(table))]]);
    for (const { down, sequence } of differences(only(source), only(start)).length > 0 ? counters : []) {
      const [ours, theirs] = [last.get(sequence) ?? null, given.get(sequence) ?? null];
      if (theirs !== null && (ours === null || (down ? theirs < ours : theirs > ours))) {
        after.set(sequence, theirs);
      }
    }
  }
  return after;
}

/** The rows that differ, for people to read. */
export function differences(one: State, other: State): string[] {
  const found: string[] = [];
  for (const [name, rows] of one) {
    const others = rowsOf(other, name);
    for (const key of new Set([...rows.keys(), ...others.keys()])) {
      const [a, b] = [rows, others].map((side) => JSON.stringify(side.get(key)));
      if (a !== b) {
        found.push(`${name} ${key}: ${a} | ${b}`);
      }
    }
  }
  return found;
}
