/**
 * Compares the three versions of every row that the source changed, and works out what the target gets.
 * Per column: changed on one side, that side wins; changed on both to different values, a conflict.
 */
import { quoteLiteral } from "@branchkit/core/db-meta";
import type { Client } from "pg";

import { queryRow } from "../snapshot-sync";
import { plain } from "./catalog";
import { type Change, createRows, indexRows, keyColumns } from "./changes";
import { columnList, contentCounts, hashOf, isOneOf, queryRows, rowHash, rowKey, rowOrder, rowText, sameKey, sameValue } from "./session";
import { IS_NEW } from "./stays";

/** Whose version to use: the one of the database the changes come from, or go to. */
export type Side = "source" | "target";

export type ConflictKind =
  /** The merged row breaks a CHECK. */
  | "broken-check"
  /** Both added the row, with different values. */
  | "both-added"
  /** Both changed a column to different values. Without a key: one added, the other removed the same row. */
  | "both-changed"
  /** The source changed the row, the target deleted it. */
  | "changed-deleted"
  /** The source deleted the row, the target changed it. */
  | "deleted-changed"
  /** Another row has the same value where only one may. */
  | "duplicate"
  /** The row points at one that the target does not have. */
  | "missing-parent"
  /** The target deleted the row and brought that to the source, which is another database since, and has it. */
  | "replaced-added"
  /** Only the source changed the row, but it is another database than the one that the target was merged into. */
  | "replaced-changed"
  /** The same, and the source does not have the row. */
  | "replaced-deleted"
  /** The source deleted the row, or changed its key, and a row of the target points at it. */
  | "still-used";

/** The three versions of a value, as text. Null for a NULL, and for a version without the row. */
interface ConflictingValue {
  column: string;
  source: string | null;
  start: string | null;
  target: string | null;
}

export interface Conflict {
  /** For a broken rule: the columns that it is about, their table, and the name of a CHECK. */
  because?: { columns: string[]; rule?: string; table: string };
  key: string[];
  kind: ConflictKind;
  /** Only the target's version can be used: the other one would break a rule, or can't be told apart. */
  oneSided: boolean;
  table: string;
  /** Whose version was used; null while nobody chose. */
  taken: Side | null;
  values: ConflictingValue[];
}

/** Whose version to use in a conflict; null leaves it open, and then nothing is merged. */
export type Take = (conflict: Pick<Conflict, "key" | "kind" | "table">) => Side | null;

export interface RowCounts {
  deleted: number;
  inserted: number;
  updated: number;
}

/** A conflict, and the row of `merged` that it is in. */
export interface Found {
  change: Change;
  conflict: Conflict;
  number: number;
}

/** Columns next to the table's own: in `merged`, and the number also in `gone` and `added`. */
export const NUMBER = "branchkit_number";
const ACTION = "branchkit_action";
const CLASHES = "branchkit_clashes";
/** In `merged`: a hash of what the source changed in the row, of what the target has of that already, and of the rest that it gets. */
const HASH = "branchkit_hash";
const KIND = "branchkit_kind";
/** In `merged` of a table without a key: a content, whether the source got more rows of it, how many the target has, and how many it should have. */
const CONTENT = "branchkit_content";
const MORE = "branchkit_more";
const THERE = "branchkit_there";
const WANTED = "branchkit_wanted";

const DELETES = "('deleted-changed', 'replaced-deleted')";
const CHANGES = "('both-changed', 'replaced-changed')";

const DATA_CONFLICTS =
  "('both-added', 'both-changed', 'changed-deleted', 'deleted-changed', 'replaced-added', 'replaced-changed', 'replaced-deleted')";

/** Without a key a row is its content, and what changed is how many there are of it. */
function countContents(target: Client, { after, before, merged, table }: Change, isReplaced: boolean): Promise<unknown> {
  const own = table.columns.filter((column) => !table.compared.includes(column));

  return target.query(`CREATE TEMP TABLE ${merged} AS SELECT row_number() OVER () AS ${NUMBER}, content AS ${CONTENT}, source > start AS ${MORE}, target AS ${THERE}, '{}'::text[] AS ${CLASHES},
      ${hashOf("ROW(content, start, source, target, own)")} AS ${HASH},
      CASE WHEN source = target THEN 'same' WHEN ${isReplaced} AND source < start THEN 'replaced-deleted' WHEN target <> start AND (source > start) <> (target > start) THEN 'both-changed' ELSE 'count' END AS ${KIND},
      CASE WHEN ${isReplaced} AND source < start THEN target WHEN target = start THEN source WHEN (source > start) <> (target > start) THEN target
        WHEN source > start THEN greatest(source, target) ELSE least(source, target) END AS ${WANTED}
    FROM (SELECT content, coalesce(b.rows, 0) AS start, coalesce(a.rows, 0) AS source, coalesce(t.rows, 0) AS target, a.own
      FROM ${contentCounts(before, table)} b FULL JOIN (SELECT ${rowText("t", table)} AS content, count(*) AS rows,
        sum(${hashOf(`ROW(${columnList(own, "t")})`)}::numeric) AS own FROM ${after} t GROUP BY 1) a USING (content)
      LEFT JOIN ${contentCounts(table.from, table)} t USING (content)) counts`);
}

/**
 * Fills `merged`: one row for every row that the source changed, with the merged values. `isReplaced`: the source is another
 * database than the one that the target was merged into. What it changed can be older then, and is not taken over just like that.
 */
export async function compareVersions(target: Client, change: Change, isReplaced: boolean): Promise<void> {
  const { after, before, merged, table } = change;
  const { columns, compared, from, key, touched } = table;

  if (key.length === 0) {
    await countContents(target, change, isReplaced);

    return;
  }

  const [inStart, inSource, inTarget] = ["b", "a", "t"].map((alias) => `${alias}.${key[0].name} IS NOT NULL`);
  const sameRows = (one: string, other: string): string => `${rowText(one, table)} = ${rowText(other, table)}`;

  const mergedValue = (column: string): string => {
    const [a, b, t] = [`a.${column}`, `b.${column}`, `t.${column}`];

    if (!compared.includes(column)) {
      return `CASE WHEN ${inTarget} THEN ${t} WHEN ${inSource} THEN ${a} ELSE ${b} END`;
    }

    return `CASE WHEN NOT ${inSource} THEN CASE WHEN ${inTarget} THEN ${t} ELSE ${b} END WHEN NOT ${inTarget} THEN ${a} WHEN NOT ${inStart} THEN ${t}
      WHEN ${sameValue(a, b)} THEN ${t} WHEN ${!isReplaced} AND ${sameValue(t, b)} THEN ${a} ELSE ${touched.includes(column) ? `greatest(${t}, ${a})` : t} END`;
  };

  const clashes = compared
    .filter((column) => !touched.includes(column))
    .map((column) => {
      const differ = [["a", "b"], ["a", "t"], ...(isReplaced ? [] : [["t", "b"]])].map(
        ([one, other]) => `NOT (${sameValue(`${one}.${column}`, `${other}.${column}`)})`
      );

      return `CASE WHEN ${differ.join(" AND ")} THEN ${target.escapeLiteral(column)} END`;
    });

  const changed = columns.map((column) => {
    const [a, b, t] = [`a.${column}`, `b.${column}`, `t.${column}`];

    if (!compared.includes(column)) {
      // The target keeps its own value in a row that it has.
      return `CASE WHEN NOT ${inTarget} THEN ${a}::text END`;
    }

    // Not whether the target has a later time: it gets one with every change, also in a column that has no part in this.
    return `CASE WHEN NOT (${sameValue(a, b)}) THEN ROW(${touched.includes(column) ? a : `${a}, ${sameValue(t, a)}`})::text END`;
  });

  const names = key.map(({ name }) => `coalesce(b.${name}, a.${name})`);

  await target.query(`CREATE TEMP TABLE ${merged} AS SELECT row_number() OVER () AS ${NUMBER}, *,
      CASE WHEN ${KIND} IN ('insert', 'update', 'delete') THEN ${KIND} END AS ${ACTION}
    FROM (SELECT ${columns.map((column) => `${mergedValue(column)} AS ${column}`).join(", ")}, c.${CLASHES},
      ${hashOf(`ROW(${[...names, ...changed].join(", ")})`)} AS ${HASH},
      CASE WHEN NOT ${inStart} THEN CASE WHEN NOT ${inTarget} THEN 'insert' WHEN ${sameRows("a", "t")} THEN 'same' ELSE 'both-added' END
        WHEN NOT ${inSource} THEN CASE WHEN NOT ${inTarget} THEN 'same' WHEN ${sameRows("b", "t")} THEN '${isReplaced ? "replaced-deleted" : "delete"}' ELSE 'deleted-changed' END
        WHEN ${sameRows("a", "b")} THEN 'same' WHEN NOT ${inTarget} THEN 'changed-deleted' WHEN c.${CLASHES} <> '{}' THEN CASE WHEN ${sameRows("b", "t")} THEN 'replaced-changed' ELSE 'both-changed' END
        WHEN ${columns.map((column) => sameValue(`t.${column}`, mergedValue(column))).join(" AND ")} THEN 'same' ELSE 'update' END AS ${KIND}
      FROM ${before} b FULL JOIN ${after} a ON ${sameKey("b", "a", key)}
      LEFT JOIN ${from} t ON ${key.map(({ equals, name }) => `t.${name} ${equals} coalesce(b.${name}, a.${name})`).join(" AND ")}
      CROSS JOIN LATERAL (SELECT array_remove(ARRAY[${[...clashes, "NULL"].join(", ")}]::text[], NULL) AS ${CLASHES}) c) compared`);

  await target.query(`CREATE INDEX ON ${merged} (${columnList(keyColumns(table))})`);
  await target.query(`ANALYZE ${merged}`);
}

/** Makes a conflict of the rows that the target would get back, when it deleted them itself: `ids` are the hashes of their keys. */
export async function askForDeleted(target: Client, { merged, table }: Change, ids: string[]): Promise<void> {
  const isKeyed = table.key.length > 0;
  const isDeleted = isOneOf(isKeyed ? rowHash("m", table) : hashOf(`ARRAY[m.${CONTENT}::text]`));

  await target.query(
    `UPDATE ${merged} m SET ${KIND} = 'replaced-added', ${isKeyed ? `${ACTION} = NULL` : `${WANTED} = ${THERE}`}
      WHERE ${isKeyed ? `${KIND} = 'insert'` : `${KIND} = 'count' AND ${MORE}`} AND ${isDeleted}`,
    [ids]
  );
}

/**
 * One number for all rows that the source changed and the target does not have like that: it is another one as soon as one of
 * those changes, or a value that a merge would write. Null without such rows.
 */
export async function hashRows(target: Client, { merged }: Change): Promise<string | null> {
  const { hash } = await queryRow<{ hash: string | null }>(
    target,
    `SELECT sum(${hashOf(`ROW(${KIND}, ${HASH})`)}::numeric)::text AS hash FROM ${merged} WHERE ${KIND} <> 'same'`
  );

  return hash;
}

/** The conflicts in a table's own rows, with nothing taken yet. */
export async function dataConflicts(target: Client, change: Change): Promise<Found[]> {
  const { merged, table } = change;
  const keyed = table.key.length > 0;

  const rows = await queryRows<{ clashes: string[]; key: string[]; kind: ConflictKind; number: number }>(
    target,
    `SELECT ${NUMBER}::int AS number, ${keyed ? rowKey("m", table) : `ARRAY[${CONTENT}::text]`} AS key, ${KIND} AS kind, ${CLASHES} AS clashes
      FROM ${merged} m WHERE ${KIND} IN ${DATA_CONFLICTS} ORDER BY ${keyed ? rowOrder("m", table) : CONTENT}`
  );

  const versions = await readVersions(
    target,
    change,
    rows.map(({ number }) => number)
  );

  return rows.map(({ clashes, key, kind, number }) => {
    // Of a row that one version lacks: the columns in which the other two differ.
    const isDifferent = ({ column, source, start, target: there }: ConflictingValue): boolean => {
      switch (kind) {
        case "both-added":
          return source !== there;
        case "changed-deleted":
          return source !== start;
        case "deleted-changed":
        case "replaced-deleted":
          return there !== start;
        case "replaced-added":
          return false;
        default:
          return clashes.includes(column);
      }
    };

    const values = (versions.get(number) ?? []).filter(isDifferent).map((value) => ({ ...value, column: plain(value.column) }));

    return { change, conflict: { key, kind, oneSided: !keyed, table: table.label, taken: null, values }, number };
  });
}

/** The compared values of the rows `numbers` of `merged`, in their three versions. The columns are quoted. */
export async function readVersions(
  target: Client,
  { after, before, merged, table }: Change,
  numbers: number[]
): Promise<Map<number, ConflictingValue[]>> {
  const { compared, from, key } = table;

  if (key.length === 0 || numbers.length === 0) {
    return new Map();
  }

  const version = (alias: string): string =>
    `CASE WHEN ${alias}.${key[0].name} IS NOT NULL THEN ARRAY[${compared.map((column) => `${alias}.${column}::text`).join(", ")}] END`;

  type Version = (string | null)[] | null;

  const rows = await queryRows<{ number: number; source: Version; start: Version; target: Version }>(
    target,
    `SELECT m.${NUMBER}::int AS number, ${version("a")} AS source, ${version("b")} AS start, ${version("t")} AS target FROM ${merged} m
      LEFT JOIN ${after} a ON ${sameKey("a", "m", key)} LEFT JOIN ${before} b ON ${sameKey("b", "m", key)}
      LEFT JOIN ${from} t ON ${sameKey("t", "m", key)} WHERE ${isOneOf(`m.${NUMBER}`)}`,
    [numbers]
  );

  return new Map(
    rows.map(({ number, source, start, target: there }) => [
      number,
      compared.map((column, i) => ({ column, source: source?.[i] ?? null, start: start?.[i] ?? null, target: there?.[i] ?? null })),
    ])
  );
}

/** Settles the conflicts in the rows `numbers` of `merged` with one side's version. */
export async function settle(target: Client, { after, merged, table }: Change, numbers: number[], side: Side): Promise<void> {
  const { compared, from, key } = table;

  if (key.length === 0) {
    return; // The target keeps what it has.
  }

  const chosen = isOneOf(`m.${NUMBER}`);

  if (side === "target") {
    // Of a row that both changed, the columns that don't clash still come over.
    await target.query(
      `UPDATE ${merged} m SET ${ACTION} = 'update' FROM ${from} t
        WHERE ${chosen} AND m.${KIND} IN ${CHANGES} AND ${sameKey("t", "m", key)} AND ${rowText("t", table)} <> ${rowText("m", table)}`,
      [numbers]
    );

    return;
  }

  const values = compared.map(
    (column) =>
      `${column} = CASE WHEN m.${KIND} NOT IN ${CHANGES} OR ${target.escapeLiteral(column)} = ANY (m.${CLASHES}) THEN a.${column} ELSE m.${column} END`
  );

  await target.query(
    `UPDATE ${merged} m SET ${ACTION} = CASE WHEN m.${KIND} IN ('changed-deleted', 'replaced-added') THEN 'insert' ELSE 'update' END, ${values.join(", ")}
      FROM ${after} a WHERE ${chosen} AND m.${KIND} NOT IN ${DELETES} AND ${sameKey("a", "m", key)}`,
    [numbers]
  );

  await target.query(`UPDATE ${merged} m SET ${ACTION} = 'delete' WHERE ${chosen} AND m.${KIND} IN ${DELETES}`, [numbers]);
}

/** Fills `gone` and `added`: the rows to take out of the target and to put in. */
export async function planRows(target: Client, change: Change): Promise<void> {
  const { added, after, gone, merged, table } = change;
  const { columns, from, generated, key } = table;
  const all = columnList([...columns, ...generated], "t");

  await createRows(target, table, [added]);
  await target.query(`ALTER TABLE ${added} ADD COLUMN ${NUMBER} int`);
  const add = `INSERT INTO ${added} (${columnList([...columns, NUMBER])})`;

  if (key.length > 0) {
    await target.query(
      `CREATE TEMP TABLE ${gone} AS SELECT ${all}, m.${NUMBER} FROM ${from} t JOIN ${merged} m ON ${sameKey("t", "m", key)}
        WHERE m.${ACTION} IN ('update', 'delete')`
    );

    await target.query(`${add} SELECT ${columnList(columns)}, ${NUMBER} FROM ${merged} WHERE ${ACTION} IN ('insert', 'update')`);
  } else {
    // All rows with a content of which the number changes, and as many as there should be.
    const changes = `m.${WANTED} <> m.${THERE} AND m.${CONTENT} = ${rowText("t", table)}`;

    await target.query(`CREATE TEMP TABLE ${gone} AS SELECT ${all}, m.${NUMBER} FROM ${from} t JOIN ${merged} m ON ${changes}`);

    await target.query(`${add} SELECT ${columnList(columns, "t")}, t.${NUMBER} FROM (
        SELECT DISTINCT ON (m.${NUMBER}) ${columnList(columns, "t")}, m.${NUMBER}, m.${WANTED} FROM ${after} t JOIN ${merged} m ON ${changes}
      ) t CROSS JOIN LATERAL generate_series(1, t.${WANTED})`);
  }

  await indexRows(target, change);
}

/** Leaves the rows `numbers` of `merged` as they are in the target. */
export async function leaveOut(target: Client, { added, gone, merged, table }: Change, numbers: number[]): Promise<void> {
  for (const rows of [added, gone]) {
    await target.query(`DELETE FROM ${rows} WHERE ${isOneOf(NUMBER)}`, [numbers]);
  }

  await target.query(
    `UPDATE ${merged} SET ${table.key.length > 0 ? `${ACTION} = NULL` : `${WANTED} = ${THERE}`} WHERE ${isOneOf(NUMBER)}`,
    [numbers]
  );
}

/** What the source has in a row: hashes of its key and of its values. Without a key, how many there are is its value. */
interface OwnRow {
  /** What the table counts its rows by; null when it has nothing like that. */
  counted: string | null;
  id: string;
  isNew: boolean;
  version: string;
}

/**
 * Those of the rows `numbers` of `merged` that the source added or changed, by number. When the target can't take one, it is
 * still a change of the source. Not one that it deleted: the target keeps that one, and the source gets it back. And not
 * what a new base has instead of what the target brought there, which is an older version.
 */
export async function ownRows(target: Client, { after, merged, table }: Change, numbers: number[]): Promise<Map<number, OwnRow>> {
  const rows = await queryRows<OwnRow & { number: number }>(
    target,
    table.key.length > 0
      ? `SELECT m.${NUMBER}::int AS number, ${table.counted ? `a.${table.counted.column}::text` : "NULL"} AS counted, a.${IS_NEW} AS "isNew", ${rowHash("a", table)}::text AS id, ${hashOf(rowText("a", table))}::text AS version
          FROM ${merged} m JOIN ${after} a ON ${sameKey("a", "m", table.key)} WHERE ${isOneOf(`m.${NUMBER}`)} AND m.${KIND} <> 'replaced-changed'`
      : `SELECT m.${NUMBER}::int AS number, NULL AS counted, true AS "isNew", ${hashOf(`ARRAY[m.${CONTENT}::text]`)}::text AS id, a.rows::text AS version
          FROM ${merged} m JOIN ${contentCounts(after, table)} a ON a.content = m.${CONTENT} WHERE ${isOneOf(`m.${NUMBER}`)} AND m.${MORE} AND m.${KIND} <> 'replaced-added'`,
    [numbers]
  );

  return new Map(rows.map(({ number, ...row }) => [number, row]));
}

/** Takes the rows `numbers` of `merged` out of what the source changed, so that the start doesn't get them. */
export async function forgetRows(target: Client, { after, before, merged, table }: Change, numbers: number[]): Promise<void> {
  const isSame = table.key.length > 0 ? sameKey("t", "m", table.key) : `m.${CONTENT} = ${rowText("t", table)}`;

  for (const rows of [before, after]) {
    await target.query(`DELETE FROM ${rows} t USING ${merged} m WHERE ${isOneOf(`m.${NUMBER}`)} AND ${isSame}`, [numbers]);
  }
}

export async function countRows(target: Client, { merged, table }: Change): Promise<RowCounts> {
  const action = (name: string): string => `count(*) FILTER (WHERE ${ACTION} = ${quoteLiteral(name)})::float8`;

  const [inserted, updated, deleted] =
    table.key.length > 0
      ? ["insert", "update", "delete"].map(action)
      : [
          `coalesce(sum(greatest(${WANTED} - ${THERE}, 0)), 0)::float8`,
          "0::float8",
          `coalesce(sum(greatest(${THERE} - ${WANTED}, 0)), 0)::float8`,
        ];

  return queryRow(target, `SELECT ${inserted} AS inserted, ${updated} AS updated, ${deleted} AS deleted FROM ${merged}`);
}
