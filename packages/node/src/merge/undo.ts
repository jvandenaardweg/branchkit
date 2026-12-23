/**
 * Undoes the last merge. The start keeps the rows that the merge replaced, its own and the target's,
 * in a schema that the next merge replaces. Undoing it is putting those back.
 */
import { RefusalError } from "@branchkit/core/errors";
import type { MergeStart } from "@branchkit/core/worktree-ops";
import type { Client } from "pg";

import { queryRow } from "../snapshot-sync";
import { catalogDifferences, readCatalog, STATE_SCHEMA as S, type Table, UNDO_SCHEMA as U } from "./catalog";
import { type Change, changeOf, createRows, indexRows } from "./changes";
import { brokenReferences, duplicates } from "./checks";
import { NUMBER, type RowCounts } from "./classify";
import type { TablePlan } from "./plan";
import { queryRows, rowKey, rowText, sameRow, withClients } from "./session";
import { pointsOf, writePoints } from "./state";
import { copyTable, keepQuiet, lockTables, noteMerge, readNotes, replaceRows, writeRows } from "./write";

export interface MergeRecord {
  into: string;
  mergedAt: string;
  /** As it was before the merge. */
  start: MergeStart;
  tables: TablePlan[];
}

/** The rows of one table that are kept: the start's before and after, and those taken out of and put into the target. */
const kept = (number: number): { added: string; after: string; before: string; gone: string } => ({
  added: `${U}.added_${number}`,
  after: `${U}.after_${number}`,
  before: `${U}.before_${number}`,
  gone: `${U}.gone_${number}`,
});

/** Keeps the rows that a merge is about to replace, in the start's transaction that moves it on. */
export async function keepForUndo(start: Client, target: Client, changes: Iterable<Change>, record: MergeRecord): Promise<void> {
  await start.query(`CREATE SCHEMA ${U}`);
  await start.query(`CREATE TABLE ${U}.merge (into_db text, merged_at text, base_point text, branch_point text)`);
  const { basePoint, branchPoint } = record.start;
  await start.query(`INSERT INTO ${U}.merge VALUES ($1, $2, $3, $4)`, [record.into, record.mergedAt, basePoint, branchPoint]);
  await start.query(`CREATE TABLE ${U}.merged AS TABLE ${S}.merged`);
  await start.query(`CREATE TABLE ${U}.tables (number int, name text, deleted float8, inserted float8, updated float8)`);
  let number = 0;
  for (const change of changes) {
    const rows = kept(number);
    const counts = record.tables.find(({ table }) => table === change.table.label);
    await start.query(`INSERT INTO ${U}.tables VALUES ($1, $2, $3, $4, $5)`, [
      number,
      change.table.name,
      counts?.deleted ?? 0,
      counts?.inserted ?? 0,
      counts?.updated ?? 0,
    ]);
    await createRows(start, change.table, Object.values(rows));
    for (const [version, copy] of Object.entries(rows)) {
      await copyTable(target, change[version as keyof typeof rows], start, copy, change.table);
    }
    number += 1;
  }
}

/** The rows of the target that are not as the merge left them. */
async function changedSince(target: Client, { added, gone, table }: Change): Promise<string[][]> {
  const contents = (rows: string): string =>
    `SELECT ${rowKey("t", table)} AS key, ${rowText("t", table)} AS content, count(*) FROM ${rows} GROUP BY 1, 2`;
  const written = `${table.from} t WHERE EXISTS (SELECT FROM ${gone} g WHERE ${sameRow("g", "t", table)}) OR EXISTS (SELECT FROM ${added} a WHERE ${sameRow("a", "t", table)})`;
  const [now, then] = [contents(written), contents(`${added} t`)];
  const rows = await queryRows<{ key: string[] }>(
    target,
    `SELECT DISTINCT key FROM ((${now} EXCEPT ${then}) UNION ALL (${then} EXCEPT ${now})) changed ORDER BY key`
  );
  return rows.map(({ key }) => key);
}

/** How many rows a refusal names. */
const MAX_NAMED = 10;
const named = (rows: string[], separator: string): string =>
  [...rows.slice(0, MAX_NAMED), ...(rows.length > MAX_NAMED ? [`and ${rows.length - MAX_NAMED} more`] : [])].join(separator);

export interface UndoRequest {
  /** The branch of the merge, which is the target or whose changes it brought. */
  branch: string;
  connectionString: string;
  /** What the target's comment says of the last merge into it. */
  mergedAt: string;
  start: string;
  target: string;
  /** All that began with `start`, when undoing it holds for each of them: what a branch brought into base is gone for all. */
  users?: string[];
}

/** Puts back what the target had before the last merge into it, and returns what that did to its tables. */
export function undoMerge(request: UndoRequest): Promise<TablePlan[]> {
  const { branch, connectionString, mergedAt, start: startDb, target: targetDb, users } = request;
  return withClients(connectionString, [startDb, targetDb], async (start, target) => {
    await keepQuiet(start, target);
    const { found } = await queryRow<{ found: boolean }>(start, `SELECT to_regclass('${U}.merge') IS NOT NULL AS found`);
    interface Merged {
      base_point: string | null;
      branch_point: string | null;
      into_db: string;
      merged_at: string;
    }
    const [record] = found ? await queryRows<Merged>(start, `SELECT * FROM ${U}.merge`) : [];
    if (record?.into_db !== targetDb || record.merged_at !== mergedAt) {
      throw new RefusalError(
        `the last merge into ${targetDb} can't be undone any more: only the last one of a branch, until its next migration`
      );
    }
    const [catalog, startCatalog] = [await readCatalog(target), await readCatalog(start)];
    const differences = catalogDifferences({ catalog, name: targetDb }, { catalog: startCatalog, name: "the merge" });
    if (differences.length > 0) {
      throw new RefusalError(`the tables changed since the merge, so it can't be undone: ${differences.join("; ")}`);
    }

    // The same changes the other way round: what was put in goes out, and what was taken out comes back.
    const changes = new Map<string, Change>();
    const copies = new Map<Change, ReturnType<typeof kept>>();
    const undone: TablePlan[] = [];
    for (const { name, number, ...merged } of await queryRows<RowCounts & { name: string; number: number }>(
      start,
      `SELECT * FROM ${U}.tables ORDER BY number`
    )) {
      const table = catalog.tables.get(name) as Table; // The check above found it in both.
      const change = changeOf(table, number);
      const rows = kept(number);
      await createRows(target, table, [change.gone, change.added]);
      await copyTable(start, rows.added, target, change.gone, table);
      await copyTable(start, rows.gone, target, change.added, table);
      for (const temporary of [change.gone, change.added]) {
        await target.query(`ALTER TABLE ${temporary} ADD COLUMN ${NUMBER} serial`);
      }
      await indexRows(target, change);
      changes.set(name, change);
      copies.set(change, rows);
      if (merged.deleted + merged.inserted + merged.updated > 0) {
        undone.push({ deleted: merged.inserted, inserted: merged.deleted, table: table.label, updated: merged.updated });
      }
    }

    await target.query("BEGIN");
    await lockTables(target, catalog, changes);
    if ((await readNotes(target))?.mergedAt !== mergedAt) {
      throw new RefusalError(`another merge went into ${targetDb} meanwhile, so this one can't be undone any more`);
    }
    const since: string[][] = [];
    for (const change of changes.values()) {
      const reversed = { ...change, added: change.gone, gone: change.added };
      since.push((await changedSince(target, reversed)).map((key) => `${change.table.label} ${key.join("/")}`));
    }
    const written = since.flat();
    if (written.length > 0) {
      throw new RefusalError(`these rows were written after the merge, so undoing it would lose that: ${named(written, ", ")}`);
    }
    const broken = [
      ...(await brokenReferences({ catalog, changes, target, written: false })),
      ...(await duplicates(target, changes.values())),
    ];
    if (broken.length > 0) {
      const rows = broken.map(
        ({ conflict: { because, key, table } }) => `${table} ${key.join("/")} (${because?.table}.${because?.columns.join(", ")})`
      );
      throw new RefusalError(`rows that were added after the merge need these ones, so it can't be undone: ${named(rows, "; ")}`);
    }
    for (const change of changes.values()) {
      await writeRows(target, change);
    }

    // The start first: should this stop before the target commits, undoing it again does the same to the start once more.
    await start.query("BEGIN");
    for (const [{ table }, rows] of copies) {
      await replaceRows(start, table, [rows.after, rows.before], rows.before);
    }
    await start.query(`TRUNCATE ${S}.merged; INSERT INTO ${S}.merged TABLE ${U}.merged`);
    const points = pointsOf({ basePoint: record.base_point ?? undefined, branchPoint: record.branch_point ?? undefined, dbName: startDb });
    await writePoints(start, { branch, start: startDb, users }, points);
    await start.query("COMMIT");
    await noteMerge(target, targetDb, null);
    await target.query("COMMIT");
    await start.query(`DROP SCHEMA ${U} CASCADE`);
    return undone;
  });
}
