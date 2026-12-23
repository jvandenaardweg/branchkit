/**
 * Which of the source's changes stay behind. An id never changes, so a new row whose number the
 * target already gave out can't come over, and neither can what belongs to it: there, its
 * number is another row. In a row that both sides know, only the reference to such a row stays.
 *
 * It works on `after`, inside the merge's transaction: what stays is taken out of it.
 */
import { RefusalError } from "@branchkit/core/errors";
import type { Client } from "pg";

import { type Counted, plain, type Table } from "./catalog";
import { type Change, dropUnchanged, type Loader } from "./changes";
import { queryRows, rowKey, rowOrder, rowText, sameKey, sameRow, sameValue } from "./session";
import type { RowId } from "./state";

/** Columns that `after` has besides the table's own. */
const IS_NEW = "branchkit_new";
const WHY = "branchkit_why";

/** A new row of the source that does not come over. */
export interface StayedRow {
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

/** Columns that point at another table: a foreign key, or what the user says is one. */
export interface Link {
  child: string;
  childColumns: string[];
  equals: string[];
  parent: string;
  parentColumns: string[];
}

/** Whether the row `parent` is the one that `child` points at. */
export const pointsAt = (parent: string, child: string, { childColumns, equals, parentColumns }: Link): string =>
  parentColumns.map((column, i) => `${parent}.${column} ${equals[i]} ${child}.${childColumns[i]}`).join(" AND ");

/** Marks the rows of `after` that the start did not have. Runs once, right after loading: the target has no part in it. */
export async function markNew({ start, target }: Omit<Loader, "source">, { after, before, table }: Change): Promise<void> {
  const { counted, key } = table;
  await target.query(`ALTER TABLE ${after} ADD COLUMN ${IS_NEW} boolean, ADD COLUMN ${WHY} text`);
  let isNew = key.length === 0 ? "true" : `NOT EXISTS (SELECT FROM ${before} b WHERE ${sameKey("b", "a", key)})`;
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
    isNew += ` AND NOT coalesce(a.${column} = ANY ('{${known.map(({ id }) => id).join(",")}}'::bigint[]), false)`;
  }
  await target.query(`UPDATE ${after} a SET ${IS_NEW} = ${isNew}`);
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
const isIdentical = (table: Table): string =>
  `EXISTS (SELECT FROM ${table.from} t WHERE ${sameRow("t", "a", table)} AND ${rowText("t", table)} = ${rowText("a", table)})`;

/** SQL for whether the number of the new row `a` is another row in the target. */
function isTaken(table: Table, counted: Counted, target: Client): string {
  const { column, down, sequence } = counted;
  return `(NOT ${isOwn(table, counted, target)} AND NOT ${isIdentical(table)}
    AND (coalesce(a.${column} ${down ? ">=" : "<="} (SELECT last_value FROM ${sequence} WHERE is_called), false)
      OR EXISTS (SELECT FROM ${table.from} t WHERE t.${column} = a.${column})))`;
}

/**
 * Moves the target's counters past the numbers of the new rows that can come over, so that no app
 * gets one of them in the meantime, and returns those numbers. A counter does not go back when
 * a transaction is undone, so they have to be remembered whatever happens next.
 */
export async function reserveIds(target: Client, changes: Iterable<Change>): Promise<RowId[]> {
  const reserved: RowId[] = [];
  for (const { after, table } of changes) {
    const { counted } = table;
    if (counted === null) {
      continue;
    }
    const { column, down, sequence } = counted;
    const free = await queryRows<{ id: string; identical: boolean }>(
      target,
      `SELECT a.${column}::text AS id, bool_or(${isIdentical(table)}) AS identical FROM ${after} a
        WHERE a.${IS_NEW} AND a.${column} IS NOT NULL AND NOT ${isOwn(table, counted, target)} AND NOT ${isTaken(table, counted, target)}
        GROUP BY a.${column}`
    );
    if (free.length === 0) {
      continue;
    }
    // One statement asks where the counter is and moves it: between two, an app could take a number unseen.
    const [counter] = await queryRows<{ last: string | null }>(
      target,
      `SELECT CASE WHEN s.is_called THEN s.last_value END::text AS last,
        CASE WHEN f.id ${down ? "<" : ">"} s.last_value OR (f.id = s.last_value AND NOT s.is_called)
          THEN setval(${target.escapeLiteral(sequence)}::regclass, f.id) END
        FROM ${sequence} s, (SELECT ${down ? "min" : "max"}(id) AS id FROM unnest($1::bigint[]) AS u(id)) f`,
      [free.map(({ id }) => id)]
    );
    const last = counter.last === null ? null : BigInt(counter.last);
    const isFree = (id: string): boolean => last === null || (down ? BigInt(id) < last : BigInt(id) > last);
    reserved.push(...free.filter(({ id, identical }) => identical || isFree(id)).map(({ id }) => ({ id, table: table.name })));
  }
  await addOwnIds(target, reserved);
  return reserved;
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
  links: Link[]
): Promise<{ held: HeldReference[]; numbers: RowId[]; stayed: StayedRow[] }> {
  let some = false;
  for (const { after, table } of [...changes.values(), ...skipped.values()]) {
    const reasons = [
      ...(table.counted ? [`a.${table.counted.column} IS NOT NULL AND ${isTaken(table, table.counted, target)}`] : []),
      ...(skipped.has(table.name) ? [`NOT EXISTS (SELECT FROM ${table.from} t WHERE ${sameRow("t", "a", table)})`] : []),
    ];
    if (reasons.length > 0) {
      const { rowCount } = await target.query(
        `UPDATE ${after} a SET ${WHY} = 'its number is taken' WHERE a.${IS_NEW} AND (${reasons.map((reason) => `(${reason})`).join(" OR ")})`
      );
      some ||= Number(rowCount) > 0;
    }
  }
  if (!some) {
    return { held: [], numbers: [], stayed: [] };
  }

  const near = links.flatMap((link) => {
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
        AND NOT EXISTS (SELECT FROM ${before} b WHERE ${sameRow("b", "a", table)})`
    );
    if (lost.length > 0) {
      throw new RefusalError(
        `${table.label} ${lost[0].key.join("/")} got another key, and points at a row of ${pair.parent.table.label} that can't come over. Undo one of the two first`
      );
    }
    const { rows } = await target.query<{ key: string[] }>(
      `UPDATE ${after} a SET ${link.childColumns.map((column) => `${column} = b.${column}`).join(", ")} FROM ${before} b
        WHERE NOT a.${IS_NEW} AND ${sameRow("b", "a", table)} AND ${isStranded(pair, "a")}
          AND NOT (${link.childColumns.map((column) => sameValue(`a.${column}`, `b.${column}`)).join(" AND ")})
        RETURNING ${rowKey("a", table)} AS key`
    );
    for (const { key } of rows) {
      const id = JSON.stringify([table.name, key]);
      const known = held.get(id)?.columns ?? [];
      held.set(id, { columns: [...new Set([...known, ...link.childColumns.map(plain)])], key, table: table.label });
    }
  }

  const numbers: RowId[] = [];
  const stayed: StayedRow[] = [];
  for (const [name, change] of [...changes, ...skipped]) {
    const { after, table } = change;
    const rows = await queryRows<{ id: string | null; key: string[]; reason: string }>(
      target,
      `SELECT ${rowKey("a", table)} AS key, ${WHY} AS reason, ${table.counted ? `a.${table.counted.column}::text` : "NULL"} AS id
        FROM ${after} a WHERE ${WHY} IS NOT NULL ORDER BY ${rowOrder("a", table)}`
    );
    numbers.push(...rows.flatMap(({ id }) => (id === null ? [] : [{ id, table: name }])));
    if (skipped.has(name)) {
      continue;
    }
    stayed.push(...rows.map(({ key, reason }) => ({ key, reason, table: table.label })));
    await target.query(`DELETE FROM ${after} WHERE ${WHY} IS NOT NULL`);
    if (!(await dropUnchanged(target, change))) {
      changes.delete(name);
    }
  }
  return { held: [...held.values()], numbers, stayed };
}
