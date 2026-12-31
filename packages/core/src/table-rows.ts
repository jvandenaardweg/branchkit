/**
 * The rows behind {@link computeDataDiff}'s counts: which rows of a table differ and in which columns,
 * and one row as each side has it.
 */
import {
  type DataDiffDetail,
  type DataDiffTableRef,
  keysetPageSql,
  listShapes,
  namedKey,
  pairRows,
  pinSession,
  quoteIdent,
  type RowDiff,
  type RowDiffBucket,
  rowsByKey,
  sameKey,
  type TableDataDiff,
  tableKey,
} from "./data-diff";
import type { PgConnector, SqlClient } from "./pg-ports";
import { assertSafeIdentifier } from "./worktree-naming";

/** A row that differs, without its values. */
export interface DifferingRow {
  change: RowDiffBucket;
  /** The columns with another value; empty for a row that only one side has. */
  columns: string[];
  pk: Record<string, string>;
}

/** Changed rows compared at once. */
const PAGE_SIZE = 100;

const withBoth = <T>(
  connector: PgConnector,
  baseDb: string,
  worktreeDb: string,
  fn: (base: SqlClient, worktree: SqlClient) => Promise<T>
): Promise<T> => {
  assertSafeIdentifier("baseDbName", baseDb);
  assertSafeIdentifier("worktreeDbName", worktreeDb);

  return connector.withClient(baseDb, (base) =>
    connector.withClient(worktreeDb, async (worktree) => {
      await Promise.all([pinSession(base), pinSession(worktree)]);

      return fn(base, worktree);
    })
  );
};

/** The keys of the first `limit` rows of a table; none when it has no primary key to tell them by. */
async function firstKeys(client: SqlClient, ref: DataDiffTableRef, limit: number): Promise<Array<Record<string, string>>> {
  const pkColumns = (await listShapes(client)).pkByTable.get(tableKey(ref)) ?? [];

  if (pkColumns.length === 0) {
    return [];
  }

  const { rows } = await client.query<Record<string, string>>(keysetPageSql(ref, pkColumns, [], false, limit));

  return rows.map((row) => Object.fromEntries(pkColumns.map((column, i) => [column, row[`k${i}`]])));
}

/**
 * The rows that differ in one table of {@link computeDataDiff}'s result: the changed ones, then the ones only the
 * worktree has, then the ones only the base has, up to `limit` of each. None when its rows can't be matched.
 */
export function listDifferingRows(
  connector: PgConnector,
  baseDb: string,
  worktreeDb: string,
  { ref, status }: TableDataDiff,
  { detail, limit }: { detail: DataDiffDetail; limit: number }
): Promise<DifferingRow[]> {
  return withBoth(connector, baseDb, worktreeDb, async (base, worktree) => {
    const keys = detail[tableKey(ref)];

    if (keys === undefined) {
      if (status !== "new" && status !== "dropped") {
        return [];
      }

      const pks = await firstKeys(status === "new" ? worktree : base, ref, limit);

      return pks.map((pk) => ({ change: status === "new" ? "added" : "removed", columns: [], pk }));
    }

    const { newColumns, pkColumns } = keys;
    const values = keys.sharedColumns.filter((column) => !pkColumns.includes(column));
    const columns = [...values, ...newColumns.keys()];

    // Enough to compare: a hash of a value, and of one in a new column only whether it is the row's own.
    const comparable = (column: string): string =>
      newColumns.has(column) ? `CASE WHEN ${newColumns.get(column)} THEN 'own' END` : `md5(${quoteIdent(column)}::text)`;

    const rows: DifferingRow[] = [];
    const changed = keys.changed.slice(0, limit);

    for (let from = 0; from < changed.length; from += PAGE_SIZE) {
      const page = changed.slice(from, from + PAGE_SIZE);

      const [before, after] = await Promise.all([
        rowsByKey(base, ref, pkColumns, values, page, comparable),
        rowsByKey(worktree, ref, pkColumns, columns, page, comparable),
      ]);

      for (const { base: old, pk, worktree: now } of pairRows(pkColumns, page, before, after)) {
        rows.push({ change: "changed", columns: columns.filter((column) => (old?.[column] ?? null) !== (now?.[column] ?? null)), pk });
      }
    }

    const oneSided = (change: "added" | "removed"): DifferingRow[] =>
      keys[change].slice(0, limit).map((pk) => ({ change, columns: [], pk: namedKey(pkColumns, pk) }));

    return [...rows, ...oneSided("added"), ...oneSided("removed")];
  });
}

/** Postgres' error class for a value that is not one of the column's type. */
const isInvalidValue = (error: unknown): boolean => String((error as { code?: unknown }).code).startsWith("22");

/**
 * One row as each side has it, with every column that side has: null for a side without it, and `row` null when neither
 * has it. `pkColumns` is empty when the table has no primary key, or not the same one on both sides.
 */
export function readRow(
  connector: PgConnector,
  baseDb: string,
  worktreeDb: string,
  ref: DataDiffTableRef,
  pk: string[]
): Promise<{ pkColumns: string[]; row: RowDiff | null }> {
  return withBoth(connector, baseDb, worktreeDb, async (base, worktree) => {
    const key = tableKey(ref);
    const shapes = await Promise.all([base, worktree].map(listShapes));

    // Of the sides that have the table: its key, when it is the same one.
    const [first = [], second = first] = shapes
      .filter(({ columnsByTable }) => columnsByTable.has(key))
      .map(({ pkByTable }) => pkByTable.get(key) ?? []);

    const pkColumns = sameKey(first, second) ? first : [];

    if (pkColumns.length === 0 || pkColumns.length !== pk.length) {
      return { pkColumns, row: null };
    }

    const [old, now] = await Promise.all(
      [base, worktree].map(async (client, side) => {
        const columns = shapes[side].columnsByTable.get(key);

        if (columns === undefined) {
          return;
        }

        const values = columns.filter((column) => !pkColumns.includes(column));

        const found = await rowsByKey(client, ref, pkColumns, values, [pk]).catch((error: unknown) => {
          if (isInvalidValue(error)) {
            return new Map<string, Record<string, string | null>>();
          }

          throw error;
        });

        return [...found][0];
      })
    );

    const found = now ?? old;

    return {
      pkColumns,
      // The key as Postgres writes it: `042` finds row 42.
      // oxlint-disable-next-line branchkit/no-json-cast -- our own query made it
      row: found ? { base: old?.[1] ?? null, pk: namedKey(pkColumns, JSON.parse(found[0]) as string[]), worktree: now?.[1] ?? null } : null,
    };
  });
}
