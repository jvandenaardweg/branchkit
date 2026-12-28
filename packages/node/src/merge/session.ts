/** The connections of a merge, and the SQL that all of its parts write. */
import { Client, type QueryResultRow } from "pg";

import { clientConfigFor } from "../pg-client";
import { SETTINGS_SQL } from "../snapshot-sync";
import type { KeyColumn, Table } from "./catalog";

/** Runs `fn` with a connection to each of `databases`, on which a value reads the same everywhere. */
export async function withClients<T>(connectionString: string, databases: string[], fn: (...clients: Client[]) => Promise<T>): Promise<T> {
  const clients = databases.map((database) => new Client(clientConfigFor(connectionString, database)));

  try {
    for (const client of clients) {
      // The query that runs into a lost connection reports it; an idle one must not crash the process.
      client.on("error", () => {});
      await client.connect();
      await client.query(SETTINGS_SQL);
      // As in core's `pinSession`: ctrl+c then ends what runs here too.
      await client.query("SET client_connection_check_interval = 1000").catch(() => {});
    }

    return await fn(...clients);
  } finally {
    // This also undoes what was not committed.
    await Promise.all(clients.map((client) => client.end()));
  }
}

export async function queryRows<R extends QueryResultRow>(client: Client, sql: string, values?: unknown[]): Promise<R[]> {
  return (await client.query<R>(sql, values)).rows;
}

const asText = (value: string): string => `((${value})::text COLLATE "C")`;

/** Two values are the same when they read the same, NULLs too. Not every type has an equality, and `=` finds 1.0 and 1.00 the same. */
export const sameValue = (a: string, b: string): string => `${asText(a)} IS NOT DISTINCT FROM ${asText(b)}`;

/** `a, b, c`, or `t.a, t.b, t.c`. */
export const columnList = (columns: string[], alias?: string): string =>
  columns.map((column) => (alias === undefined ? column : `${alias}.${column}`)).join(", ");

/** The row `alias` as text: two rows are the same when this is. */
export const rowText = (alias: string, { compared }: Table): string => `(ROW(${columnList(compared, alias)})::text COLLATE "C")`;

export const sameKey = (a: string, b: string, key: KeyColumn[]): string =>
  key
    .map(({ equals, name, nullsEqual }) => {
      const same = `${a}.${name} ${equals} ${b}.${name}`;

      return nullsEqual ? `(${same} OR (${a}.${name} IS NULL AND ${b}.${name} IS NULL))` : same;
    })
    .join(" AND ");

/** Whether `a` and `b` are the same row, maybe with other values. Without a key a row is its whole content. */
export const sameRow = (a: string, b: string, table: Table): string =>
  table.key.length > 0 ? sameKey(a, b, table.key) : `${rowText(a, table)} = ${rowText(b, table)}`;

/** Whether `rows` has the row `alias` of `table`, maybe with other values. */
export const hasRow = (rows: string, alias: string, table: Table): string =>
  `EXISTS (SELECT FROM ${rows} x WHERE ${sameRow("x", alias, table)})`;

/** Every `content` in `rows`, and how many `rows` have it. */
export const contentCounts = (rows: string, table: Table): string =>
  `(SELECT ${rowText("t", table)} AS content, count(*) AS rows FROM ${rows} t GROUP BY 1)`;

/** Whether `value` is one of `numbers`. For `= ANY` of a long list, Postgres 13 goes through all of it for every row. */
export const isOneOf = (value: string, numbers = "$1"): string => `${value} IN (SELECT unnest(${numbers}::bigint[]))`;

/** What tells the row `alias` apart, as a text array. */
export const rowKey = (alias: string, table: Table): string =>
  table.key.length > 0
    ? `ARRAY[${table.key.map(({ name }) => `${alias}.${name}::text`).join(", ")}]`
    : `ARRAY[${rowText(alias, table)}::text]`;

/** The row `alias` as one number, to know it by later. What `rowKey` gives can be too long for an index. */
export const rowHash = (alias: string, table: Table): string => hashOf(rowKey(alias, table));

export const hashOf = (value: string): string => `hashtextextended((${value})::text, 0)`;

export const rowOrder = (alias: string, table: Table): string =>
  table.key.length > 0 ? table.key.map(({ name }) => `${alias}.${name}`).join(", ") : rowText(alias, table);
