/**
 * Exact data diff between two databases on the same local server — the worktree
 * clone vs the CURRENT base — powering the pre-promote review ("which tables
 * differ, which rows, and what would promote discard"). Postgres cannot join
 * across databases, so the engine holds one session per database and compares
 * in memory: a cheap order-independent aggregate fingerprint short-circuits
 * identical tables, and only differing tables with a usable primary key get the
 * exact PK-matched row diff (keyset-paginated, capped). Advisory only — promote
 * is never gated on this result (the pre-promote backup is the safety net).
 *
 * All SQL goes through the injected {@link PgConnector} so the module stays
 * electron-free (CLI-bundleable) and testable without a live server. Database
 * names are re-asserted here; table/column names come from the server's own
 * catalog but are still defensively quoted via {@link quoteIdent}.
 */
import { ALEMBIC_VERSION_TABLE } from "./adapters/alembic";
import { DJANGO_MIGRATIONS_TABLE } from "./adapters/django";
import { DRIZZLE_MIGRATIONS_TABLE } from "./adapters/drizzle";
import { PRISMA_MIGRATIONS_TABLE } from "./adapters/prisma";
import { PRISMA_8_SCHEMA, PRISMA_8_TABLES } from "./adapters/prisma-8";
import { CodedError } from "./errors";
import type { PgConnector, SqlClient } from "./pg-ports";
import { assertSafeIdentifier } from "./worktree-naming";

/** Keyset page size for the row-hash scan (a progress/abort checkpoint per page). */
const KEYSET_BATCH_SIZE = 20_000;

/** Above this many rows on either side, skip the row diff (`mode: "too-large"`). */
export const ROW_DIFF_CAP = 500_000;
/** Max PKs kept per bucket for the drill-down (`truncated` marks the overflow). */
const PK_LIST_CAP = 5000;
/**
 * Migration bookkeeping tables (named by their adapters), excluded in any schema: their drift is the schema
 * diff's story (and promote is already guarded on it), so their rows would only
 * pollute the "base rows will be lost" headline.
 */
const EXCLUDED_TABLE_NAMES = new Set([ALEMBIC_VERSION_TABLE, DJANGO_MIGRATIONS_TABLE, PRISMA_MIGRATIONS_TABLE, DRIZZLE_MIGRATIONS_TABLE]);

/** Whether a table is a migration tool's own: one of {@link EXCLUDED_TABLE_NAMES}, or Prisma 8's, which are told by their schema. */
export const isBookkeepingTable = ({ schema, table }: DataDiffTableRef): boolean =>
  EXCLUDED_TABLE_NAMES.has(table) || (schema === PRISMA_8_SCHEMA && PRISMA_8_TABLES.has(table));

export const DATA_DIFF_CANCELLED = "data diff cancelled";

export interface DataDiffTableRef {
  schema: string;
  table: string;
}

type TableDiffStatus = "identical" | "differs" | "new" | "dropped";
/**
 * "rows": exact per-row buckets were computed. "counts-only": no usable primary
 * key (or none shared between the two shapes), so only counts are known.
 * "too-large": row diff skipped because a side exceeds {@link ROW_DIFF_CAP}.
 */
type TableDiffMode = "rows" | "counts-only" | "too-large";

export interface TableRowCounts {
  /** Rows only in the worktree (gained by promote). */
  added: number;
  /** Rows present in both whose content differs: in a column both have, or by a value in one only the worktree has. */
  changed: number;
  /** Rows only in base (LOST by promote). */
  removed: number;
}

export interface TableDataDiff {
  /** Column drift between the two shapes (e.g. a pending migration added one). */
  columnsOnlyInBase: string[];
  columnsOnlyInWorktree: string[];
  /** Per-row buckets; null unless `mode` is "rows". */
  counts: TableRowCounts | null;
  mode: TableDiffMode;
  /** Primary key used for row matching; null when no usable PK. */
  pk: string[] | null;
  ref: DataDiffTableRef;
  /** Exact row counts; null on the side where the table does not exist. */
  rowCount: { base: number | null; worktree: number | null };
  status: TableDiffStatus;
  /** True when a drill-down bucket overflowed {@link PK_LIST_CAP}. */
  truncated: boolean;
}

interface DataDiffTotals {
  addedRows: number;
  /** Rows that exist in base but not in the worktree — discarded by a promote. */
  baseRowsLost: number;
  changedRows: number;
  removedRows: number;
  tablesDiffering: number;
}

export interface DataDiff {
  /** ISO timestamp of the computation. */
  computedAt: string;
  /** Differing tables first, then identical; alphabetical within each group. */
  tables: TableDataDiff[];
  totals: DataDiffTotals;
}

export interface DataDiffProgress {
  phase: "enumerate" | "fingerprint" | "rows";
  table?: string;
  tablesDone: number;
  tablesTotal: number;
}

/** Drill-down backing for one table: which PK tuples landed in each bucket (capped). */
interface TableDiffDetail {
  added: string[][];
  changed: string[][];
  /** The columns only the worktree has, by name: SQL for whether a row has a value of its own in it (see {@link listNewColumns}). */
  newColumns: ReadonlyMap<string, string>;
  pkColumns: string[];
  ref: DataDiffTableRef;
  removed: string[][];
  sharedColumns: string[];
}

/** Keyed by {@link tableKey}. Stays in the main process — never crosses IPC. */
export type DataDiffDetail = Record<string, TableDiffDetail>;

export interface DataDiffResult {
  detail: DataDiffDetail;
  summary: DataDiff;
}

interface DataDiffOptions {
  /** Keyset page size override (tests exercise multi-batch pagination with a tiny value). */
  batchSize?: number;
  /** Compare this table only; the others are left out of the result. */
  only?: DataDiffTableRef;
  onProgress?: (progress: DataDiffProgress) => void;
  pkListCap?: number;
  rowDiffCap?: number;
  signal?: AbortSignal;
  /** Tables to leave out, besides those that {@link isBookkeepingTable} knows by their name. */
  without?: DataDiffTableRef[];
}

export type RowDiffBucket = "added" | "changed" | "removed";

/** One differing row, all values pre-rendered as text by the pinned session. */
export interface RowDiff {
  /** Non-PK values in base; null for the "added" bucket. */
  base: Record<string, string | null> | null;
  pk: Record<string, string>;
  /** Non-PK values in the worktree; null for the "removed" bucket. */
  worktree: Record<string, string | null> | null;
}

export interface DataDiffRowPage {
  /**
   * How many PK tuples this page was asked to resolve. Rows can vanish from the
   * live databases between compute and fetch, so `rows.length` may be smaller —
   * pagination must advance (and detect the end) by this count, not by rows.
   */
  pksInPage: number;
  rows: RowDiff[];
}

interface RowPageRequest {
  bucket: RowDiffBucket;
  /** Columns only the worktree has. */
  newColumns: string[];
  pkColumns: string[];
  /** The page's PK tuples (a slice of a {@link TableDiffDetail} bucket). */
  pks: string[][];
  ref: DataDiffTableRef;
  sharedColumns: string[];
}

// ---------------------------------------------------------------------------
// Pure helpers (unit-tested without a server)
// ---------------------------------------------------------------------------

/** Defensive double-quoting for catalog-sourced table/column names. */
export function quoteIdent(name: string): string {
  return `"${name.replaceAll('"', '""')}"`;
}

export function tableKey(ref: DataDiffTableRef): string {
  return JSON.stringify([ref.schema, ref.table]);
}

function qualifiedName(ref: DataDiffTableRef): string {
  return `${quoteIdent(ref.schema)}.${quoteIdent(ref.table)}`;
}

/** Columns present in both shapes, in the base shape's order (feeds the row hash). */
export function sharedColumns(baseColumns: string[], worktreeColumns: string[]): string[] {
  const inWorktree = new Set(worktreeColumns);

  return baseColumns.filter((column) => inWorktree.has(column));
}

/**
 * What a row is hashed from: its columns, and a hash for each JSON column.
 * The text of a row doubles every quote, which takes long for large JSON.
 */
const hashedValues = (columns: string[], json: string[]): string[] =>
  columns.map((column) => (json.includes(column) ? `md5(${quoteIdent(column)}::text)` : quoteIdent(column)));

/**
 * Exact row count + order-independent 64-bit content fingerprint of `values`
 * (SQL, see {@link hashedValues}); without any, only the count. Equal pairs
 * short-circuit the row diff. Probabilistic: a collision could only mask a diff
 * as "identical" — astronomically unlikely, acceptable for an inform-only surface.
 */
export function fingerprintSql(ref: DataDiffTableRef, values: string[]): string {
  if (values.length === 0) {
    return `SELECT count(*)::text AS n, '0' AS fp FROM ${qualifiedName(ref)}`;
  }

  const row = `ROW(${values.join(", ")})`;
  // Takes half the time of md5. Of the bytes, whatever the database's own collation makes equal.
  const fp = `coalesce(sum(hashtextextended(${row}::text COLLATE "C", 0)), 0)::text`;

  return `SELECT count(*)::text AS n, ${fp} AS fp FROM ${qualifiedName(ref)}`;
}

/**
 * One keyset page of `pk columns (as text) + hash of values`, ordered by PK. The cursor
 * parameters are the previous page's last PK texts; Postgres infers their types
 * from the columns, so text-format params compare in the column's native type.
 * The page is picked before its rows are hashed: Postgres may sort every row
 * that is left to find it, and would hash them all.
 */
export function keysetPageSql(ref: DataDiffTableRef, pkColumns: string[], values: string[], withCursor: boolean, limit: number): string {
  const select = pkColumns.map((column, i) => `${quoteIdent(column)}::text AS k${i}`).join(", ");
  const row = `ROW(${values.join(", ")})`;
  const pkList = pkColumns.map(quoteIdent).join(", ");
  const cursor = withCursor ? ` WHERE (${pkList}) > (${pkColumns.map((_, i) => `$${i + 1}`).join(", ")})` : "";
  const page = `SELECT * FROM ${qualifiedName(ref)}${cursor} ORDER BY ${pkList} LIMIT ${Math.floor(limit)}`;

  return `SELECT ${select}, md5(${row}::text) AS h FROM (${page}) AS page ORDER BY ${pkList}`;
}

const valueText = (column: string): string => `${quoteIdent(column)}::text`;

/**
 * Fetch the actual rows for a page of PK tuples — fully parameterized, no value interpolation.
 * `valueSql`: what to read of a value column, by default the value.
 */
export function rowPageSql(
  ref: DataDiffTableRef,
  pkColumns: string[],
  valueColumns: string[],
  tupleCount: number,
  valueSql: (column: string) => string = valueText
): string {
  const select = [
    ...pkColumns.map((column, i) => `${quoteIdent(column)}::text AS k${i}`),
    ...valueColumns.map((column, i) => `${valueSql(column)} AS v${i}`),
  ].join(", ");

  const pkList = pkColumns.map(quoteIdent).join(", ");
  let param = 0;
  const tuples = Array.from({ length: tupleCount }, () => `(${pkColumns.map(() => `$${++param}`).join(", ")})`).join(", ");

  return `SELECT ${select} FROM ${qualifiedName(ref)} WHERE (${pkList}) IN (${tuples}) ORDER BY ${pkList}`;
}

/** Bucket two PK→hash maps into added / changed / removed PK keys (insertion = PK order). */
function bucketRowHashes(
  base: Map<string, string>,
  worktree: Map<string, string>
): { added: string[]; changed: string[]; removed: string[] } {
  const added: string[] = [];
  const changed: string[] = [];
  const removed: string[] = [];

  for (const [key, hash] of worktree) {
    const baseHash = base.get(key);

    if (baseHash === undefined) {
      added.push(key);
    } else if (baseHash !== hash) {
      changed.push(key);
    }
  }

  for (const key of base.keys()) {
    if (!worktree.has(key)) {
      removed.push(key);
    }
  }

  return { added, changed, removed };
}

export function rollupTotals(tables: TableDataDiff[]): DataDiffTotals {
  const totals: DataDiffTotals = { addedRows: 0, baseRowsLost: 0, changedRows: 0, removedRows: 0, tablesDiffering: 0 };

  for (const table of tables) {
    if (table.status !== "identical") {
      totals.tablesDiffering += 1;
    }

    if (table.counts) {
      totals.addedRows += table.counts.added;
      totals.changedRows += table.counts.changed;
      totals.removedRows += table.counts.removed;
      totals.baseRowsLost += table.counts.removed;
    } else if (table.status === "dropped") {
      // A base-only table's every row is discarded by promote.
      totals.baseRowsLost += table.rowCount.base ?? 0;
    }
  }

  return totals;
}

// The shared one-line rendering of a DataDiff (dataDiffSummaryLine) lives in
// ./promote-presentation — the renderer-safe home for presentation helpers —
// so the sandboxed renderer never has to import this engine module at runtime.

// ---------------------------------------------------------------------------
// Engine
// ---------------------------------------------------------------------------

/**
 * Text renderings of `row(...)::text` depend on these GUCs, so both sessions pin
 * them — otherwise identical rows could hash differently across the two
 * connections. `extra_float_digits=3` makes float text round-trippable and
 * `bytea_output='hex'` normalizes bytea.
 */
const SESSION_GUCS = [
  "SET TimeZone = 'UTC'",
  "SET DateStyle = 'ISO, MDY'",
  "SET IntervalStyle = 'postgres'",
  "SET extra_float_digits = 3",
  "SET bytea_output = 'hex'",
];

/** `pg\_%` (escaped underscore) also covers pg_catalog, pg_toast, and pg_temp schemas. */
export const USER_SCHEMA = String.raw`n.nspname <> 'information_schema' AND n.nspname NOT LIKE 'pg\_%'`;
/** What counts as a table to compare; a partition is part of its table. */
export const USER_TABLE = `c.relkind IN ('r', 'p') AND NOT c.relispartition AND ${USER_SCHEMA}`;

const LIST_TABLES_SQL = [
  "SELECT n.nspname AS schema, c.relname AS name",
  "FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace",
  `WHERE ${USER_TABLE}`,
  "ORDER BY n.nspname, c.relname",
].join("\n");

// Columns and PK key-columns for ALL user tables in one pass per side (vs one
// round trip per table per side), grouped client-side by tableKey.
const LIST_ALL_COLUMNS_SQL = [
  "SELECT n.nspname AS schema, c.relname AS tbl, a.attname AS name",
  "FROM pg_attribute a",
  "JOIN pg_class c ON c.oid = a.attrelid",
  "JOIN pg_namespace n ON n.oid = c.relnamespace",
  `WHERE ${USER_TABLE}`,
  "  AND a.attnum > 0 AND NOT a.attisdropped",
  "ORDER BY n.nspname, c.relname, a.attnum",
].join("\n");

const LIST_ALL_JSON_COLUMNS_SQL = LIST_ALL_COLUMNS_SQL.replace(
  "ORDER BY",
  "  AND a.atttypid IN ('json'::regtype, 'jsonb'::regtype)\nORDER BY"
);

// Only the first indnkeyatts entries of indkey are KEY columns — the rest are
// PRIMARY KEY ... INCLUDE covering columns, which must not join the row identity
// (array_position over int2vector is 0-based, hence `<`).
const LIST_ALL_PKS_SQL = [
  "SELECT n.nspname AS schema, c.relname AS tbl, a.attname AS name",
  "FROM pg_index i",
  "JOIN pg_class c ON c.oid = i.indrelid",
  "JOIN pg_namespace n ON n.oid = c.relnamespace",
  "JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = ANY(i.indkey)",
  `WHERE i.indisprimary AND ${USER_TABLE}`,
  "  AND array_position(i.indkey, a.attnum) < i.indnkeyatts",
  "ORDER BY n.nspname, c.relname, array_position(i.indkey, a.attnum)",
].join("\n");

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw new CodedError(DATA_DIFF_CANCELLED, { code: "FAILED" });
  }
}

export async function pinSession(client: SqlClient): Promise<void> {
  // One multi-statement round trip (no params, so the simple query protocol
  // accepts it; every result is discarded anyway).
  await client.query(SESSION_GUCS.join("; "));
  // Postgres then looks every second whether this process is still there. Without it, the query that ctrl+c
  // leaves behind goes on to the end of its table. By itself, as Postgres 13 and some systems refuse it.
  await client.query("SET client_connection_check_interval = 1000").catch(() => undefined);
}

async function listTables(client: SqlClient): Promise<DataDiffTableRef[]> {
  const { rows } = await client.query<{ name: string; schema: string }>(LIST_TABLES_SQL);

  return rows.map((row) => ({ schema: row.schema, table: row.name })).filter((ref) => !isBookkeepingTable(ref));
}

/** One side's per-table name lists (columns or PK columns), keyed by {@link tableKey}. */
async function listAllNames(client: SqlClient, sql: string): Promise<Map<string, string[]>> {
  const { rows } = await client.query<{ name: string; schema: string; tbl: string }>(sql);
  const byTable = new Map<string, string[]>();

  for (const row of rows) {
    const key = tableKey({ schema: row.schema, table: row.tbl });
    const names = byTable.get(key);

    if (names) {
      names.push(row.name);
    } else {
      byTable.set(key, [row.name]);
    }
  }

  return byTable;
}

// Adding a column with a default leaves the rows that are there as they are: `attmissingval` is what they show in it.
// A partitioned table has it in its partitions, where one that was rewritten or came later has none.
// A generated column has no values of its own.
const LIST_NEW_COLUMNS_SQL = [
  "SELECT n.nspname AS schema, c.relname AS tbl, a.attname AS name,",
  // Of an array with one value, so without the comma.
  "  (SELECT CASE WHEN count(DISTINCT array_to_string(m.attmissingval, ',')) = 1 THEN",
  "    quote_literal(min(array_to_string(m.attmissingval, ','))) || '::' || format_type(a.atttypid, a.atttypmod) || '::text' END",
  "    FROM pg_attribute m WHERE m.attname = a.attname AND m.atthasmissing",
  "      AND (m.attrelid = c.oid OR m.attrelid IN (SELECT relid FROM pg_partition_tree(c.oid)))) AS given",
  "FROM pg_attribute a",
  "JOIN pg_class c ON c.oid = a.attrelid",
  "JOIN pg_namespace n ON n.oid = c.relnamespace",
  `WHERE ${USER_TABLE}`,
  "  AND a.attnum > 0 AND NOT a.attisdropped AND a.attgenerated = ''",
  "ORDER BY n.nspname, c.relname, a.attnum",
].join("\n");

/**
 * The columns in `newByTable`, each with SQL for whether a row has a value of its own in it: not null, and not what
 * the column's default gave every row when it was added. Without the second, a new `NOT NULL DEFAULT 0` makes every row
 * differ. Postgres forgets that value when it rewrites the table, and then they do.
 */
async function listNewColumns(client: SqlClient, newByTable: Map<string, string[]>): Promise<Map<string, Map<string, string>>> {
  const listed = new Map<string, Map<string, string>>();

  if (newByTable.size === 0) {
    return listed;
  }

  const { rows } = await client.query<{ given: string | null; name: string; schema: string; tbl: string }>(LIST_NEW_COLUMNS_SQL);

  for (const { given, name, schema, tbl } of rows) {
    const key = tableKey({ schema, table: tbl });

    if (newByTable.get(key)?.includes(name)) {
      // As text: json has no equality, and char(n) is given with its padding.
      const test = `${valueText(name)} IS DISTINCT FROM ${given ?? "NULL"}`;

      listed.set(key, (listed.get(key) ?? new Map<string, string>()).set(name, test));
    }
  }

  return listed;
}

/** Whether rows can be matched by these primary keys of the two sides. */
export const sameKey = (basePk: string[], worktreePk: string[]): boolean =>
  basePk.length > 0 && basePk.length === worktreePk.length && basePk.every((column, i) => column === worktreePk[i]);

/** Every table's columns and primary key columns, by {@link tableKey}. */
export async function listShapes(client: SqlClient): Promise<{ columnsByTable: Map<string, string[]>; pkByTable: Map<string, string[]> }> {
  const columnsByTable = await listAllNames(client, LIST_ALL_COLUMNS_SQL);
  const pkByTable = await listAllNames(client, LIST_ALL_PKS_SQL);

  return { columnsByTable, pkByTable };
}

async function fingerprint(client: SqlClient, ref: DataDiffTableRef, values: string[]): Promise<{ count: number; fp: string }> {
  const [{ fp, n }] = (await client.query<{ fp: string; n: string }>(fingerprintSql(ref, values))).rows;

  return { count: Number(n), fp };
}

/** Scan one side's PK texts + row hashes into a map (insertion order = PK order). */
async function scanRowHashes(
  client: SqlClient,
  ref: DataDiffTableRef,
  pkColumns: string[],
  values: string[],
  batchSize: number,
  signal?: AbortSignal
): Promise<Map<string, string>> {
  const hashes = new Map<string, string>();
  let cursor: string[] | null = null;

  for (;;) {
    throwIfAborted(signal);
    const sql = keysetPageSql(ref, pkColumns, values, cursor !== null, batchSize);
    const { rows } = await client.query<Record<string, string>>(sql, cursor ?? undefined);

    for (const row of rows) {
      const pk: string[] = pkColumns.map((_, i) => row[`k${i}`]);

      hashes.set(JSON.stringify(pk), row.h);
      cursor = pk;
    }

    if (rows.length < batchSize) {
      return hashes;
    }
  }
}

function cap(keys: string[], limit: number): string[][] {
  // oxlint-disable-next-line branchkit/no-json-cast -- our own query made it
  return keys.slice(0, limit).map((key) => JSON.parse(key) as string[]);
}

function sortTables(tables: TableDataDiff[]): TableDataDiff[] {
  const byName = (a: TableDataDiff, b: TableDataDiff) => a.ref.schema.localeCompare(b.ref.schema) || a.ref.table.localeCompare(b.ref.table);

  return [
    ...tables.filter((table) => table.status !== "identical").sort(byName),
    ...tables.filter((table) => table.status === "identical").sort(byName),
  ];
}

/**
 * Compute the full diff of `worktreeDb` against `baseDb`. Holds one session per
 * database for the whole run. Aborting via `opts.signal` throws
 * {@link DATA_DIFF_CANCELLED} between tables and between keyset pages.
 */
export async function computeDataDiff(
  connector: PgConnector,
  baseDb: string,
  worktreeDb: string,
  opts: DataDiffOptions = {}
): Promise<DataDiffResult> {
  assertSafeIdentifier("baseDbName", baseDb);
  assertSafeIdentifier("worktreeDbName", worktreeDb);
  const batchSize = opts.batchSize ?? KEYSET_BATCH_SIZE;
  const rowDiffCap = opts.rowDiffCap ?? ROW_DIFF_CAP;
  const pkListCap = opts.pkListCap ?? PK_LIST_CAP;
  const without = new Set(opts.without?.map(tableKey));

  return connector.withClient(baseDb, (base) =>
    connector.withClient(worktreeDb, async (worktree) => {
      await Promise.all([pinSession(base), pinSession(worktree)]);

      opts.onProgress?.({ phase: "enumerate", tablesDone: 0, tablesTotal: 0 });

      // 4 round trips per side, sequential within a side (concurrent query() on one
      // client leans on pg's implicit queue, deprecated for pg@9), sides in parallel.
      const enumerateSide = async (client: SqlClient) => {
        const tables = (await listTables(client)).filter(
          (ref) => !without.has(tableKey(ref)) && (opts.only === undefined || tableKey(ref) === tableKey(opts.only))
        );

        return { ...(await listShapes(client)), jsonByTable: await listAllNames(client, LIST_ALL_JSON_COLUMNS_SQL), tables };
      };

      const [
        { columnsByTable: baseColumnsByTable, jsonByTable: baseJsonByTable, pkByTable: basePkByTable, tables: baseTables },
        { columnsByTable: worktreeColumnsByTable, jsonByTable: worktreeJsonByTable, pkByTable: worktreePkByTable, tables: worktreeTables },
      ] = await Promise.all([enumerateSide(base), enumerateSide(worktree)]);

      const baseKeys = new Set(baseTables.map(tableKey));
      const worktreeKeys = new Set(worktreeTables.map(tableKey));
      const commonTables = baseTables.filter((ref) => worktreeKeys.has(tableKey(ref)));
      const newTables = worktreeTables.filter((ref) => !baseKeys.has(tableKey(ref)));
      const droppedTables = baseTables.filter((ref) => !worktreeKeys.has(tableKey(ref)));
      const tablesTotal = commonTables.length + newTables.length + droppedTables.length;
      let tablesDone = 0;

      const onlyIn = (columns: string[], other: string[]): string[] => columns.filter((column) => !other.includes(column));

      const newByTable = new Map(
        commonTables
          .map((ref) => tableKey(ref))
          .map((key): [string, string[]] => [key, onlyIn(worktreeColumnsByTable.get(key) ?? [], baseColumnsByTable.get(key) ?? [])])
          .filter(([, columns]) => columns.length > 0)
      );

      const newColumnsByTable = await listNewColumns(worktree, newByTable);

      const tables: TableDataDiff[] = [];
      const detail: DataDiffDetail = {};

      // Tables that exist on only one side: exact count on that side, no row diff.
      for (const { refs, side } of [
        { refs: newTables, side: "new" as const },
        { refs: droppedTables, side: "dropped" as const },
      ]) {
        for (const ref of refs) {
          throwIfAborted(opts.signal);
          opts.onProgress?.({ phase: "fingerprint", table: ref.table, tablesDone, tablesTotal });
          const { count } = await fingerprint(side === "new" ? worktree : base, ref, []);

          tables.push({
            columnsOnlyInBase: [],
            columnsOnlyInWorktree: [],
            counts: side === "new" ? { added: count, changed: 0, removed: 0 } : null,
            mode: "counts-only",
            pk: null,
            ref,
            rowCount: side === "new" ? { base: null, worktree: count } : { base: count, worktree: null },
            status: side,
            truncated: false,
          });

          tablesDone += 1;
        }
      }

      for (const ref of commonTables) {
        throwIfAborted(opts.signal);
        opts.onProgress?.({ phase: "fingerprint", table: ref.table, tablesDone, tablesTotal });

        const key = tableKey(ref);
        const baseColumns = baseColumnsByTable.get(key) ?? [];
        const worktreeColumns = worktreeColumnsByTable.get(key) ?? [];
        const basePk = basePkByTable.get(key) ?? [];
        const worktreePk = worktreePkByTable.get(key) ?? [];
        const shared = sharedColumns(baseColumns, worktreeColumns);
        const columnsOnlyInBase = onlyIn(baseColumns, worktreeColumns);
        const columnsOnlyInWorktree = newByTable.get(key) ?? [];
        const newColumns = newColumnsByTable.get(key) ?? new Map<string, string>();

        // JSON on one side is enough: both have to be hashed the same way.
        const json = [baseJsonByTable, worktreeJsonByTable].flatMap((byTable) => byTable.get(key) ?? []);
        const values = hashedValues(shared, json);
        // A row that has a value in a new column hashes to something else than base's; any other row hashes to the same.
        const hasNewValue = `CASE WHEN ${[...newColumns.values()].join(" OR ")} THEN true END`;

        const [baseValues, worktreeValues] =
          newColumns.size === 0
            ? [values, values]
            : [
                [...values, "NULL"],
                [...values, hasNewValue],
              ];

        // Hashing a table can take a minute, and another number of rows already says that it differs.
        let [baseFp, worktreeFp] = await Promise.all([fingerprint(base, ref, []), fingerprint(worktree, ref, [])]);

        if (shared.length > 0 && baseFp.count === worktreeFp.count) {
          [baseFp, worktreeFp] = await Promise.all([fingerprint(base, ref, baseValues), fingerprint(worktree, ref, worktreeValues)]);
        }

        const rowCount = { base: baseFp.count, worktree: worktreeFp.count };
        // With zero shared columns the fingerprint degrades to a bare count, so
        // equality proves nothing about content — never report "identical" from it.
        const identical = shared.length > 0 && baseFp.count === worktreeFp.count && baseFp.fp === worktreeFp.fp;

        const pkUsable = sameKey(basePk, worktreePk);

        const common: TableDataDiff = {
          columnsOnlyInBase,
          columnsOnlyInWorktree,
          counts: null,
          mode: "counts-only",
          pk: pkUsable ? basePk : null,
          ref,
          rowCount,
          status: identical ? "identical" : "differs",
          truncated: false,
        };

        if (!identical && pkUsable && shared.length > 0) {
          if (baseFp.count > rowDiffCap || worktreeFp.count > rowDiffCap) {
            common.mode = "too-large";
          } else {
            opts.onProgress?.({ phase: "rows", table: ref.table, tablesDone, tablesTotal });

            // Two independent sessions, so both sides scan concurrently.
            const [baseHashes, worktreeHashes] = await Promise.all([
              scanRowHashes(base, ref, basePk, baseValues, batchSize, opts.signal),
              scanRowHashes(worktree, ref, basePk, worktreeValues, batchSize, opts.signal),
            ]);

            const buckets = bucketRowHashes(baseHashes, worktreeHashes);

            common.mode = "rows";
            common.counts = { added: buckets.added.length, changed: buckets.changed.length, removed: buckets.removed.length };
            common.truncated = buckets.added.length > pkListCap || buckets.changed.length > pkListCap || buckets.removed.length > pkListCap;

            detail[tableKey(ref)] = {
              added: cap(buckets.added, pkListCap),
              changed: cap(buckets.changed, pkListCap),
              newColumns,
              pkColumns: basePk,
              ref,
              removed: cap(buckets.removed, pkListCap),
              sharedColumns: shared,
            };
          }
        }

        tables.push(common);
        tablesDone += 1;
      }

      const sorted = sortTables(tables);

      return {
        detail,
        summary: { computedAt: new Date().toISOString(), tables: sorted, totals: rollupTotals(sorted) },
      };
    })
  );
}

type RowsByKey = Map<string, Record<string, string | null>>;

/** The `valueColumns` of the rows with one of `pks`, by {@link JSON.stringify} of the key. `valueSql`: as in {@link rowPageSql}. The session has to be pinned. */
export async function rowsByKey(
  client: SqlClient,
  ref: DataDiffTableRef,
  pkColumns: string[],
  valueColumns: string[],
  pks: string[][],
  valueSql?: (column: string) => string
): Promise<RowsByKey> {
  const sql = rowPageSql(ref, pkColumns, valueColumns, pks.length, valueSql);
  const { rows } = await client.query<Record<string, string | null>>(sql, pks.flat());
  const byPk: RowsByKey = new Map();

  for (const row of rows) {
    const pk = pkColumns.map((_, i) => String(row[`k${i}`]));

    byPk.set(JSON.stringify(pk), Object.fromEntries(valueColumns.map((column, i) => [column, row[`v${i}`]])));
  }

  return byPk;
}

/** A primary key by the names of its columns. */
export const namedKey = (pkColumns: string[], pk: string[]): Record<string, string> =>
  Object.fromEntries(pkColumns.map((column, i) => [column, pk[i]]));

/** The rows with one of `pks` as each side has them; a side that is null was not read. */
export function pairRows(pkColumns: string[], pks: string[][], baseRows: RowsByKey | null, worktreeRows: RowsByKey | null): RowDiff[] {
  return pks.flatMap((pk) => {
    const key = JSON.stringify(pk);
    const base = baseRows?.get(key) ?? null;
    const worktree = worktreeRows?.get(key) ?? null;

    // A row can vanish between compute and fetch (the DBs are live) — skip it. One of the two gone: no longer a changed row.
    return (baseRows && !base) || (worktreeRows && !worktree) ? [] : [{ base, pk: namedKey(pkColumns, pk), worktree }];
  });
}

/**
 * Fetch the actual rows behind one drill-down page. `added` reads the worktree,
 * `removed` reads base, `changed` reads both and matches by PK. Values arrive
 * pre-rendered as text by the same pinned session the hashes used.
 */
export async function fetchRowDiffPage(
  connector: PgConnector,
  baseDb: string,
  worktreeDb: string,
  request: RowPageRequest
): Promise<DataDiffRowPage> {
  assertSafeIdentifier("baseDbName", baseDb);
  assertSafeIdentifier("worktreeDbName", worktreeDb);
  const { bucket, pkColumns, pks, ref } = request;

  if (pks.length === 0) {
    return { pksInPage: 0, rows: [] };
  }

  const valueColumns = request.sharedColumns.filter((column) => !pkColumns.includes(column));

  const fetchSide = (database: string, columns: string[]): Promise<RowsByKey> =>
    connector.withClient(database, async (client) => {
      await pinSession(client);

      return rowsByKey(client, ref, pkColumns, columns, pks);
    });

  const [baseRows, worktreeRows] = await Promise.all([
    bucket === "added" ? null : fetchSide(baseDb, valueColumns),
    bucket === "removed" ? null : fetchSide(worktreeDb, [...valueColumns, ...request.newColumns]),
  ]);

  return { pksInPage: pks.length, rows: pairRows(pkColumns, pks, baseRows, worktreeRows) };
}
