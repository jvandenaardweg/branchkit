/**
 * What a merge has to remember for the next one. It is kept inside the starting copy, in a schema of its own, or
 * in the comments of the databases. A transaction of the starting copy can write both together with the data they are about.
 */
import { quoteIdent } from "@branchkit/core/data-diff";
import { dbCommentSql, kindOf, parseDbMeta } from "@branchkit/core/db-meta";
import type { MergeStart } from "@branchkit/core/worktree-ops";
import type { Client } from "pg";

import { qualified, STATE_SCHEMA as S } from "./catalog";
import { queryRows } from "./session";

/** One of the two databases of a merge: the worktree's, or base. */
export type MergeSide = "base" | "branch";

/**
 * From when on a side's rows can differ from the starting copy, by the id of the transaction that wrote them: a row
 * that is older is the same there.
 */
export interface Point {
  /** The server, and for base also which database: a promote or a restore puts another one in its place. */
  database: string;
  xid: bigint;
}

/** A number that says which row of `table` it is. */
export interface RowId {
  id: string;
  table: string;
}

/**
 * Creates what is not there yet. `ids`: numbers that `side`'s counter is past, but that no other row got, so
 * a row with that number is the same row on both sides. `reserving`: those that a merge is about to move it past.
 * `added_columns`: what migrations added since the branch began, and whether every database filled it with values of its own; NULL while that
 * is not known. `migrations`: those that were run on this copy, which the migration tool doesn't know of. `migrated`
 * and `numbers`: since when migrations added rows, and the numbers they gave out, until it is known which of those
 * rows are the same everywhere. `added_rows`: the ones that are not. See ./migrated-rows. `halfway`: what was there
 * before the tool's own command ran, until it is noted what that did. `old_` and a table's oid: what its rows were
 * like before the migrations in `migrated`. `merged`: per table, the database that is base, as
 * long as the start has what the branch brought there. `known_rows`: rows to know again, by a hash of their key. With `base`
 * or `branch`, one that this side has and the other could not take, and a hash of what was in it. With `deleted`, one that
 * the branch deleted and base lost with it.
 */
export const CREATE_STATE_SQL = `CREATE SCHEMA IF NOT EXISTS ${S};
  CREATE TABLE IF NOT EXISTS ${S}.ids (side text, name text, id bigint, PRIMARY KEY (side, name, id));
  CREATE TABLE IF NOT EXISTS ${S}.reserving (side text, name text, ids bigint[]);
  CREATE TABLE IF NOT EXISTS ${S}.added_columns (table_id oid, number int2, own boolean, PRIMARY KEY (table_id, number));
  CREATE TABLE IF NOT EXISTS ${S}.migrations (name text PRIMARY KEY);
  CREATE TABLE IF NOT EXISTS ${S}.migrated (since xid);
  CREATE TABLE IF NOT EXISTS ${S}.numbers (sequence oid, above bigint, upto bigint, is_new boolean, several boolean);
  CREATE TABLE IF NOT EXISTS ${S}.added_rows (name text, row jsonb);
  CREATE TABLE IF NOT EXISTS ${S}.halfway (before jsonb);
  CREATE TABLE IF NOT EXISTS ${S}.merged (name text PRIMARY KEY, base text);
  CREATE TABLE IF NOT EXISTS ${S}.known_rows (what text, name text, id bigint, version bigint, PRIMARY KEY (what, name, id));`;

/** Null: only comparing all rows tells what changed on that side. */
export type Points = Record<MergeSide, Point | null>;

/** What the comments say. */
export function pointsOf({ basePoint, branchPoint }: MergeStart): Points {
  const [server, oid, baseXid] = basePoint?.split("/") ?? [];
  const [branchServer, branchXid] = branchPoint?.split("/") ?? [];

  return {
    base: baseXid ? { database: `${server}/${oid}`, xid: BigInt(baseXid) } : null,
    branch: branchXid ? { database: branchServer, xid: BigInt(branchXid) } : null,
  };
}

/**
 * Writes them to the comments: base's to that of the starting copy, which can be another one per branch. `users`: all
 * that began with that copy, when what was written to it holds for each. Of the others only comparing all rows tells what changed.
 */
export async function writePoints(
  client: Client,
  { branch: branchDb, start, users = [branchDb] }: { branch: string; start: string; users?: string[] },
  { base, branch }: Points
): Promise<void> {
  const text = (point: Point | null): string | undefined => (point === null ? undefined : `${point.database}/${point.xid}`);

  const comments = await queryRows<{ comment: string | null; name: string }>(
    client,
    "SELECT datname AS name, pg_catalog.shobj_description(oid, 'pg_database') AS comment FROM pg_database WHERE datname = ANY ($1)",
    [[start, ...users]]
  );

  const statements = comments.map(({ comment, name }) => {
    const meta = parseDbMeta(comment);

    if (name === start) {
      return dbCommentSql(name, "snapshot", { ...meta, syncPoint: text(base) });
    }

    // A checkpoint of the branch began with it too.
    const kind = kindOf(meta) === "checkpoint" ? "checkpoint" : "branch";

    return dbCommentSql(name, kind, { ...meta, startPoint: name === branchDb ? text(branch) : undefined });
  });

  await client.query(statements.join("\n"));
}

/** The tables that the branch was merged into when base was another database than `base`. */
export async function readReplaced(client: Client, base: string): Promise<Set<string>> {
  const rows = await queryRows<{ name: string }>(client, `SELECT name FROM ${S}.merged WHERE base <> $1`, [base]);

  return new Set(rows.map(({ name }) => name));
}

/** Notes that the start has what `from` has in `tables`. Only base can lose what the branch brought there. */
export async function noteBase(client: Client, from: MergeSide, tables: string[], base: string): Promise<void> {
  await client.query(
    from === "branch"
      ? `INSERT INTO ${S}.merged SELECT unnest($1::text[]), $2 ON CONFLICT DO NOTHING`
      : `UPDATE ${S}.merged SET base = $2 WHERE name = ANY ($1)`,
    [tables, base]
  );
}

/** `side`: the branch, or which database is base. */
export function readIds(client: Client, side: string): Promise<RowId[]> {
  return queryRows(client, `SELECT name AS "table", id::text AS id FROM ${S}.ids WHERE side = $1`, [side]);
}

export async function addIds(client: Client, side: string, ids: RowId[]): Promise<void> {
  if (ids.length > 0) {
    await client.query(`INSERT INTO ${S}.ids SELECT $1, * FROM unnest($2::text[], $3::bigint[]) ON CONFLICT DO NOTHING`, [
      side,
      ids.map(({ table }) => table),
      ids.map(({ id }) => id),
    ]);
  }
}

/** Notes that a merge is about to move `side`'s counter past `ids`. Still there at the next one, it was stopped before `settleIds`. */
export async function noteReserving(client: Client, side: string, ids: RowId[]): Promise<void> {
  await client.query(
    `INSERT INTO ${S}.reserving SELECT $1, name, array_agg(id) FROM unnest($2::text[], $3::bigint[]) AS i(name, id) GROUP BY name`,
    [side, ids.map(({ table }) => table), ids.map(({ id }) => id)]
  );
}

export function readReserving(client: Client, side: string): Promise<RowId[]> {
  return queryRows(client, `SELECT name AS "table", unnest(ids)::text AS id FROM ${S}.reserving WHERE side = $1`, [side]);
}

/** Notes that `side`'s counter is past `ids`, and that nothing moves it any more. */
export async function settleIds(client: Client, side: string, ids: RowId[]): Promise<void> {
  // One statement, so that it needs no transaction.
  await client.query(
    `WITH old AS (DELETE FROM ${S}.reserving WHERE side = $1)
      INSERT INTO ${S}.ids SELECT $1, * FROM unnest($2::text[], $3::bigint[]) ON CONFLICT DO NOTHING`,
    [side, ids.map(({ table }) => table), ids.map(({ id }) => id)]
  );
}

/** A row that is known again: a hash of its key, and of what was in it. */
export interface KnownRow {
  id: string;
  table: string;
  version: string | null;
}

/** `what`: the side that has them, while the other could not take them, or the rows that the branch `deleted`. */
export function readKnownRows(client: Client, what: MergeSide | "deleted"): Promise<KnownRow[]> {
  return queryRows(client, `SELECT name AS "table", id::text AS id, version::text AS version FROM ${S}.known_rows WHERE what = $1`, [what]);
}

/** Notes which rows of `side` the other could not take, in `tables`: all that a merge looked at. */
export async function noteLeftOut(client: Client, side: MergeSide, tables: string[], rows: KnownRow[]): Promise<void> {
  // One statement, so that it needs no transaction.
  await client.query(
    `WITH old AS (DELETE FROM ${S}.known_rows WHERE what = $1 AND name = ANY ($2) AND NOT (name, id) IN (SELECT * FROM unnest($3::text[], $4::bigint[])))
      INSERT INTO ${S}.known_rows SELECT $1, * FROM unnest($3::text[], $4::bigint[], $5::bigint[])
        ON CONFLICT (what, name, id) DO UPDATE SET version = EXCLUDED.version`,
    [side, tables, rows.map(({ table }) => table), rows.map(({ id }) => id), rows.map(({ version }) => version)]
  );
}

/** A column that a migration added since the branch began. */
export interface AddedColumn {
  /** Quoted, like `table`. */
  column: string;
  /** With `tableId`, what it is noted by: those stay the same when it or its table gets another name. */
  number: number;
  own: boolean | null;
  table: string;
  tableId: string;
}

export async function readAddedColumns(client: Client): Promise<AddedColumn[]> {
  const rows = await queryRows<AddedColumn & { name: string; schema: string }>(
    client,
    `SELECT o.table_id::text AS "tableId", o.number, o.own, a.attname AS column, c.relname AS name, n.nspname AS schema FROM ${S}.added_columns o
      JOIN pg_attribute a ON a.attrelid = o.table_id AND a.attnum = o.number AND NOT a.attisdropped
      JOIN pg_class c ON c.oid = a.attrelid JOIN pg_namespace n ON n.oid = c.relnamespace`
  );

  return rows.map(({ column, name, number, own, schema, tableId }) => ({
    column: quoteIdent(column),
    number,
    own,
    table: qualified(schema, name),
    tableId,
  }));
}

/** Per table, the columns in which every database has values of its own. */
export async function readOwnColumns(client: Client): Promise<Map<string, string[]>> {
  const own = new Map<string, string[]>();

  for (const { column, table } of (await readAddedColumns(client)).filter((added) => added.own)) {
    own.set(table, [...(own.get(table) ?? []), column]);
  }

  return own;
}
