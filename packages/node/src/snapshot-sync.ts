/**
 * Core's {@link SnapshotSync}: brings the snapshot up to date with base by copying only the
 * rows that changed, so a clone has base's current data without a full copy.
 *
 * How it finds them: every row carries the id of the transaction that wrote it (`xmin`), and
 * ids only go up. The snapshot remembers the oldest transaction still running when it was
 * taken. Rows of base with an older `xmin` were in that copy already; the others are new or
 * changed ("fresh" below). So per table, in one consistent view of base:
 *
 * 1. Delete the fresh rows' keys from the snapshot. What is left holds at least every other
 *    row of base, so when the counts match, it holds exactly those.
 * 2. When they don't, rows were deleted from base: compare counts per bucket of hashed keys,
 *    then the keys in the buckets that differ, and delete those too.
 * 3. Insert the fresh rows.
 *
 * It only reads base, and holds the lock a SELECT takes. All writes to the snapshot are one
 * transaction. Whatever it can't do right it refuses, and core makes a full copy.
 */
import { createHash } from "node:crypto";
import { finished, pipeline } from "node:stream/promises";

import { CodedError, messageOf } from "@branchkit/core/errors";
import type { SnapshotSync } from "@branchkit/core/pg-ports";
import { type Client, escapeLiteral, type QueryResultRow } from "pg";
import { from as copyFrom, to as copyTo } from "pg-copy-streams";

import { clientConfigFor, newClient } from "./pg-client";

/** Where a database stands: which one it is, the oldest transaction still running, and a hash of its schema. */
interface Point {
  /** Tells a restored server or a recreated base apart, where transaction ids mean something else. */
  database: string;
  schema: string;
  xid: bigint;
}

interface Table {
  /** It, its columns or its schema were altered since the point: it can have other rows now, by a rename too, without a new `xmin`. */
  altered: boolean;
  /** Quoted. Generated columns are left out: they can't be written. */
  columns: string[];
  /** The quoted primary key columns; empty without a primary key. */
  key: string[];
  kind: "large objects" | "materialized view" | "table";
  /** Quoted, with its schema. */
  name: string;
  /** A foreign key points at it, so it can't be truncated. */
  referenced: boolean;
  size: number;
  /** Has a trigger that fires during a sync too (ENABLE ALWAYS or REPLICA). */
  triggers: boolean;
}

export interface Changed extends Table {
  fresh: number;
  inSnapshot: number;
  total: number;
}

const ATTEMPTS = 3;
/** From here on, copying more than a third of base row by row takes longer than a full copy. */
const LARGE_BYTES = 100_000_000;
const XIDS = 2n ** 32n;

export const POINT_SQL = `SELECT s.system_identifier || '/' || d.oid AS database, pg_snapshot_xmin(pg_current_snapshot())::text AS xid,
  pg_snapshot_xmax(pg_current_snapshot())::text AS next
  FROM pg_control_system() s, pg_database d WHERE d.datname = current_database()`;

/** A schema dump names an extension without its version. Not the one that every database has, so that most have nothing here. */
const EXTENSIONS_SQL = `SELECT coalesce(string_agg(extname || ' ' || extversion, E'\\n' ORDER BY extname), '') AS versions
  FROM pg_extension WHERE extname <> 'plpgsql'`;

const START_POINT_SQL =
  "SELECT system_identifier::text AS server, pg_snapshot_xmin(pg_current_snapshot())::text AS xid FROM pg_control_system()";

/**
 * What pg_dump and pg_restore set, so that a value reads the same in both databases, whatever their own settings. The first ones stay
 * the server's: a write can call functions of the project, for a computed column or a view, and Postgres reads their text with these.
 * So no text in the SQL of a merge or a snapshot has a backslash, other than in an E''.
 */
export const SETTINGS_SQL = `RESET standard_conforming_strings; RESET array_nulls; RESET transform_null_equals;
  SELECT set_config(name, value, false) FROM (VALUES ('search_path', ''), ('datestyle', 'ISO'), ('intervalstyle', 'postgres'),
  ('lc_monetary', 'C'), ('timezone', 'UTC'), ('bytea_output', 'hex'), ('extra_float_digits', '3'), ('xmloption', 'content'), ('row_security', 'off'),
  ('statement_timeout', '0'), ('idle_in_transaction_session_timeout', '0'), ('lock_timeout', '2s')) AS settings(name, value)`;

function parsePoint(text: string): Point {
  const [server, oid, xid, schema] = text.split("/");

  return { database: `${server}/${oid}`, schema, xid: BigInt(xid) };
}

function formatPoint({ database, schema, xid }: Point): string {
  return `${database}/${xid}/${schema}`;
}

/** A hash of a schema dump, without the lines that differ between two dumps of the same schema. Exported for tests. */
export function schemaHash(dump: string): string {
  const stable = dump
    .split("\n")
    // The tools' versions, a random token per dump, and a number Postgres keeps per column.
    .filter((line) => !/^(-- Dumped |\\(un)?restrict |ALTER TABLE .* SET \(pg_attver=\d+\);$)/.test(line))
    .join("\n");

  return createHash("sha256").update(stable).digest("hex").slice(0, 32);
}

/**
 * SQL that is true for a transaction id of `since` or later. Ids are stored in 32 bits and
 * wrap around; a very old row can then look fresh, which only copies it once more. Exported for tests.
 */
export function freshSql(xmin: string, since: bigint, next: bigint): string {
  const [from, to] = [since % XIDS, next % XIDS];
  const id = `${xmin}::text::bigint`;

  return from <= to ? `${id} BETWEEN ${from} AND ${to}` : `(${id} >= ${from} OR ${id} <= ${to})`;
}

/** Whether `since` says nothing about the database any more, which is now where `now` and `next` say. */
export const isOutdated = (since: Pick<Point, "database" | "xid">, database: string, next: bigint): boolean =>
  database !== since.database || next < since.xid || next - since.xid >= XIDS;

/** SQL for the group that the row `t` belongs to by its `key`, with about a hundred of the `rows` in each: one changed row costs a hundred to find. */
export function groupSql(key: string[], rows: number): string {
  const groups = Math.min(2 ** 18, 2 ** Math.ceil(Math.log2(rows / 100 + 64)));

  return `(hashtextextended(ROW(${key.map((column) => `t.${column}`).join(", ")})::text, 0) & ${groups - 1})`;
}

export const inGroups = (group: string, groups: string[]): string => `${group} = ANY ('{${groups.join(",")}}'::bigint[])`;

function tablesSql(isFresh: (xmin: string) => string): string {
  return `SELECT format('%I.%I', n.nspname, c.relname) AS name,
    CASE WHEN n.nspname = 'pg_catalog' THEN 'large objects' WHEN c.relkind = 'm' THEN 'materialized view' ELSE 'table' END AS kind,
    pg_table_size(c.oid)::float8 AS size,
    ARRAY(SELECT quote_ident(a.attname) FROM pg_attribute a
      WHERE a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped AND a.attgenerated = '' ORDER BY a.attnum) AS columns,
    ARRAY(SELECT quote_ident(a.attname) FROM pg_index i JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = ANY ((i.indkey::int2[])[0:i.indnkeyatts - 1])
      WHERE i.indrelid = c.oid AND i.indisprimary AND i.indisvalid ORDER BY a.attnum) AS key,
    ${isFresh("c.xmin")} OR ${isFresh("n.xmin")}
      OR EXISTS (SELECT FROM pg_attribute a WHERE a.attrelid = c.oid AND a.attnum > 0 AND ${isFresh("a.xmin")}) AS altered,
    EXISTS (SELECT FROM pg_constraint f WHERE f.contype = 'f' AND f.confrelid = c.oid) AS referenced,
    EXISTS (SELECT FROM pg_trigger t WHERE t.tgrelid = c.oid AND t.tgenabled IN ('A', 'R')) AS triggers
    FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE (c.relkind = 'r' OR (c.relkind = 'm' AND c.relispopulated)) AND n.nspname <> 'information_schema' AND n.nspname !~ '^pg_'
      OR c.oid IN ('pg_catalog.pg_largeobject'::regclass, 'pg_catalog.pg_largeobject_metadata'::regclass)
    ORDER BY c.oid`;
}

export async function queryRow<R extends QueryResultRow>(client: Client, sql: string): Promise<R> {
  return (await client.query<R>(sql)).rows[0];
}

/** Copies the rows of `select`, run on `source`, into `table` of `target`. As text: types get other ids in another database. */
export async function copyRows(source: Client, select: string, target: Client, table: string): Promise<void> {
  const rows = source.query(copyTo(`COPY (${select}) TO STDOUT`));

  try {
    await pipeline(rows.iterator({ destroyOnReturn: false }), target.query(copyFrom(`COPY ${table} FROM STDIN`)));
  } catch (error) {
    // The source sends all of them, whatever became of the target. Until those are read, its next query waits forever.
    await finished(rows.resume()).catch(() => {});

    throw error;
  }
}

/** Empties a table of the snapshot and copies all of base's rows into it. */
async function copyTable(base: Client, snapshot: Client, { columns, name, referenced }: Table): Promise<void> {
  const list = columns.join(", ");

  await snapshot.query(referenced ? `DELETE FROM ONLY ${name}` : `TRUNCATE ONLY ${name}`);
  await copyRows(base, `SELECT ${list} FROM ONLY ${name}`, snapshot, `${name} (${list})`);
}

/**
 * Steps 1 to 3 for a table with a primary key; `isFresh` is about a row of `t`. False when the
 * snapshot lacks rows it should have, because someone changed it: the table is then copied whole.
 */
async function copyFreshRows(base: Client, snapshot: Client, table: Changed, isFresh: string): Promise<boolean> {
  const { fresh, inSnapshot, key, name, total } = table;
  const columns = table.columns.join(", ");
  const sameKey = (a: string, b: string): string => key.map((column) => `${a}.${column} = ${b}.${column}`).join(" AND ");
  const kept = total - fresh;

  await snapshot.query(`CREATE TEMP TABLE branchkit_rows ON COMMIT DROP AS SELECT ${columns} FROM ONLY ${name} LIMIT 0`);
  let left = inSnapshot;

  if (fresh > 0) {
    await copyRows(base, `SELECT ${columns} FROM ONLY ${name} t WHERE ${isFresh}`, snapshot, `pg_temp.branchkit_rows (${columns})`);
    await snapshot.query("ANALYZE pg_temp.branchkit_rows");
    const deleted = await snapshot.query(`DELETE FROM ONLY ${name} t USING pg_temp.branchkit_rows r WHERE ${sameKey("t", "r")}`);

    left -= Number(deleted.rowCount);
  }

  if (left > kept) {
    const bucket = groupSql(key, left);
    const count = (where: string): string => `SELECT ${bucket} AS bucket, count(*)::float8 AS rows FROM ONLY ${name} t ${where} GROUP BY 1`;

    const [inBase, here] = await Promise.all([
      base.query<{ bucket: string; rows: number }>(count(`WHERE NOT (${isFresh})`)),
      snapshot.query<{ bucket: string; rows: number }>(count("")),
    ]);

    const expected = new Map(inBase.rows.map((row) => [row.bucket, row.rows]));
    const differing = here.rows.filter((row) => expected.get(row.bucket) !== row.rows).map((row) => row.bucket);
    const inDiffering = inGroups(bucket, differing);
    const keys = key.join(", ");

    await snapshot.query(`CREATE TEMP TABLE branchkit_keys ON COMMIT DROP AS SELECT ${keys} FROM ONLY ${name} LIMIT 0`);

    await copyRows(
      base,
      `SELECT ${keys} FROM ONLY ${name} t WHERE NOT (${isFresh}) AND ${inDiffering}`,
      snapshot,
      `pg_temp.branchkit_keys (${keys})`
    );

    await snapshot.query("ANALYZE pg_temp.branchkit_keys");

    const deleted = await snapshot.query(
      `DELETE FROM ONLY ${name} t WHERE ${inDiffering} AND NOT EXISTS (SELECT FROM pg_temp.branchkit_keys k WHERE ${sameKey("k", "t")})`
    );

    left -= Number(deleted.rowCount);
    await snapshot.query("DROP TABLE pg_temp.branchkit_keys");
  }

  if (left === kept && fresh > 0) {
    await snapshot.query(`INSERT INTO ${name} (${columns}) OVERRIDING SYSTEM VALUE SELECT ${columns} FROM pg_temp.branchkit_rows`);
  }

  await snapshot.query("DROP TABLE pg_temp.branchkit_rows");

  return left === kept;
}

/** Counts base's rows, the fresh ones among them, and the snapshot's rows of every table; returns the tables that differ. */
async function changedTables(base: Client, snapshot: Client, tables: Table[], isFresh: string): Promise<Changed[]> {
  const changed: Changed[] = [];

  for (const table of tables) {
    const [inBase, here] = await Promise.all([
      queryRow<{ fresh: number; total: number }>(
        base,
        `SELECT count(*)::float8 AS total, count(*) FILTER (WHERE ${isFresh})::float8 AS fresh FROM ONLY ${table.name} t`
      ),
      queryRow<{ total: number }>(snapshot, `SELECT count(*)::float8 AS total FROM ONLY ${table.name}`),
    ]);

    if (table.altered || inBase.fresh > 0 || inBase.total !== here.total) {
      changed.push({ ...table, ...inBase, inSnapshot: here.total });
    }
  }

  return changed;
}

/** Whether `table` is copied whole: there is no key to find its rows by, or finding them takes longer. */
function copiedWhole({ altered, columns, fresh, key, total }: Changed): boolean {
  return altered || fresh * 2 >= total || key.length === 0 || !key.every((column) => columns.includes(column));
}

/** Refuses what a sync can't do, or would take longer to do than a full copy. Exported for tests. */
export function assertSyncable(tables: Table[], changed: Changed[]): void {
  for (const { columns, kind, name, triggers } of changed) {
    if (kind === "large objects") {
      throw new CodedError("large objects changed", { code: "SNAPSHOT_FAILED" });
    }

    if (triggers) {
      throw new CodedError(`${name} has a trigger that always fires`, { code: "SNAPSHOT_FAILED" });
    }

    if (columns.length === 0) {
      throw new CodedError(`${name} has no columns to copy`, { code: "SNAPSHOT_FAILED" });
    }
  }

  const total = tables.reduce((sum, table) => sum + table.size, 0);
  const copied = changed.reduce((sum, table) => sum + (copiedWhole(table) ? table.size : (table.size * table.fresh) / table.total), 0);

  if (copied > LARGE_BYTES && copied * 3 > total) {
    throw new CodedError("more than a third of the data changed", { code: "SNAPSHOT_FAILED" });
  }
}

export interface Sequence {
  called: boolean;
  name: string;
  value: string;
}

export async function readSequences(client: Client): Promise<Sequence[]> {
  const { rows: sequences } = await client.query<{ name: string }>(
    "SELECT format('%I.%I', schemaname, sequencename) AS name FROM pg_sequences"
  );

  if (sequences.length === 0) {
    return [];
  }

  const { rows } = await client.query<Sequence>(
    `${sequences
      .map(({ name }) => `SELECT ${escapeLiteral(name)} AS name, last_value::text AS value, is_called AS called FROM ${name}`)
      .join(" UNION ALL ")} ORDER BY name`
  );

  return rows;
}

/** Sets the sequences to where they were, or are in another database. */
export async function writeSequences(client: Client, rows: Sequence[]): Promise<void> {
  if (rows.length === 0) {
    return;
  }

  await client.query(
    "SELECT setval(name::regclass, value, called) FROM unnest($1::text[], $2::bigint[], $3::bool[]) AS s(name, value, called)",
    [rows.map((row) => row.name), rows.map((row) => row.value), rows.map((row) => row.called)]
  );
}

interface View {
  /** SQL that is true for a row of `t` written since the point. */
  isFresh: string;
  /** Where base stands in this view. */
  now: Point;
  tables: Table[];
}

/**
 * One consistent view of base, in a transaction it leaves open. The tables are locked before the
 * view is fixed: a TRUNCATE between the two would make a table look empty that is not. Refuses
 * when `since` says nothing about base any more.
 */
async function viewBase(base: Client, since: Point, readSchema: () => Promise<string>): Promise<View> {
  const { rows: before } = await base.query<Table>(tablesSql(() => "false"));

  await base.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
  const lockable = before.filter((table) => table.kind === "table").map((table) => `ONLY ${table.name}`);

  if (lockable.length > 0) {
    await base.query(`LOCK TABLE ${lockable.join(", ")} IN ACCESS SHARE MODE`);
  }

  const now = await queryRow<{ database: string; next: string; xid: string }>(base, POINT_SQL);
  const next = BigInt(now.next);

  if (isOutdated(since, now.database, next)) {
    throw new CodedError("base was replaced", { code: "SNAPSHOT_FAILED" });
  }

  const { rows: tables } = await base.query<Table>(tablesSql((xmin) => freshSql(xmin, since.xid, next)));
  // Base's schema then and now, not base's and the snapshot's: a restored dump is worded differently. This also
  // refuses a table that was made just now, which is not locked.
  const schema = await readSchema();

  if (schema !== since.schema) {
    throw new CodedError("base's schema changed", { code: "SNAPSHOT_FAILED" });
  }

  return { isFresh: freshSql("t.xmin", since.xid, next), now: { database: now.database, schema, xid: BigInt(now.xid) }, tables };
}

/** One attempt, on open connections. */
async function updateOnce(base: Client, snapshot: Client, since: Point, readSchema: () => Promise<string>): Promise<Point> {
  await snapshot.query("BEGIN");

  // Triggers and foreign keys stay quiet: base has done their work already. Refused, before anything slow, without a superuser.
  await snapshot.query("SET LOCAL session_replication_role = replica").catch(() => {
    throw new CodedError("copying only the changed rows needs a superuser", { code: "SNAPSHOT_FAILED" });
  });

  await snapshot.query("SET LOCAL synchronous_commit = off");

  const { isFresh, now, tables } = await viewBase(base, since, readSchema);
  const changed = await changedTables(base, snapshot, tables, isFresh);

  assertSyncable(tables, changed);

  for (const table of changed.filter(({ kind }) => kind === "table")) {
    if (copiedWhole(table) || !(await copyFreshRows(base, snapshot, table, isFresh))) {
      await copyTable(base, snapshot, table);
    }
  }

  // After the tables they read, oldest first as they can read each other. A restore does the same.
  for (const { name } of changed.filter(({ kind }) => kind === "materialized view")) {
    await snapshot.query(`REFRESH MATERIALIZED VIEW ${name}`);
  }

  await writeSequences(snapshot, await readSequences(base));
  await snapshot.query("COMMIT");

  return now;
}

/** Whether the snapshot still equals base: its sequences first, which most new rows move, then table by table. Null at the first difference. */
async function checkOnce(base: Client, snapshot: Client, since: Point, readSchema: () => Promise<string>): Promise<Point | null> {
  const { isFresh, now, tables } = await viewBase(base, since, readSchema);
  const [inBase, here] = await Promise.all([readSequences(base), readSequences(snapshot)]);

  if (JSON.stringify(inBase) !== JSON.stringify(here)) {
    return null;
  }

  for (const table of tables) {
    if ((await changedTables(base, snapshot, [table], isFresh)).length > 0) {
      return null;
    }
  }

  return now;
}

/** Postgres gave up waiting for a lock, for us or for pg_dump. Another try may work. */
const isBusy = (error: unknown): boolean => /due to (lock|statement) timeout/.test(messageOf(error));

export function createSnapshotSync(connectionString: string, dumpSchema: (db: string) => Promise<string>): SnapshotSync {
  async function withDatabase<T>(db: string, fn: (client: Client) => Promise<T>): Promise<T> {
    const client = newClient(clientConfigFor(connectionString, db));

    try {
      await client.connect();
      await client.query(SETTINGS_SQL);

      return await fn(client);
    } finally {
      await client.end();
    }
  }

  /** `client` is connected to `db`. */
  async function readSchema(db: string, client: Client): Promise<string> {
    const { versions } = await queryRow<{ versions: string }>(client, EXTENSIONS_SQL);

    return schemaHash((await dumpSchema(db)) + versions);
  }

  /** `compare` base with the snapshot, on open connections to both. Tried again when base was busy. */
  async function withBoth<T>(
    fromDb: string,
    toDb: string,
    point: string,
    compare: (base: Client, snapshot: Client, since: Point, readSchema: () => Promise<string>) => Promise<T>
  ): Promise<T> {
    const since = parsePoint(point);

    for (let attempt = 1; ; attempt++) {
      try {
        return await withDatabase(fromDb, (base) =>
          withDatabase(toDb, (snapshot) => compare(base, snapshot, since, () => readSchema(fromDb, base)))
        );
      } catch (error) {
        if (attempt === ATTEMPTS || !isBusy(error)) {
          throw error;
        }
      }
    }
  }

  return {
    readPoint: (db) =>
      withDatabase(db, async (client) => {
        const { database, xid } = await queryRow<{ database: string; xid: string }>(client, POINT_SQL);

        return formatPoint({ database, schema: await readSchema(db, client), xid: BigInt(xid) });
      }),
    // Transaction ids are the server's, so any database can tell.
    readStartPoint: () =>
      withDatabase("postgres", async (client) => {
        const { server, xid } = await queryRow<{ server: string; xid: string }>(client, START_POINT_SQL);

        return `${server}/${xid}`;
      }),
    check: async (fromDb, toDb, point) => {
      const now = await withBoth(fromDb, toDb, point, checkOnce);

      return now && formatPoint(now);
    },
    update: async (fromDb, toDb, point) => formatPoint(await withBoth(fromDb, toDb, point, updateOnce)),
  };
}
