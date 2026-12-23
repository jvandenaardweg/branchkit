/** Everything of a merge that stays: the rows in the target, the start moved along with the source, and what an undo needs. */
import { dbCommentSql, type DbMeta, parseDbMeta } from "@branchkit/core/db-meta";
import { RefusalError } from "@branchkit/core/errors";
import type { Client } from "pg";

import { copyRows, queryRow } from "../snapshot-sync";
import type { Catalog, Table } from "./catalog";
import { type Change, createRows } from "./changes";
import { columnList, queryRows, rowText, sameKey, sameRow, withClients } from "./session";
import type { RowId } from "./state";

/** How long one try to lock the tables may take. An app that waits for us a second longer can be seen as a deadlock, and lose. */
const LOCK_TRY_MS = 500;
const LOCK_TRIES = 10;

/**
 * Locks the tables of `changes`, and those a foreign key links to one of them, against writes until the
 * transaction ends. Reading goes on. All of them or none, so nothing waits for a lock while it holds another.
 */
export async function lockTables(target: Client, { foreignKeys, tables }: Catalog, changes: Map<string, unknown>): Promise<void> {
  const near = new Set(changes.keys());
  for (const { child, parent } of foreignKeys) {
    if (changes.has(child) || changes.has(parent)) {
      near.add(child).add(parent);
    }
  }
  const names = [...near].map((name) => (tables.get(name) as Table).from);
  await target.query(`SET LOCAL statement_timeout = ${LOCK_TRY_MS}`);
  await target.query("SAVEPOINT locks");
  for (let attempt = 1; ; attempt++) {
    try {
      await target.query(`LOCK TABLE ${names.join(", ")} IN SHARE ROW EXCLUSIVE MODE`);
      break;
    } catch (error) {
      // 57014: the time ran out; 55P03: the session has a shorter lock_timeout; 40P01: an app waits for us as well.
      if (!["40P01", "55P03", "57014"].includes(String((error as { code?: unknown }).code))) {
        throw error;
      }
      if (attempt === LOCK_TRIES) {
        throw new Error("the tables to write to stay in use by another transaction. Try again when it is done", { cause: error });
      }
      await target.query("ROLLBACK TO SAVEPOINT locks");
    }
  }
  await target.query("SET LOCAL statement_timeout = 0");
}

/**
 * Takes the rows of `gone` out of `table` and puts those of `added` in, triggers and foreign keys
 * kept quiet. An updated row is in both: written in place, two rows could not swap a unique value.
 */
export async function replaceRows(client: Client, table: Table, gone: string[], added: string): Promise<{ added: number; gone: number }> {
  const columns = columnList(table.columns);
  const isGone = gone.map((rows) => `EXISTS (SELECT FROM ${rows} g WHERE ${sameRow("g", "t", table)})`).join(" OR ");
  const deleted = await client.query(`DELETE FROM ${table.from} t WHERE ${isGone}`);
  const inserted = await client.query(`INSERT INTO ${table.name} (${columns}) OVERRIDING SYSTEM VALUE SELECT ${columns} FROM ${added}`);
  return { added: Number(inserted.rowCount), gone: Number(deleted.rowCount) };
}

/** Writes `gone` and `added` to the target. */
export async function writeRows(target: Client, { added, gone, table }: Change): Promise<void> {
  const planned = await queryRow<{ added: number; gone: number }>(
    target,
    `SELECT (SELECT count(*)::float8 FROM ${gone}) AS gone, (SELECT count(*)::float8 FROM ${added}) AS added`
  );
  const written = await replaceRows(target, table, [gone], added);
  if (written.gone !== planned.gone || written.added !== planned.added) {
    throw new Error(
      `${table.label}: took out ${written.gone} rows and put in ${written.added}, instead of ${planned.gone} and ${planned.added}. Nothing was changed`
    );
  }
}

/** The numbers of the rows that the source deleted and the target keeps. Should one come back, it is still the same row. */
export async function keptIds(target: Client, { after, before, gone, table }: Change): Promise<RowId[]> {
  if (table.counted === null || table.key.length === 0) {
    return [];
  }
  const { column } = table.counted;
  const has = (rows: string): string => `EXISTS (SELECT FROM ${rows} o WHERE ${sameKey("o", "b", table.key)})`;
  const rows = await queryRows<{ id: string }>(
    target,
    `SELECT b.${column}::text AS id FROM ${before} b WHERE b.${column} IS NOT NULL AND NOT ${has(after)} AND ${has(table.from)} AND NOT ${has(gone)}`
  );
  return rows.map(({ id }) => ({ id, table: table.name }));
}

/**
 * Whether the target, once written, still has a row as the start had it, which the source changed. The start moves on
 * to the source's version, so that row then differs from it, while nothing says that it was written since.
 */
export async function keepsOldRows(target: Client, { after, before, table }: Change): Promise<boolean> {
  const content = (alias: string): string => rowText(alias, table);
  const contents = (rows: string): string => `(SELECT ${content("t")} AS content, count(*) AS rows FROM ${rows} t GROUP BY 1)`;
  const { some } = await queryRow<{ some: boolean }>(
    target,
    table.key.length > 0
      ? `SELECT EXISTS (SELECT FROM ${before} b JOIN ${table.from} t ON ${sameKey("t", "b", table.key)} WHERE ${content("t")} = ${content("b")}) AS some`
      : `SELECT EXISTS (SELECT FROM ${contents(before)} b JOIN ${contents(table.from)} t USING (content) LEFT JOIN ${contents(after)} a USING (content)
          WHERE least(b.rows, t.rows) > coalesce(a.rows, 0)) AS some`
  );
  return some;
}

/** Whether {@link moveStart} would change anything: not when the source only has rows that stay behind. */
export async function movesStart(target: Client, changes: Iterable<Change>): Promise<boolean> {
  for (const { after, before, table } of changes) {
    const contents = (rows: string): string => `SELECT ${rowText("t", table)} FROM ${rows} t`;
    const { some } = await queryRow<{ some: boolean }>(
      target,
      `SELECT EXISTS (${contents(before)} EXCEPT ALL ${contents(after)}) OR EXISTS (${contents(after)} EXCEPT ALL ${contents(before)}) AS some`
    );
    if (some) {
      return true;
    }
  }
  return false;
}

/** Moves the start on to what the source is now, inside a transaction of it that the caller commits. */
export async function moveStart(start: Client, target: Client, changes: Iterable<Change>): Promise<void> {
  let number = 0;
  for (const { after, before, table } of changes) {
    const [old, now] = [`pg_temp.old_${number}`, `pg_temp.now_${number}`];
    await createRows(start, table, [old, now]);
    await copyTable(target, before, start, old, table);
    await copyTable(target, after, start, now, table);
    try {
      await replaceRows(start, table, [old], now);
    } catch (error) {
      const { code, constraint, detail } = error as { code?: string; constraint?: string; detail?: string };
      const reason = {
        "23505": `a row of ${table.label} took over a value that has to be unique, from a row that can't give it up: what that one points at now stays behind. ${detail}`,
        "23514": `a row of ${table.label} breaks ${constraint} without what it points at, which stays behind.`,
      }[String(code)];
      if (reason === undefined) {
        throw error;
      }
      throw new RefusalError(`${reason} --skip ${table.label} leaves the table alone`, { cause: error });
    }
    number += 1;
  }
}

/** Copies the columns of `table` from `rows` to `copy`, two tables that have them. */
export async function copyTable(from: Client, rows: string, to: Client, copy: string, { columns }: Table): Promise<void> {
  await copyRows(from, `SELECT ${columnList(columns)} FROM ${rows}`, to, `${copy} (${columnList(columns)})`);
  await to.query(`ANALYZE ${copy}`);
}

/** Refuses, before anything slow or any copy is made, to merge as a user who can't. */
export const assertCanMerge = (connectionString: string, database: string): Promise<void> =>
  withClients(connectionString, [database], keepQuiet);

/** From here on, `clients` write with triggers and foreign keys kept quiet: the source has done their work already. */
export async function keepQuiet(...clients: Client[]): Promise<void> {
  try {
    for (const client of clients) {
      await client.query("SET session_replication_role = replica");
      // After this long, Postgres has an autovacuum give way to who waits for it. Its default is longer than one try to lock.
      await client.query(`SET deadlock_timeout = ${LOCK_TRY_MS / 5}`);
    }
  } catch (error) {
    throw new RefusalError("a merge writes with triggers and foreign keys switched off, which only a superuser may do", { cause: error });
  }
}

/** What the comment of the client's own database says; null when it isn't branchkit's, which is then left alone. */
export async function readNotes(client: Client): Promise<DbMeta | null> {
  const { comment } = await queryRow<{ comment: string | null }>(
    client,
    "SELECT shobj_description(oid, 'pg_database') AS comment FROM pg_database WHERE datname = current_database()"
  );
  return comment === null || comment.startsWith("{") ? parseDbMeta(comment) : null;
}

/** Notes on the target, in the transaction that writes to it, what was merged into it last; `null` forgets it. */
export async function noteMerge(target: Client, database: string, note: { mergedAt: string; mergedFrom: string } | null): Promise<void> {
  const meta = await readNotes(target);
  if (meta !== null) {
    await target.query(dbCommentSql(database, { ...meta, mergedAt: note?.mergedAt, mergedFrom: note?.mergedFrom }));
  }
}
