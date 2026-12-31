/** Writes to the target: the locks, the rows, and the note of what was merged into it. */
import { dbCommentSql, type DbMeta, kindOf, parseDbMeta } from "@branchkit/core/db-meta";
import { CodedError, RefusalError } from "@branchkit/core/errors";
import type { Client } from "pg";

import { copyRows, queryRow } from "../snapshot-sync";
import type { Catalog, Table } from "./catalog";
import type { Change } from "./changes";
import { columnList, contentCounts, hasRow, queryRows, rowText, sameKey, withClients } from "./session";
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

  if (near.size === 0) {
    return; // Undoing a merge that only settled conflicts writes to no table.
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
        throw new CodedError("the tables to write to stay in use by another transaction. Try again when it is done", {
          cause: error,
          code: "IN_USE",
        });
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
  let deleted = 0;

  // One at a time, so that Postgres can match all rows at once. With an OR it looks for each row on its own.
  for (const rows of gone) {
    deleted += Number((await client.query(`DELETE FROM ${table.from} t WHERE ${hasRow(rows, "t", table)}`)).rowCount);
  }

  const inserted = await client.query(`INSERT INTO ${table.name} (${columns}) OVERRIDING SYSTEM VALUE SELECT ${columns} FROM ${added}`);

  return { added: Number(inserted.rowCount), gone: deleted };
}

export async function writeRows(target: Client, { added, gone, table }: Change): Promise<void> {
  const planned = await queryRow<{ added: number; gone: number }>(
    target,
    `SELECT (SELECT count(*)::float8 FROM ${gone}) AS gone, (SELECT count(*)::float8 FROM ${added}) AS added`
  );

  const written = await replaceRows(target, table, [gone], added);

  if (written.gone !== planned.gone || written.added !== planned.added) {
    throw new CodedError(
      `${table.label}: took out ${written.gone} rows and put in ${written.added}, instead of ${planned.gone} and ${planned.added}. Nothing was changed`,
      { code: "MERGE_FAILED" }
    );
  }
}

/** SQLSTATEs of a rule that a row breaks: a unique index on an expression or a part of the rows, an exclusion constraint, a CHECK, NOT NULL. */
const BROKEN_RULE = new Set(["23502", "23505", "23514", "23P01"]);

/** The rule of a table that a write broke. `rows`: which ones, where the error says so. Null for any other error. */
export function brokenRule(error: unknown): { name: string; rows: string; table: string } | null {
  const { code, column, constraint, detail, table } = error as Partial<
    Record<"code" | "column" | "constraint" | "detail" | "table", string>
  >;

  if (code === undefined || !BROKEN_RULE.has(code)) {
    return null;
  }

  return {
    name: constraint ?? (column === undefined ? "the ranges of its partitions" : `the rule that ${column} is not empty`),
    // For the other two it is the whole row, with everything in it.
    rows: code === "23505" || code === "23P01" ? String(detail) : "",
    table: String(table),
  };
}

/** The numbers of the rows that the source deleted and the target keeps. Should one come back, it is still the same row. */
export async function keptIds(target: Client, { after, before, gone, table }: Change): Promise<RowId[]> {
  if (table.counted === null || table.key.length === 0) {
    return [];
  }

  const { column } = table.counted;
  const has = (rows: string): string => hasRow(rows, "b", table);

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
  const { some } = await queryRow<{ some: boolean }>(
    target,
    table.key.length > 0
      ? `SELECT EXISTS (SELECT FROM ${before} b JOIN ${table.from} t ON ${sameKey("t", "b", table.key)} WHERE ${rowText("t", table)} = ${rowText("b", table)}) AS some`
      : `SELECT EXISTS (SELECT FROM ${contentCounts(before, table)} b JOIN ${contentCounts(table.from, table)} t USING (content)
          LEFT JOIN ${contentCounts(after, table)} a USING (content) WHERE least(b.rows, t.rows) > coalesce(a.rows, 0)) AS some`
  );

  return some;
}

/** Copies the columns of `table` from `rows` to `copy`, two tables that have them. */
export async function copyTable(from: Client, rows: string, to: Client, copy: string, { columns }: Table): Promise<void> {
  await copyRows(from, `SELECT ${columnList(columns)} FROM ${rows}`, to, `${copy} (${columnList(columns)})`);
  await to.query(`ANALYZE ${copy}`);
}

/** Refuses, before anything slow or any copy is made, to merge as a user who can't. */
export const assertCanMerge = (connectionString: string, database: string): Promise<void> =>
  withClients(connectionString, [database], keepQuiet);

/** Why `role`, as SQL has it, can't merge, and what lets it. Before Postgres 15 there is nothing to grant. */
export const cantMerge = (role: string, version: number): string =>
  `a merge writes with triggers and foreign keys switched off, which ${
    version >= 150_000
      ? `${role} may not do. Let a superuser run: GRANT SET ON PARAMETER session_replication_role, deadlock_timeout TO ${role}`
      : "only a superuser may do before Postgres 15"
  }`;

/** From here on, `clients` write with triggers and foreign keys kept quiet: the source has done their work already. */
export async function keepQuiet(...clients: Client[]): Promise<void> {
  for (const client of clients) {
    try {
      await client.query("SET session_replication_role = replica");
      // After this long, Postgres has an autovacuum give way to who waits for it. Its default is longer than one try to lock.
      await client.query(`SET deadlock_timeout = ${LOCK_TRY_MS / 5}`);
    } catch (error) {
      const { role, version } = await queryRow<{ role: string; version: number }>(
        client,
        "SELECT quote_ident(current_user) AS role, current_setting('server_version_num')::int AS version"
      );

      throw new RefusalError(cantMerge(role, version), { cause: error, code: "MISSING_RIGHTS" });
    }
  }
}

/** What the comment of the client's own database says; null when it isn't branchkit's, which is then left alone. */
export async function readNotes(client: Client): Promise<DbMeta | null> {
  const { comment } = await queryRow<{ comment: string | null }>(
    client,
    "SELECT pg_catalog.shobj_description(oid, 'pg_database') AS comment FROM pg_database WHERE datname = current_database()"
  );

  return comment === null || comment.startsWith("{") ? parseDbMeta(comment) : null;
}

/** Changes what the comment of the target says, in the transaction that writes to it. */
async function changeNotes(target: Client, database: string, change: (meta: DbMeta) => DbMeta): Promise<void> {
  // Two branches can be merged at the same time, when they changed other tables.
  await target.query("SELECT pg_advisory_xact_lock(hashtextextended('branchkit notes', 0))");
  const meta = await readNotes(target);

  if (meta !== null) {
    await target.query(dbCommentSql(database, kindOf(meta) === "branch" ? "branch" : "base", { ...meta, ...change(meta) }));
  }
}

/** When the merges into a database were that nobody undid, the last one at the end. */
export function mergesIn({ mergedAt, merges }: DbMeta): string[] {
  const times = merges?.split(" ") ?? [];

  // An earlier Branchkit notes only the last one, and drops the others.
  return mergedAt === undefined || times.includes(mergedAt) ? times : [...times, mergedAt];
}

/** None when the database has a comment that isn't Branchkit's: then nothing is noted. */
export const readMerges = async (client: Client): Promise<string[]> => mergesIn((await readNotes(client)) ?? {});

/** How many merges the comment of a database names. One from before them can't be undone. */
const MAX_MERGES = 50;

/** Notes a merge into the target. `mergedFrom` is null when it did nothing there: then the last one that did stays the last. */
export const noteMerge = (target: Client, database: string, mergedAt: string, mergedFrom: string | null): Promise<void> =>
  changeNotes(target, database, (meta) => ({
    ...(mergedFrom === null ? {} : { mergedAt, mergedFrom }),
    merges: [...mergesIn(meta), mergedAt].slice(-MAX_MERGES).join(" "),
  }));

/** Takes a merge out of the target's notes. When it was the last one, there is no last one any more. */
export const forgetMerge = (target: Client, database: string, mergedAt: string): Promise<void> =>
  changeNotes(target, database, (meta) => ({
    ...(meta.mergedAt === mergedAt ? { mergedAt: undefined, mergedFrom: undefined } : {}),
    merges:
      mergesIn(meta)
        .filter((time) => time !== mergedAt)
        .join(" ") || undefined,
  }));
