/**
 * Which of the source's changes stay behind. An id never changes, so a new row whose number the
 * target already gave out can't come over, and neither can what belongs to it: there, its
 * number is another row. In a row that both sides know, only the reference to such a row stays.
 *
 * It works on `after`, inside the merge's transaction: what stays is taken out of it.
 */
import type { DataDiffTableRef } from "@branchkit/core/data-diff";
import { RefusalError } from "@branchkit/core/errors";
import { dataDiffTableName } from "@branchkit/core/promote-presentation";
import type { Client } from "pg";

import { queryRow } from "../snapshot-sync";
import { type Catalog, type Counted, type ForeignKey, plain, type Table } from "./catalog";
import { type Change, dropUnchanged, type Loader } from "./changes";
import { hasRow, isOneOf, queryRows, rowKey, rowOrder, rowText, sameRow, sameValue } from "./session";
import type { RowId } from "./state";

/** Columns that `after` has besides the table's own. */
export const IS_NEW = "branchkit_new";
const WHY = "branchkit_why";

/** Why a row stays, when it is not for another one that does. */
export const TAKEN = "its number is taken";

/** A row of the source that does not come over. */
export interface StayedRow {
  /** Only the source has it. Else both do, and it is what the source changed in it that stays. */
  isNew: boolean;
  key: string[];
  reason: string;
  table: string;
}

/** A row that both sides know, in which a reference keeps its old value because what it points at stays behind. */
export interface HeldReference {
  columns: string[];
  key: string[];
  table: string;
}

/** Whether the row `parent` is the one that `child` points at. */
export const pointsAt = (parent: string, child: string, { childColumns, equals, parentColumns }: ForeignKey): string =>
  parentColumns.map((column, i) => `${parent}.${column} ${equals[i]} ${child}.${childColumns[i]}`).join(" AND ");

/** Marks the rows of `after` that the start did not have. Runs once, right after loading: the target has no part in it. */
export async function markNew({ start, target }: Omit<Loader, "source">, { after, before, table }: Change): Promise<void> {
  const { counted, key } = table;

  await target.query(`ALTER TABLE ${after} ADD COLUMN ${IS_NEW} boolean DEFAULT false, ADD COLUMN ${WHY} text`);
  let isNew = key.length === 0 ? "true" : `NOT ${hasRow(before, "a", table)}`;

  if (counted !== null && !(key.length === 1 && key[0].name === counted.column)) {
    // The start can have this number in a row with another key, which is then the same row.
    const { column } = counted;

    const ids = (
      await queryRows<{ id: string }>(target, `SELECT DISTINCT ${column}::text AS id FROM ${after} WHERE ${column} IS NOT NULL`)
    ).map(({ id }) => id);

    const known = await queryRows<{ id: string }>(
      start,
      `SELECT DISTINCT ${column}::text AS id FROM ${table.from} WHERE ${column} = ANY ($1::bigint[])`,
      [ids]
    );

    isNew += ` AND NOT coalesce(${isOneOf(`a.${column}`, `'{${known.map(({ id }) => id).join(",")}}'`)}, false)`;
  }

  await target.query(`UPDATE ${after} a SET ${IS_NEW} = true WHERE ${isNew}`);
}

/** The numbers in `pg_temp.own_ids` say the same row on both sides, although the target's counter is past them. */
export async function createOwnIds(target: Client, ids: RowId[]): Promise<void> {
  await target.query('CREATE TEMP TABLE own_ids ("table" text, id bigint, PRIMARY KEY ("table", id)) ON COMMIT DROP');
  await addOwnIds(target, ids);
}

async function addOwnIds(target: Client, ids: RowId[]): Promise<void> {
  await target.query("INSERT INTO pg_temp.own_ids SELECT * FROM unnest($1::text[], $2::bigint[]) ON CONFLICT DO NOTHING", [
    ids.map(({ table }) => table),
    ids.map(({ id }) => id),
  ]);
}

const isOwn = (table: Table, { column }: Counted, target: Client): string =>
  `EXISTS (SELECT FROM pg_temp.own_ids o WHERE o."table" = ${target.escapeLiteral(table.name)} AND o.id = a.${column})`;

/** SQL for whether the target has the row `a` too, exactly. */
const isThere = (table: Table): string =>
  `EXISTS (SELECT FROM ${table.from} t WHERE ${sameRow("t", "a", table)} AND ${rowText("t", table)} = ${rowText("a", table)})`;

/** Per `table.column` that takes its numbers from the base's counter, the last one from before the branch began: see ../shared-counters. */
type SharedFrom = Map<string, string>;

/**
 * Marks the new rows whose number is another row in the target. Past `sharedFrom` where its counter is says nothing: the number
 * was given to this row.
 */
async function markTaken(
  target: Client,
  { after, table }: Change,
  changes: Map<string, Change>,
  foreignKeys: ForeignKey[],
  sharedFrom: SharedFrom
): Promise<void> {
  const { counted } = table;

  if (counted === null) {
    return;
  }

  const { column, down, sequence } = counted;

  // Two chats can look the same. With a message in one that the other lacks, they are not.
  const more = foreignKeys.flatMap((link) => {
    const child = link.parent === table.name ? changes.get(link.child) : undefined;

    return child
      ? [
          `EXISTS (SELECT FROM ${child.after} c WHERE c.${IS_NEW} AND ${pointsAt("a", "c", link)}
            AND NOT ${hasRow(child.table.from, "c", child.table)})`,
        ]
      : [];
  });

  // One at a time, so that Postgres can match all rows at once.
  for (const isGiven of [
    `a.${column} ${down ? ">=" : "<="} ${sharedFrom.get(`${table.name}.${column}`) ?? `(SELECT last_value FROM ${sequence} WHERE is_called)`}`,
    `EXISTS (SELECT FROM ${table.from} t WHERE t.${column} = a.${column})`,
  ]) {
    for (const isOther of [`NOT ${isThere(table)}`, ...more]) {
      await target.query(
        `UPDATE ${after} a SET ${WHY} = '${TAKEN}' WHERE a.${IS_NEW} AND a.${WHY} IS NULL AND NOT ${isOwn(table, counted, target)} AND ${isGiven} AND ${isOther}`
      );
    }
  }
}

/** Whether a counter that is at `last` gave out the number `id`. It is null before its first number. */
const isGiven = (id: string, last: string | null, down: boolean): boolean =>
  last !== null && (down ? BigInt(id) >= BigInt(last) : BigInt(id) <= BigInt(last));

/** Where a sequence is: null before its first number. `oid` stays the same when it gets another name. */
export interface Counter {
  last: string | null;
  name: string;
  oid: string;
}

/** Not those of temporary tables, which only the session that made them can read. */
export const readCounters = (client: Client): Promise<Counter[]> =>
  queryRows(
    client,
    `SELECT c.oid::text AS oid, format('%I.%I', n.nspname, c.relname) AS name, pg_sequence_last_value(c.oid)::text AS last
      FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE c.relkind = 'S' AND n.nspname !~ '^pg_'`
  );

// The other way round of COLUMNS_SQL in ./catalog: no default takes its numbers, and it is no column's identity.
// Asked of pg_sequence: of a row of pg_class that is no sequence, pg_sequence_last_value fails.
const LOOSE_SQL = `SELECT format('%I.%I', n.nspname, c.relname) AS name, n.nspname AS schema, c.relname AS table,
    pg_sequence_last_value(q.seqrelid)::text AS last, q.seqincrement < 0 AS down
  FROM pg_sequence q JOIN pg_class c ON c.oid = q.seqrelid JOIN pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname !~ '^pg_' AND pg_sequence_last_value(q.seqrelid) IS NOT NULL
    AND NOT EXISTS (SELECT FROM pg_depend d WHERE d.refclassid = 'pg_class'::regclass
      AND ((d.classid = 'pg_attrdef'::regclass AND d.refobjid = c.oid) OR (d.classid = 'pg_class'::regclass AND d.objid = c.oid AND d.deptype = 'i')))
  ORDER BY 1`;

/**
 * The sequences that fill no column, in which the source gave out a number that the target did not. Nothing says
 * which values are theirs, so no merge moves them, and the target can give out such a number again.
 */
export async function findBehind(source: Client, target: Client): Promise<string[]> {
  const theirs = new Map((await readCounters(target)).map((counter) => [counter.name, counter]));
  const loose = await queryRows<DataDiffTableRef & { down: boolean; last: string; name: string }>(source, LOOSE_SQL);

  return loose
    .filter(({ down, last, name }) => {
      const there = theirs.get(name);

      return there !== undefined && !isGiven(last, there.last, down);
    })
    .map(dataDiffTableName);
}

/** Moves a counter of the target past `numbers`, unless it is further on already, and returns where it was. */
async function moveCounter(target: Client, { down, sequence }: Omit<Counted, "column">, numbers: string[]): Promise<string | null> {
  // One statement asks where the counter is and moves it: between two, an app could take a number unseen.
  const [{ last }] = await queryRows<{ last: string | null }>(
    target,
    `SELECT CASE WHEN s.is_called THEN s.last_value END::text AS last,
      CASE WHEN f.id ${down ? "<" : ">"} s.last_value OR (f.id = s.last_value AND NOT s.is_called)
        THEN setval(${target.escapeLiteral(sequence)}::regclass, f.id) END
      FROM ${sequence} s, (SELECT ${down ? "min" : "max"}(id) AS id FROM unnest($1::bigint[]) AS u(id)) f`,
    [numbers]
  );

  return last;
}

/**
 * Moves the target's counters past the numbers of the new rows that can come over, so that no app
 * gets one of them in the meantime, and returns those numbers. A counter does not go back when
 * a transaction is undone, so they have to be remembered whatever happens next.
 *
 * `given`: where the source's counter of a column is. A number past it was written by hand, and does not pull the target's along.
 * `note` gets the numbers right before the counters move: see `findReserved`.
 */
export async function reserveIds(
  target: Client,
  changes: Map<string, Change>,
  foreignKeys: ForeignKey[],
  sharedFrom: SharedFrom,
  given: (table: string, column: string) => string | null,
  note: (ids: RowId[]) => Promise<void>
): Promise<RowId[]> {
  // Everything that is free is found before a counter moves: two tables can have the same one.
  const found = new Map<string, { down: boolean; rows: (RowId & { byHand: boolean; identical: boolean; shared?: string })[] }>();

  for (const change of changes.values()) {
    const { after, table } = change;
    const { counted } = table;

    if (counted === null) {
      continue;
    }

    await markTaken(target, change, changes, foreignKeys, sharedFrom);
    const { column, down, sequence } = counted;

    const free = await queryRows<{ id: string; identical: boolean }>(
      target,
      `SELECT a.${column}::text AS id, bool_or(${isThere(table)}) AS identical FROM ${after} a
        WHERE a.${IS_NEW} AND a.${WHY} IS NULL AND a.${column} IS NOT NULL AND NOT ${isOwn(table, counted, target)} GROUP BY a.${column}`
    );

    const last = given(table.name, column);
    const shared = sharedFrom.get(`${table.name}.${column}`);
    const rows = free.map((row) => ({ ...row, byHand: !isGiven(row.id, last, down), shared, table: table.name }));

    found.set(sequence, { down, rows: [...(found.get(sequence)?.rows ?? []), ...rows] });
  }

  await note(
    [...found.values()].flatMap(({ rows }) =>
      rows.filter(({ byHand, identical }) => !(byHand || identical)).map(({ id, table }) => ({ id, table }))
    )
  );

  const reserved: RowId[][] = [];

  for (const [sequence, { down, rows }] of found) {
    const numbers = rows.filter(({ byHand }) => !byHand).map(({ id }) => id);
    const last = await moveCounter(target, { down, sequence }, numbers);

    reserved.push(
      rows
        .filter(({ byHand, id, identical, shared }) => identical || !(byHand || isGiven(id, shared ?? last, down)))
        .map(({ id, table }) => ({ id, table }))
    );
  }

  await addOwnIds(target, reserved.flat());

  return reserved.flat();
}

/**
 * Those of `ids` that no other row got, although the target's counter is past them. A merge noted them when it was about to move
 * that, and was stopped before it noted that it had. It had, unless an app moved it there: then rows of the target have the numbers.
 * Not when the app drew them for nothing, but then they are free as well.
 */
export async function findReserved(target: Client, { tables }: Catalog, ids: RowId[]): Promise<RowId[]> {
  const reserved: RowId[][] = [];

  for (const sequence of new Set(ids.map(({ table }) => tables.get(table)?.counted?.sequence))) {
    const counting = [...tables.values()].flatMap(({ counted, from, name }) =>
      counted !== null && counted.sequence === sequence ? [{ ...counted, from, name }] : []
    );

    const rows = ids.filter(({ table }) => counting.some(({ name }) => name === table));
    const isUsed = counting.map(({ column, from }) => `EXISTS (SELECT FROM ${from} t WHERE t.${column} = ANY ($1::bigint[]))`);

    if (rows.length > 0) {
      const [{ isReserved }] = await queryRows<{ isReserved: boolean }>(
        target,
        `SELECT is_called AND last_value ${counting[0].down ? "<=" : ">="} ALL ($1::bigint[]) AND NOT (${isUsed.join(" OR ")}) AS "isReserved"
          FROM ${sequence}`,
        [rows.map(({ id }) => id)]
      );

      reserved.push(isReserved ? rows : []);
    }
  }

  return reserved.flat();
}

/**
 * Moves the target's other counters to where the source's are, for the values that come over in columns that say nothing
 * about which row it is. Not one that numbers the rows of a table too: past them, those could not come over any more.
 */
export async function followCounters(
  target: Client,
  { tables }: Catalog,
  changes: Iterable<Change>,
  given: (table: string, column: string) => string | null
): Promise<void> {
  const numbering = new Set([...tables.values()].map(({ counted }) => counted?.sequence));

  for (const { table } of changes) {
    for (const counter of table.counters.filter(({ sequence }) => !numbering.has(sequence))) {
      const last = given(table.name, counter.column);

      await moveCounter(target, counter, last === null ? [] : [last]);
    }
  }
}

/**
 * Takes the rows that stay behind out of `after`, and the changes that this leaves nothing of out of `changes`.
 * `skipped`: what the source changed in tables that are left alone. Its new rows stay behind as well, for what
 * points at them, but they are not in `stayed`. `numbers`: those of the rows that stay.
 */
export async function leaveBehind(
  target: Client,
  changes: Map<string, Change>,
  skipped: Map<string, Change>,
  foreignKeys: ForeignKey[],
  sharedFrom: SharedFrom
): Promise<{ held: HeldReference[]; numbers: RowId[]; stayed: StayedRow[] }> {
  let some = false;

  for (const change of [...changes.values(), ...skipped.values()]) {
    const { after, table } = change;

    await markTaken(target, change, changes, foreignKeys, sharedFrom);

    if (skipped.has(table.name)) {
      await target.query(`UPDATE ${after} a SET ${WHY} = '${TAKEN}' WHERE a.${IS_NEW} AND NOT ${hasRow(table.from, "a", table)}`);
    }

    some ||= (await queryRow<{ some: boolean }>(target, `SELECT EXISTS (SELECT FROM ${after} WHERE ${WHY} IS NOT NULL) AS some`)).some;
  }

  if (!some) {
    return { held: [], numbers: [], stayed: [] };
  }

  const near = foreignKeys.flatMap((link) => {
    const [child, parent] = [changes.get(link.child), changes.get(link.parent) ?? skipped.get(link.parent)];

    return child && parent ? [{ child, link, parent }] : [];
  });

  /** Whether the row `child` of the source points at a row that stays. */
  const isStranded = ({ link, parent }: (typeof near)[number], child: string): string =>
    `EXISTS (SELECT FROM ${parent.after} p WHERE p.${WHY} IS NOT NULL AND ${pointsAt("p", child, link)})`;

  // New rows that belong together come over together or not at all: an order without one of its lines would be wrong as well.
  for (let more = true; more;) {
    more = false;

    for (const pair of near) {
      const { child, link, parent } = pair;

      const down = await target.query(
        `UPDATE ${child.after} a SET ${WHY} = ${target.escapeLiteral(`it points at ${parent.table.label}`)}
          WHERE a.${IS_NEW} AND a.${WHY} IS NULL AND ${isStranded(pair, "a")}`
      );

      const up = skipped.has(parent.table.name)
        ? { rowCount: 0 }
        : await target.query(
            `UPDATE ${parent.after} a SET ${WHY} = ${target.escapeLiteral(`it belongs to ${child.table.label}`)}
              WHERE a.${IS_NEW} AND a.${WHY} IS NULL
                AND EXISTS (SELECT FROM ${child.after} c WHERE c.${IS_NEW} AND c.${WHY} IS NOT NULL AND ${pointsAt("a", "c", link)})`
          );

      more ||= Number(down.rowCount) + Number(up.rowCount) > 0;
    }
  }

  const held = new Map<string, HeldReference>();

  for (const pair of near) {
    const { child, link } = pair;
    const { after, before, table } = child;

    const lost = await queryRows<{ key: string[] }>(
      target,
      `SELECT ${rowKey("a", table)} AS key FROM ${after} a WHERE NOT a.${IS_NEW} AND ${isStranded(pair, "a")}
        AND NOT ${hasRow(before, "a", table)}`
    );

    if (lost.length > 0) {
      throw new RefusalError(
        `${table.label} ${lost[0].key.join("/")} got another key, and points at a row of ${pair.parent.table.label} that can't come over. Undo one of the two first`,
        { code: "BREAKS_RULE" }
      );
    }

    // Not a row that pointed there already: it was deleted in one database, and kept in the other.
    const isMoved = `NOT a.${IS_NEW} AND ${sameRow("b", "a", table)} AND ${isStranded(pair, "a")}
      AND NOT (${link.childColumns.map((column) => sameValue(`a.${column}`, `b.${column}`)).join(" AND ")})`;

    const writable = link.childColumns.filter((column) => !table.generated.includes(column));

    const rows =
      writable.length === 0
        ? []
        : await queryRows<{ key: string[] }>(
            target,
            `UPDATE ${after} a SET ${writable.map((column) => `${column} = b.${column}`).join(", ")} FROM ${before} b
              WHERE ${isMoved} RETURNING ${rowKey("a", table)} AS key`
          );

    if (writable.length < link.childColumns.length) {
      const [stuck] = await queryRows<{ key: string[] }>(
        target,
        `SELECT ${rowKey("a", table)} AS key FROM ${after} a, ${before} b WHERE ${isMoved}`
      );

      if (stuck) {
        throw new RefusalError(
          `${table.label} ${stuck.key.join("/")} points at a row of ${pair.parent.table.label} that can't come over, by a column that Postgres computes. Undo that change first`,
          { code: "BREAKS_RULE" }
        );
      }
    }

    for (const { key } of rows) {
      const id = JSON.stringify([table.name, key]);
      const known = held.get(id)?.columns ?? [];

      held.set(id, { columns: [...new Set([...known, ...writable.map(plain)])], key, table: table.label });
    }
  }

  const numbers: RowId[][] = [];
  const stayed: StayedRow[][] = [];

  for (const [name, change] of [...changes, ...skipped]) {
    const { after, table } = change;

    const rows = await queryRows<{ id: string | null; key: string[]; reason: string }>(
      target,
      `SELECT ${rowKey("a", table)} AS key, ${WHY} AS reason, ${table.counted ? `a.${table.counted.column}::text` : "NULL"} AS id
        FROM ${after} a WHERE ${WHY} IS NOT NULL ORDER BY ${rowOrder("a", table)}`
    );

    numbers.push(rows.flatMap(({ id }) => (id === null ? [] : [{ id, table: name }])));

    if (skipped.has(name)) {
      continue;
    }

    stayed.push(rows.map(({ key, reason }) => ({ isNew: true, key, reason, table: table.label })));
    await target.query(`DELETE FROM ${after} WHERE ${WHY} IS NOT NULL`);

    if (!(await dropUnchanged(target, change))) {
      changes.delete(name);
    }
  }

  return { held: [...held.values()], numbers: numbers.flat(), stayed: stayed.flat() };
}
