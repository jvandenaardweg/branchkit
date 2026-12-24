import type { StartCopy } from "@branchkit/core/db-catalog";
/**
 * Moves the start on after a merge, and undoes the last one. The start keeps the rows that the merge replaced, its
 * own and the target's, in a schema that the next merge replaces. Undoing it is putting those back.
 */
import { RefusalError } from "@branchkit/core/errors";
import type { MergeStart } from "@branchkit/core/worktree-ops";
import type { Client } from "pg";

import { queryRow } from "../snapshot-sync";
import {
  catalogDifferences,
  readCatalog,
  STATE_SCHEMA as S,
  type Table,
  UNDO_SCHEMA as U,
} from "./catalog";
import { type Change, changeOf, createRows, indexRows } from "./changes";
import { brokenReferences, duplicates } from "./checks";
import { NUMBER, type RowCounts } from "./classify";
import type { TablePlan } from "./plan";
import {
  contentCounts,
  hashOf,
  hasRow,
  queryRows,
  rowHash,
  rowKey,
  rowText,
  withClients,
} from "./session";
import { CREATE_STATE_SQL, type MergeSide, pointsOf, writePoints } from "./state";
import {
  copyTable,
  keepQuiet,
  lockTables,
  noteMerge,
  readNotes,
  replaceRows,
  writeRows,
} from "./write";

/** What an undo has to know, next to the rows. `counts`: what the merge did to `table`, whose rows have this place as their number. */
interface MergeRecord {
  counts: (RowCounts & { name: string })[];
  into: string;
  mergedAt: string;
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
  from: MergeSide,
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
      } ON CONFLICT DO NOTHING`,
    );
  }
  await start.query(
    `DELETE FROM ${S}.known_rows WHERE what = 'deleted' AND name = ${name} AND id IN (${
      isKeyed
        ? `SELECT ${rowHash("a", table)} FROM ${after} a`
        : `SELECT ${content} FROM ${counts} WHERE a.rows > coalesce(b.rows, 0)`
    })`,
  );
}

/** What the start remembers and a merge changes. An undo puts it back. */
const REMEMBERED = ["merged", "known_rows"];

/** Moves the start on to what the source is now, and keeps the rows that the merge replaces, there and in the target. */
export async function moveStart(
  start: Client,
  target: Client,
  changes: Change[],
  {
    from,
    tables,
    ...merge
  }: Omit<MergeRecord, "counts"> & { from: MergeSide; tables: TablePlan[] },
): Promise<void> {
  // The one before it can't be undone any more.
  await start.query(`DROP SCHEMA IF EXISTS ${U} CASCADE; CREATE SCHEMA ${U};
    ${REMEMBERED.map((name) => `CREATE TABLE ${U}.${name} AS TABLE ${S}.${name};`).join(" ")}`);
  const counts = changes.map(({ table: { label, name } }) => {
    const {
      deleted = 0,
      inserted = 0,
      updated = 0,
    } = tables.find(({ table }) => table === label) ?? {};
    return { deleted, inserted, name, updated };
  });
  const record: MergeRecord = { ...merge, counts };
  await start.query(`CREATE TABLE ${U}.merge AS SELECT $1::jsonb AS record`, [
    JSON.stringify(record),
  ]);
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
      const { code, constraint, detail } = error as {
        code?: string;
        constraint?: string;
        detail?: string;
      };
      const reason = {
        "23505": `a row of ${table.label} took over a value that has to be unique, from a row that can't give it up: that one, or what it points at now, stays behind. ${detail}`,
        "23514": `a row of ${table.label} breaks ${constraint} without what it points at, which stays behind.`,
      }[String(code)];
      if (reason === undefined) {
        throw error;
      }
      throw new RefusalError(`${reason} --skip ${table.label} leaves the table alone`, {
        cause: error,
      });
    }
  }
}

/** The rows of the target that are not as the merge left them, for the change that takes it back. Exported for tests. */
export async function changedSince(
  target: Client,
  { added: before, gone: merged, table }: Change,
): Promise<string[][]> {
  const contents = (rows: string): string =>
    `SELECT ${rowKey("t", table)} AS key, ${rowText("t", table)} AS content, count(*) FROM ${rows} GROUP BY 1, 2`;
  // Apart, so that Postgres can match all rows at once.
  const written = `(SELECT t.* FROM ${table.from} t WHERE ${hasRow(before, "t", table)}
    UNION ALL SELECT t.* FROM ${table.from} t WHERE ${hasRow(merged, "t", table)} AND NOT ${hasRow(before, "t", table)}) t`;
  const [now, then] = [contents(written), contents(`${merged} t`)];
  const rows = await queryRows<{ key: string[] }>(
    target,
    `SELECT DISTINCT key FROM ((${now} EXCEPT ${then}) UNION ALL (${then} EXCEPT ${now})) changed ORDER BY key`,
  );
  return rows.map(({ key }) => key);
}

/** How many rows a refusal names. */
const MAX_NAMED = 10;
const named = (rows: string[], separator: string): string =>
  [
    ...rows.slice(0, MAX_NAMED),
    ...(rows.length > MAX_NAMED ? [`and ${rows.length - MAX_NAMED} more`] : []),
  ].join(separator);

export interface UndoRequest {
  /** The branch of the merge, which is the target or whose changes it brought. */
  branch: string;
  connectionString: string;
  /** What the target's comment says of the last merge into it. */
  mergedAt: string;
  /** The copies to undo it in, one of which is what `branch` began with: what a branch brought into base is gone for all that have it. */
  starts: Pick<StartCopy, "dbName" | "usedBy">[];
  target: string;
}

async function readRecord(start: Client): Promise<MergeRecord | null> {
  const { found } = await queryRow<{ found: boolean }>(
    start,
    `SELECT to_regclass('${U}.merge') IS NOT NULL AS found`,
  );
  return found
    ? (await queryRow<{ record: MergeRecord }>(start, `SELECT record FROM ${U}.merge`)).record
    : null;
}

/** Whether the merge into `target` of `mergedAt` can be undone in the starting copy `start`. */
export const hasMerge = (
  connectionString: string,
  start: string,
  { mergedAt, target }: Pick<UndoRequest, "mergedAt" | "target">,
): Promise<boolean> =>
  withClients(connectionString, [start], async (client) => {
    const record = await readRecord(client);
    return record?.into === target && record.mergedAt === mergedAt;
  });

/** Puts back what the target had before the last merge into it, and returns what that did to its tables. */
export function undoMerge(request: UndoRequest): Promise<TablePlan[]> {
  const { branch, connectionString, mergedAt, target: targetDb } = request;
  // The branch's own copy first.
  const starts = request.starts.toSorted(
    (a, b) => Number(b.usedBy.includes(branch)) - Number(a.usedBy.includes(branch)),
  );
  return withClients(
    connectionString,
    [targetDb, ...starts.map(({ dbName }) => dbName)],
    async (target, ...clients) => {
      await keepQuiet(target, ...clients);
      const [start] = clients;
      const record = starts[0]?.usedBy.includes(branch) ? await readRecord(start) : null;
      if (record?.into !== targetDb || record.mergedAt !== mergedAt) {
        throw new RefusalError(
          `the last merge into ${targetDb} can't be undone any more: that needs what ${branch} kept of it, which goes with its next merge or migration, with \`reset\`, \`rm\` or \`promote\`, and when a checkpoint of before the merge is restored`,
        );
      }
      const [catalog, startCatalog] = [await readCatalog(target), await readCatalog(start)];
      const differences = catalogDifferences(
        { catalog, name: targetDb },
        { catalog: startCatalog, name: "the merge" },
      );
      if (differences.length > 0) {
        throw new RefusalError(
          `the tables changed since the merge, so it can't be undone: ${differences.join("; ")}`,
        );
      }

      // The same changes the other way round: what was put in goes out, and what was taken out comes back.
      const changes = new Map<string, Change>();
      const copies = new Map<Change, ReturnType<typeof kept>>();
      const undone: TablePlan[] = [];
      for (const [number, { deleted, inserted, name, updated }] of record.counts.entries()) {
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
        if (deleted + inserted + updated > 0) {
          undone.push({ deleted: inserted, inserted: deleted, table: table.label, updated });
        }
      }

      await target.query("BEGIN");
      await lockTables(target, catalog, changes);
      if ((await readNotes(target))?.mergedAt !== mergedAt) {
        throw new RefusalError(
          `another merge went into ${targetDb} meanwhile, so this one can't be undone any more`,
        );
      }
      const since: string[][] = [];
      for (const change of changes.values()) {
        since.push(
          (await changedSince(target, change)).map(
            (key) => `${change.table.label} ${key.join("/")}`,
          ),
        );
      }
      const written = since.flat();
      if (written.length > 0) {
        throw new RefusalError(
          `these rows were written after the merge, so undoing it would lose that: ${named(written, ", ")}`,
        );
      }
      const broken = [
        ...(await brokenReferences({ catalog, changes, target, written: false })),
        ...(await duplicates(target, changes.values())),
      ];
      if (broken.length > 0) {
        const rows = broken.map(
          ({ conflict: { because, key, table } }) =>
            `${table} ${key.join("/")} (${because?.table}.${because?.columns.join(", ")})`,
        );
        throw new RefusalError(
          `rows that were added after the merge need these ones, so it can't be undone: ${named(rows, "; ")}`,
        );
      }
      for (const change of changes.values()) {
        await writeRows(target, change);
      }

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
      await noteMerge(target, targetDb, null);
      await target.query("COMMIT");
      for (const client of clients) {
        await client.query(`DROP SCHEMA ${U} CASCADE`);
      }
      return undone;
    },
  );
}
