/**
 * What changed in the source since the start: per table the rows that differ, as they were
 * (`before`) and as they are (`after`), in temporary tables of the target's session.
 *
 * Which rows differ is found in the cheapest way that is exact. When it is known from when on the
 * source's rows can differ, by the id of the transaction that wrote them (see ../snapshot-sync). Else by
 * comparing a hash per group of keys. Without a key, or when most rows changed, by loading the whole table.
 */
import type { Client } from "pg";

import { copyRows, queryRow } from "../snapshot-sync";
import type { Table } from "./catalog";
import { columnList, queryRows, rowText, sameKey } from "./session";

/** One table's part in a merge. All but `table` are names of temporary tables in the target's session. */
export interface Change {
  /** The rows to add to the target. */
  added: string;
  after: string;
  before: string;
  /** The rows to remove from the target. An updated row is in both. */
  gone: string;
  /** One row per row that the source changed: what happens to it, and its merged values. */
  merged: string;
  table: Table;
}

export const changeOf = (table: Table, index: number): Change => ({
  added: `pg_temp.added_${index}`,
  after: `pg_temp.after_${index}`,
  before: `pg_temp.before_${index}`,
  gone: `pg_temp.gone_${index}`,
  merged: `pg_temp.merged_${index}`,
  table,
});

export interface Loader {
  source: Client;
  start: Client;
  target: Client;
}

export const keyColumns = ({ key }: Table): string[] => key.map(({ name }) => name);

/** SQL for the group, out of `groups`, that the row `t` belongs to by its key. */
export const groupSql = (table: Table, groups: number): string =>
  `(hashtextextended(ROW(${columnList(keyColumns(table), "t")})::text, 0) & ${groups - 1})`;

/** About a hundred rows per group, so that one changed row costs a hundred to find. */
const groupsFor = (rows: number): number => Math.min(2 ** 18, 2 ** Math.ceil(Math.log2(rows / 100 + 64)));

interface Group {
  bucket: string;
  value: string;
}

/** The groups for which `sql`, giving `bucket` and `value`, has another answer in the source than in the start. */
async function differingGroups(loader: Loader, sourceSql: string, startSql: string): Promise<string[]> {
  const [source, start] = await Promise.all([queryRows<Group>(loader.source, sourceSql), queryRows<Group>(loader.start, startSql)]);
  const inStart = new Map(start.map(({ bucket, value }) => [bucket, value]));
  const inSource = new Set(source.map(({ bucket }) => bucket));
  return [
    ...source.filter(({ bucket, value }) => inStart.get(bucket) !== value),
    ...start.filter(({ bucket }) => !inSource.has(bucket)),
  ].map(({ bucket }) => bucket);
}

export const inGroups = (sql: string, groups: string[]): string => `${sql} = ANY ('{${groups.join(",")}}'::bigint[])`;

/** Loads the rows of both sides, or those for which `where` holds. */
async function loadRows({ source, start, target }: Loader, { after, before, table }: Change, where = "true"): Promise<void> {
  const select = `SELECT ${columnList(table.columns)} FROM ${table.from} t WHERE ${where}`;
  await copyRows(start, select, target, `${before} (${columnList(table.columns)})`);
  await copyRows(source, select, target, `${after} (${columnList(table.columns)})`);
}

/**
 * Loads the rows of the source that `isFresh` is true for, and the rows it deleted. False when the start
 * lacks rows that it should have: `isFresh` is then no longer the whole story, and nothing loaded counts.
 */
async function loadFresh(
  { source, start, target }: Loader,
  { after, before, table }: Change,
  isFresh: string,
  counts: { fresh: number; source: number; start: number }
): Promise<boolean> {
  const columns = columnList(table.columns);
  const keys = columnList(keyColumns(table));
  await copyRows(source, `SELECT ${columns} FROM ${table.from} t WHERE ${isFresh}`, target, `${after} (${columns})`);
  await start.query(`CREATE TEMP TABLE branchkit_fresh AS SELECT ${keys} FROM ${table.name} LIMIT 0`);
  await start.query("CREATE TEMP TABLE branchkit_kept AS TABLE pg_temp.branchkit_fresh");
  try {
    await copyRows(target, `SELECT ${keys} FROM ${after}`, start, `pg_temp.branchkit_fresh (${keys})`);
    await start.query("ANALYZE pg_temp.branchkit_fresh");
    const inFresh = `EXISTS (SELECT FROM pg_temp.branchkit_fresh f WHERE ${sameKey("f", "t", table.key)})`;
    await copyRows(start, `SELECT ${columns} FROM ${table.from} t WHERE ${inFresh}`, target, `${before} (${columns})`);
    const { found } = await queryRow<{ found: number }>(target, `SELECT count(*)::float8 AS found FROM ${before}`);

    // What the source did not write since the point, it has in common with the start, unless it deleted it.
    const [kept, left] = [counts.source - counts.fresh, counts.start - found];
    if (left > kept) {
      const group = groupSql(table, groupsFor(left));
      const count = (where: string): string =>
        `SELECT ${group}::text AS bucket, count(*)::text AS value FROM ${table.from} t WHERE ${where} GROUP BY 1`;
      const groups = inGroups(group, await differingGroups({ source, start, target }, count(`NOT (${isFresh})`), count(`NOT ${inFresh}`)));
      await copyRows(
        source,
        `SELECT ${keys} FROM ${table.from} t WHERE NOT (${isFresh}) AND ${groups}`,
        start,
        `pg_temp.branchkit_kept (${keys})`
      );
      await start.query("ANALYZE pg_temp.branchkit_kept");
      const inKept = `EXISTS (SELECT FROM pg_temp.branchkit_kept k WHERE ${sameKey("k", "t", table.key)})`;
      await copyRows(
        start,
        `SELECT ${columns} FROM ${table.from} t WHERE ${groups} AND NOT ${inFresh} AND NOT ${inKept}`,
        target,
        `${before} (${columns})`
      );
      const { all } = await queryRow<{ all: number }>(target, `SELECT count(*)::float8 AS all FROM ${before}`);
      return counts.start - all === kept;
    }
    return left === kept;
  } finally {
    await start.query("DROP TABLE pg_temp.branchkit_fresh, pg_temp.branchkit_kept").catch(() => {});
  }
}

/** Takes the rows that are the same before and after out of both. False when that leaves none. */
export async function dropUnchanged(target: Client, { after, before, table }: Change): Promise<boolean> {
  if (table.key.length > 0) {
    await target.query(`WITH same AS MATERIALIZED (
        SELECT b.ctid AS before, a.ctid AS after FROM ${before} b JOIN ${after} a ON ${sameKey("b", "a", table.key)}
        WHERE ${rowText("b", table)} = ${rowText("a", table)}),
      gone AS (DELETE FROM ${before} b USING same WHERE b.ctid = same.before)
      DELETE FROM ${after} a USING same WHERE a.ctid = same.after`);
  } else {
    const counted = (rows: string): string => `SELECT ${rowText("t", table)} AS content, count(*) AS rows FROM ${rows} t GROUP BY 1`;
    await target.query(`WITH same AS MATERIALIZED (${counted(before)} INTERSECT ${counted(after)}),
      gone AS (DELETE FROM ${before} t USING same WHERE ${rowText("t", table)} = same.content)
      DELETE FROM ${after} t USING same WHERE ${rowText("t", table)} = same.content`);
  }
  const { some } = await queryRow<{ some: boolean }>(
    target,
    `SELECT EXISTS (SELECT FROM ${before}) OR EXISTS (SELECT FROM ${after}) AS some`
  );
  return some;
}

/** How many rows both sides have, and how many of the source's `isFresh` is true for. */
async function countRows(
  { source, start }: Loader,
  { from }: Table,
  isFresh: string
): Promise<{ fresh: number; source: number; start: number }> {
  const [inSource, inStart] = await Promise.all([
    queryRow<{ all: number; fresh: number }>(
      source,
      `SELECT count(*)::float8 AS all, count(*) FILTER (WHERE ${isFresh})::float8 AS fresh FROM ${from} t`
    ),
    queryRow<{ all: number }>(start, `SELECT count(*)::float8 AS all FROM ${from}`),
  ]);
  return { fresh: inSource.fresh, source: inSource.all, start: inStart.all };
}

/** Creates empty tables with the columns of `table`. Those that Postgres computes too: a foreign key can be about one. */
export async function createRows(client: Client, { columns, generated, name }: Table, rows: string[]): Promise<void> {
  const like = generated.length === 0 ? `AS SELECT ${columnList(columns)} FROM ${name} LIMIT 0` : `(LIKE ${name} INCLUDING GENERATED)`;
  // LIKE takes the NOT NULLs along, which the rows of the other database may not follow.
  const nullable = [...columns, ...generated].map((column) => `ALTER ${column} DROP NOT NULL`).join(", ");
  for (const empty of rows) {
    await client.query(`CREATE TABLE ${empty} ${like}`);
    if (generated.length > 0) {
      await client.query(`ALTER TABLE ${empty} ${nullable}`);
    }
  }
}

/** Makes the rows of `gone` and `added` quick to find, by their key and by what has to be unique. */
export async function indexRows(target: Client, { added, gone, table }: Change): Promise<void> {
  const index = (rows: string, columns: string[]): Promise<unknown> => target.query(`CREATE INDEX ON ${rows} (${columnList(columns)})`);
  if (table.key.length > 0) {
    await index(gone, keyColumns(table));
    await index(added, keyColumns(table));
  }
  for (const unique of table.uniques) {
    await index(
      added,
      unique.map(({ name }) => name)
    );
  }
  await target.query(`ANALYZE ${gone}`);
  await target.query(`ANALYZE ${added}`);
}

/** Loads `before` and `after` by comparing hashes. False when they are the same, so nothing was loaded. */
async function loadByHash(loader: Loader, change: Change): Promise<boolean> {
  const { after, before, table } = change;
  const { rows } = await queryRow<{ rows: number }>(loader.source, `SELECT count(*)::float8 AS rows FROM ${table.from}`);
  // Without a key there is nothing to group by.
  const group = table.key.length === 0 ? "0" : groupSql(table, groupsFor(rows));
  const contents = `count(*)::text || ':' || sum(hashtextextended(${rowText("t", table)}, 0)::numeric)::text`;
  const sql = `SELECT ${group}::text AS bucket, ${contents} AS value FROM ${table.from} t GROUP BY 1`;
  const groups = await differingGroups(loader, sql, sql);
  if (groups.length === 0) {
    return false;
  }
  await createRows(loader.target, table, [before, after]);
  await loadRows(loader, change, inGroups(group, groups));
  return true;
}

/** Loads `before` and `after` with the help of `isFresh`. False when nothing changed, so nothing was loaded. */
async function loadByPoint(loader: Loader, change: Change, isFresh: string): Promise<boolean> {
  const { after, before, table } = change;
  const counts = await countRows(loader, table, isFresh);
  if (counts.fresh === 0 && counts.source === counts.start) {
    return false;
  }
  await createRows(loader.target, table, [before, after]);
  const mostChanged = counts.fresh * 2 >= counts.source;
  if (mostChanged || !(await loadFresh(loader, change, isFresh, counts))) {
    await loader.target.query(`TRUNCATE ${before}, ${after}`);
    await loadRows(loader, change);
  }
  return true;
}

/**
 * Fills `before` and `after` with the rows that differ; false when there are none. `isFresh`: SQL that is
 * true for every row of `t` that can differ from the start, or null when that is not known.
 */
export async function loadChange(loader: Loader, change: Change, isFresh: string | null): Promise<boolean> {
  const { after, before, table } = change;
  const loaded = isFresh === null || table.key.length === 0 ? await loadByHash(loader, change) : await loadByPoint(loader, change, isFresh);
  if (!loaded) {
    return false;
  }
  await loader.target.query(`ANALYZE ${before}`);
  await loader.target.query(`ANALYZE ${after}`);
  return dropUnchanged(loader.target, change);
}
