import type { StartCopy } from "@branchkit/core/db-catalog";
/**
 * Moves the start on after a merge, and undoes the last one of a branch. The start keeps the rows that the merge replaced, its
 * own and the target's, in a schema that the next merge of that branch replaces. Undoing it is merging those back.
 */
import { RefusalError } from "@branchkit/core/errors";
import type { MergeStart } from "@branchkit/core/worktree-ops";
import type { Client } from "pg";

import { POINT_SQL, queryRow } from "../snapshot-sync";
import { type Catalog, catalogDifferences, readCatalog, STATE_SCHEMA as S, type Table, UNDO_SCHEMA as U } from "./catalog";
import { type Change, changeOf, createRows } from "./changes";
import { brokenChecks, brokenReferences, duplicates } from "./checks";
import { compareVersions, countRows, dataConflicts, planRows } from "./classify";
import { reasonOf, type TablePlan } from "./plan";
import { contentCounts, hashOf, hasRow, queryRows, rowHash, withClients } from "./session";
import { CREATE_STATE_SQL, type MergeSide, pointsOf, writePoints } from "./state";
import { brokenRule, copyTable, keepQuiet, lockTables, noteMerge, readNotes, replaceRows, writeRows } from "./write";

/** What an undo has to know, next to the rows. */
interface MergeRecord {
  /** What the merge did to the table `name`, whose rows have this place as their number. */
  counts: (TablePlan & { name: string })[];
  /** Tells `into` from another database that gets its name later. Not there after a merge by an earlier Branchkit, as `source`. */
  database?: string;
  into: string;
  mergedAt: string;
  /** The database whose changes it brought. */
  source?: string;
  /** As it was before the merge. */
  start: MergeStart;
}

/** The rows of one table that are kept: the start's before and after, and those taken out of and put into the target. */
const kept = (number: number): Pick<Change, "added" | "after" | "before" | "gone"> => ({
  added: `${U}.added_${number}`,
  after: `${U}.after_${number}`,
  before: `${U}.before_${number}`,
  gone: `${U}.gone_${number}`,
});

/** Notes which rows of `table` the branch deleted, and which of those are there again: base can become an older database, which has them. */
async function noteDeleted(
  start: Client,
  table: Table,
  { after, before }: Pick<Change, "after" | "before">,
  from: MergeSide
): Promise<void> {
  const name = start.escapeLiteral(table.name);
  const isKeyed = table.key.length > 0;
  const counts = `${contentCounts(before, table)} b FULL JOIN ${contentCounts(after, table)} a USING (content)`;
  const content = hashOf("ARRAY[content::text]");
  if (from === "branch") {
    await start.query(
      `INSERT INTO ${S}.known_rows (what, name, id) ${
        isKeyed
          ? `SELECT 'deleted', ${name}, ${rowHash("b", table)} FROM ${before} b WHERE NOT ${hasRow(after, "b", table)}`
          : `SELECT 'deleted', ${name}, ${content} FROM ${counts} WHERE b.rows > coalesce(a.rows, 0)`
      } ON CONFLICT DO NOTHING`
    );
  }
  await start.query(
    `DELETE FROM ${S}.known_rows WHERE what = 'deleted' AND name = ${name} AND id IN (${
      isKeyed ? `SELECT ${rowHash("a", table)} FROM ${after} a` : `SELECT ${content} FROM ${counts} WHERE a.rows > coalesce(b.rows, 0)`
    })`
  );
}

/** What the start remembers and a merge changes. An undo puts it back. */
const REMEMBERED = ["merged", "known_rows"];

/** Moves the start on to what the source is now, and keeps the rows that the merge replaces, there and in the target. */
export async function moveStart(
  start: Client,
  target: Client,
  changes: Change[],
  { from, tables, ...merge }: Omit<MergeRecord, "counts" | "database"> & { from: MergeSide; tables: TablePlan[] }
): Promise<void> {
  // The one before it can't be undone any more.
  await start.query(`DROP SCHEMA IF EXISTS ${U} CASCADE; CREATE SCHEMA ${U};
    ${REMEMBERED.map((name) => `CREATE TABLE ${U}.${name} AS TABLE ${S}.${name};`).join(" ")}`);
  const counts = changes.map(({ table: { label, name } }) => {
    const { deleted = 0, inserted = 0, updated = 0 } = tables.find(({ table }) => table === label) ?? {};
    return { deleted, inserted, name, table: label, updated };
  });
  const { database } = await queryRow<{ database: string }>(target, POINT_SQL);
  const record: MergeRecord = { ...merge, counts, database };
  await start.query(`CREATE TABLE ${U}.merge AS SELECT $1::jsonb AS record`, [JSON.stringify(record)]);
  for (const [number, change] of changes.entries()) {
    const { table } = change;
    const rows = kept(number);
    await createRows(start, table, Object.values(rows));
    for (const [version, copy] of Object.entries(rows)) {
      await copyTable(target, change[version as keyof typeof rows], start, copy, table);
    }
    await noteDeleted(start, table, rows, from);
    try {
      await replaceRows(start, table, [rows.before], rows.after);
    } catch (error) {
      const { code, constraint, detail } = error as { code?: string; constraint?: string; detail?: string };
      const reason = {
        "23505": `a row of ${table.label} took over a value that has to be unique, from a row that can't give it up: that one, or what it points at now, stays behind. ${detail}`,
        "23514": `a row of ${table.label} breaks ${constraint} without what it points at, which stays behind.`,
      }[String(code)];
      if (reason === undefined) {
        throw error;
      }
      throw new RefusalError(`${reason} --skip ${table.label} leaves the table alone`, { cause: error, code: "breaks-rule" });
    }
  }
}

/**
 * Takes a merge back in the tables of `changes`, as a merge of its own: `before` has the rows as the merge left them, and `after`
 * as they were. A value that the merge wrote goes back, and one that was written since next to it stays. Refuses when what the
 * merge wrote changed again. Runs in the target's transaction, which has the locks.
 */
async function takeBack(target: Client, catalog: Catalog, changes: Map<string, Change>): Promise<TablePlan[]> {
  const again: string[][] = [];
  for (const change of changes.values()) {
    await compareVersions(target, change, false);
    again.push(await changedAgain(target, change));
  }
  if (again.flat().length > 0) {
    throw new RefusalError(`what the merge wrote changed again after it, so undoing it would lose that: ${named(again.flat())}`, {
      code: "changed-since-merge",
    });
  }
  for (const change of changes.values()) {
    await planRows(target, change);
  }
  const broken = [
    ...(await brokenReferences({ catalog, changes, target, written: false })),
    ...(await duplicates(target, changes.values())),
    ...(await brokenChecks(target, changes.values())),
  ];
  if (broken.length > 0) {
    const rows = broken.map(({ conflict }) => `${conflict.table} ${conflict.key.join("/")} (${reasonOf(conflict)})`);
    throw new RefusalError(`undoing the merge would break a rule of the tables, by what was written after it: ${named(rows)}`, {
      code: "changed-since-merge",
    });
  }
  const undone: TablePlan[] = [];
  for (const change of changes.values()) {
    try {
      await writeRows(target, change);
    } catch (error) {
      const rule = brokenRule(error);
      if (rule === null) {
        throw error;
      }
      const what = `undoing the merge would break ${rule.name} of ${rule.table}, by what was written after it. ${rule.rows}`;
      throw new RefusalError(what, { cause: error, code: "changed-since-merge" });
    }
    const counts = await countRows(target, change);
    if (counts.deleted + counts.inserted + counts.updated > 0) {
      undone.push({ table: change.table.label, ...counts });
    }
  }
  return undone;
}

/** What the merge of `change` wrote and somebody changed since, by row. */
async function changedAgain(target: Client, change: Change): Promise<string[]> {
  const { after, before, table } = change;
  if (table.key.length === 0) {
    // One that is gone can be another one now, and what it is can't be told. So there have to be as many as the merge left, also when
    // that is what was put back by hand.
    const rows = await queryRows<{ content: string }>(
      target,
      `SELECT content::text AS content FROM ${contentCounts(before, table)} b FULL JOIN ${contentCounts(after, table)} a USING (content)
        LEFT JOIN ${contentCounts(table.from, table)} t USING (content)
        WHERE coalesce(t.rows, 0) <> coalesce(b.rows, 0) ORDER BY content`
    );
    return rows.map(({ content }) => `${table.label} ${content}`);
  }
  return (await dataConflicts(target, change)).map(({ conflict: { key, kind, values } }) => {
    const how = kind === "changed-deleted" ? "deleted" : kind === "both-added" ? "added" : values.map(({ column }) => column).join(", ");
    return `${table.label} ${key.join("/")} (${how})`;
  });
}

/** How many rows a refusal names. */
const MAX_NAMED = 10;
const named = (rows: string[]): string =>
  [...rows.slice(0, MAX_NAMED), ...(rows.length > MAX_NAMED ? [`and ${rows.length - MAX_NAMED} more`] : [])].join(", ");

export interface UndoRequest {
  /** The branch of the merge, which is the target or whose changes it brought. */
  branch: string;
  connectionString: string;
  /** Which merge. Another one of `branch` since then is not undone instead. */
  mergedAt: string;
  /** The copies to undo it in, one of which is what `branch` began with: what a branch brought into base is gone for all that have it. */
  starts: Pick<StartCopy, "dbName" | "usedBy">[];
  target: string;
}

async function readRecord(start: Client): Promise<MergeRecord | null> {
  const { found } = await queryRow<{ found: boolean }>(start, `SELECT to_regclass('${U}.merge') IS NOT NULL AS found`);
  return found ? (await queryRow<{ record: MergeRecord }>(start, `SELECT record FROM ${U}.merge`)).record : null;
}

/** A merge that can be undone, unless what it wrote changed again. */
export interface KeptMerge {
  from: string;
  into: string;
  mergedAt: string;
  tables: TablePlan[];
}

/**
 * The last merge of every branch that has one of `starts`, in either direction, the newest first. Not one that went into a
 * base that was replaced since.
 */
export async function keptMerges(connectionString: string, starts: Pick<StartCopy, "dbName" | "usedBy">[]): Promise<KeptMerge[]> {
  const merges: KeptMerge[] = [];
  for (const { dbName, usedBy } of starts) {
    await withClients(connectionString, [dbName], async (client) => {
      const record = await readRecord(client);
      // A fork can have a copy of what another branch keeps.
      if (record?.source === undefined || !usedBy.some((name) => name === record.source || name === record.into)) {
        return;
      }
      const { counts, database, into, mergedAt, source } = record;
      // Base can be replaced by another database with the same name. A branch's can't without losing its start, or gets back what it had.
      const isThere = "SELECT FROM pg_control_system() s, pg_database d WHERE d.datname = $1 AND s.system_identifier || '/' || d.oid = $2";
      if (!usedBy.includes(into) && (await queryRows(client, isThere, [into, database])).length === 0) {
        return;
      }
      const tables = counts.map(({ name: _, ...table }) => table);
      merges.push({ from: source, into, mergedAt, tables: tables.filter((table) => table.deleted + table.inserted + table.updated > 0) });
    });
  }
  return merges.toSorted((a, b) => b.mergedAt.localeCompare(a.mergedAt));
}

/** Whether the merge into `target` of `mergedAt` can be undone in the starting copy `start`. */
export const hasMerge = (
  connectionString: string,
  start: string,
  { mergedAt, target }: Pick<UndoRequest, "mergedAt" | "target">
): Promise<boolean> =>
  withClients(connectionString, [start], async (client) => {
    const record = await readRecord(client);
    return record?.into === target && record.mergedAt === mergedAt;
  });

/** Puts back what the target had before the last merge of `branch`, and returns what that did to its tables. */
export function undoMerge(request: UndoRequest): Promise<TablePlan[]> {
  const { branch, connectionString, mergedAt, target: targetDb } = request;
  // The branch's own copy first.
  const starts = request.starts.toSorted((a, b) => Number(b.usedBy.includes(branch)) - Number(a.usedBy.includes(branch)));
  return withClients(connectionString, [targetDb, ...starts.map(({ dbName }) => dbName)], async (target, ...clients) => {
    await keepQuiet(target, ...clients);
    const [start] = clients;
    const record = starts[0]?.usedBy.includes(branch) ? await readRecord(start) : null;
    if (record?.into !== targetDb || record.mergedAt !== mergedAt) {
      throw new RefusalError(
        `the last merge into ${targetDb} can't be undone any more: that needs what ${branch} kept of it, which goes with its next merge or migration, with \`reset\`, \`rm\` or \`promote\`, and when a checkpoint of before the merge is restored`,
        { code: "undo-lost" }
      );
    }
    const [catalog, startCatalog] = [await readCatalog(target), await readCatalog(start)];
    const differences = catalogDifferences({ catalog, name: targetDb }, { catalog: startCatalog, name: "the merge" });
    if (differences.length > 0) {
      throw new RefusalError(`the tables changed since the merge, so it can't be undone: ${differences.join("; ")}`, {
        code: "tables-differ",
      });
    }

    // The same changes the other way round.
    const changes = new Map<string, Change>();
    const copies = new Map<Change, ReturnType<typeof kept>>();
    for (const [number, { name }] of record.counts.entries()) {
      const table = catalog.tables.get(name) as Table; // The check above found it in both.
      const change = changeOf(table, number);
      const rows = kept(number);
      await createRows(target, table, [change.before, change.after]);
      await copyTable(start, rows.added, target, change.before, table);
      await copyTable(start, rows.gone, target, change.after, table);
      await target.query(`ANALYZE ${change.before}`);
      await target.query(`ANALYZE ${change.after}`);
      changes.set(name, change);
      copies.set(change, rows);
    }

    await target.query("BEGIN");
    await lockTables(target, catalog, changes);
    const isLast = (await readNotes(target))?.mergedAt === mergedAt;
    if (!isLast && (await queryRow<{ database: string }>(target, POINT_SQL)).database !== record.database) {
      throw new RefusalError(`${targetDb} was replaced since the merge, so that can't be undone any more`, { code: "undo-lost" });
    }
    const undone = await takeBack(target, catalog, changes);

    // The starts first: should this stop before the target commits, undoing it again does the same to them once more.
    for (const [index, { dbName, usedBy }] of starts.entries()) {
      const client = clients[index];
      await client.query("BEGIN");
      for (const [{ table }, rows] of copies) {
        await replaceRows(client, table, [rows.after, rows.before], rows.before);
      }
      // A merge by an earlier Branchkit did not keep all of it.
      await client.query(`${CREATE_STATE_SQL} CREATE TABLE IF NOT EXISTS ${U}.known_rows (LIKE ${S}.known_rows);
        ${REMEMBERED.map((name) => `TRUNCATE ${S}.${name}; INSERT INTO ${S}.${name} TABLE ${U}.${name};`).join(" ")}`);
      await writePoints(client, { branch, start: dbName, users: usedBy }, pointsOf(record.start));
      await client.query("COMMIT");
    }
    if (isLast) {
      await noteMerge(target, targetDb, null);
    }
    await target.query("COMMIT");
    for (const client of clients) {
      await client.query(`DROP SCHEMA ${U} CASCADE`);
    }
    return undone;
  });
}
