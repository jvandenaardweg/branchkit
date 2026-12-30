import { isDrizzleLogShape } from "@branchkit/core/adapters/drizzle";
import type { StartCopy } from "@branchkit/core/db-catalog";
/**
 * Moves the start on after a merge, and undoes the last one of a branch. The start keeps the rows that the merge replaced, its
 * own and the target's, in a schema that the next merge of that branch replaces. Undoing it is merging those back.
 */
import { RefusalError } from "@branchkit/core/errors";
import type { MergeStart } from "@branchkit/core/worktree-ops";
import type { Client } from "pg";

import { POINT_SQL, queryRow } from "../snapshot-sync";
import {
  type Catalog,
  catalogDifferences,
  isSameCatalog,
  plain,
  readCatalog,
  STATE_SCHEMA as S,
  type Table,
  UNDO_SCHEMA as U,
} from "./catalog";
import { type Change, changeOf, createRows } from "./changes";
import { brokenChecks, brokenReferences, duplicates } from "./checks";
import { compareVersions, countRows, dataConflicts, type Found, planRows } from "./classify";
import { reasonOf, type TablePlan } from "./plan";
import { contentCounts, hashOf, hasRow, queryRows, rowHash, sameKey, sameValue, withClients } from "./session";
import { CREATE_STATE_SQL, type MergeSide, pointsOf, writePoints } from "./state";
import { brokenRule, copyTable, forgetMerge, keepQuiet, lockTables, readMerges, replaceRows, writeRows } from "./write";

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

      throw new RefusalError(`${reason} --skip ${table.label} leaves the table alone`, { cause: error, code: "BREAKS_RULE" });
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
      code: "CHANGED_SINCE_MERGE",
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
      code: "CHANGED_SINCE_MERGE",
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

      throw new RefusalError(what, { cause: error, code: "CHANGED_SINCE_MERGE" });
    }

    const counts = await countRows(target, change);

    if (counts.deleted + counts.inserted + counts.updated > 0) {
      undone.push({ table: change.table.label, ...counts });
    }
  }

  return undone;
}

/** What happened to a row since the merge, in a word or by the columns that changed. */
function howChanged({ kind, values }: Found["conflict"]): string {
  if (kind === "changed-deleted") {
    return "deleted";
  }

  return kind === "both-added" ? "added" : values.map(({ column }) => column).join(", ");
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

  return (await dataConflicts(target, change)).map(({ conflict }) => `${table.label} ${conflict.key.join("/")} (${howChanged(conflict)})`);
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
  /** All the starting copies: those of other branches say what was merged after it. */
  others: Pick<StartCopy, "dbName" | "usedBy">[];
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

type UsedStart = Pick<StartCopy, "dbName" | "usedBy">;

/** What the starting copy `dbName` keeps, of a merge that can say what it brought and into which database. */
interface Kept extends UsedStart {
  catalog: Catalog;
  record: MergeRecord;
}

/** Without those of a copy that a fork has of what another branch keeps. */
async function readKept(connectionString: string, starts: UsedStart[]): Promise<Kept[]> {
  const found: Kept[] = [];

  for (const { dbName, usedBy } of starts) {
    await withClients(connectionString, [dbName], async (start) => {
      const record = await readRecord(start);

      if (record?.source !== undefined && usedBy.some((name) => name === record.source || name === record.into)) {
        found.push({ catalog: await readCatalog(start), dbName, record, usedBy });
      }
    });
  }

  return found;
}

/** Whether base is another database now than the one that was merged into. What takes the place of a branch's has what that had. */
async function isReplaced(target: Client, { database, into }: MergeRecord, usedBy: string[]): Promise<boolean> {
  return (
    database !== undefined && !usedBy.includes(into) && database !== (await queryRow<{ database: string }>(target, POINT_SQL)).database
  );
}

/**
 * What makes that the merge of `counts` can't be undone in `one`, by what `other` keeps of it. Without the tables that can be Drizzle's log
 * and got nothing from that merge: Drizzle can have made or changed those since.
 */
function differencesSince(counts: MergeRecord["counts"], ...sides: Parameters<typeof catalogDifferences>): string[] {
  const written = new Set(counts.map(({ name }) => name));
  const isLog = ({ types }: Table): boolean => isDrizzleLogShape([...types].map(([column, type]) => `${plain(column)} ${type}`));

  const [one, other] = sides.map(({ catalog, name }) => ({
    catalog: { ...catalog, tables: new Map([...catalog.tables].filter(([key, table]) => written.has(key) || !isLog(table))) },
    name,
  }));

  return catalogDifferences(one, other);
}

/** The one of `found` that went into `into` at `mergedAt`; undefined when it can't be undone there, whatever was changed since. */
async function findKept(target: Client, catalog: Catalog, found: Kept[], into: string, mergedAt: string): Promise<Kept | undefined> {
  const merge = found.find(({ record }) => record.into === into && record.mergedAt === mergedAt);

  const isSame =
    merge && differencesSince(merge.record.counts, { catalog, name: into }, { catalog: merge.catalog, name: merge.dbName }).length === 0;

  return isSame && !(await isReplaced(target, merge.record, merge.usedBy)) ? merge : undefined;
}

/**
 * The merges that can be undone, in either direction, the newest first. For each database they end at one that can't be, as an
 * undo has to know what every later merge brought.
 */
export async function keptMerges(connectionString: string, starts: UsedStart[]): Promise<KeptMerge[]> {
  const found = await readKept(connectionString, starts);
  const merges: KeptMerge[] = [];

  for (const into of new Set(found.map(({ record }) => record.into))) {
    await withClients(connectionString, [into], async (target) => {
      const catalog = await readCatalog(target);

      for (const mergedAt of (await readMerges(target)).toReversed()) {
        const merge = await findKept(target, catalog, found, into, mergedAt);

        if (merge === undefined) {
          return;
        }

        const tables = merge.record.counts.map(({ name: _, ...table }) => table);

        merges.push({
          from: String(merge.record.source),
          into,
          mergedAt,
          tables: tables.filter((table) => table.deleted + table.inserted + table.updated > 0),
        });
      }
    });
  }

  return merges.toSorted((a, b) => b.mergedAt.localeCompare(a.mergedAt));
}

/**
 * The rows in which `later` changed the same as `mine`, or that both added or deleted. `before` and `after` are in `mine` as the
 * merge left them and as they were, and in `later` as its branch began and as it has them.
 */
async function changedByBoth(target: Client, mine: Change, later: Change): Promise<string[]> {
  const { compared, key, label, touched } = mine.table;

  if (key.length === 0) {
    const contents = ({ after, before, table }: Change): string =>
      `SELECT content::text AS content FROM ${contentCounts(before, table)} b FULL JOIN ${contentCounts(after, table)} a USING (content)
        WHERE b.rows IS DISTINCT FROM a.rows`;

    const rows = await queryRows<{ content: string }>(target, `${contents(mine)} INTERSECT ${contents(later)} ORDER BY content`);

    return rows.map(({ content }) => `${label} ${content}`);
  }

  const both = compared
    .filter((column) => !touched.includes(column))
    .map((column) => {
      const differ = [
        ["l", "w"],
        ["a", "b"],
      ].map(([one, other]) => `NOT (${sameValue(`${one}.${column}`, `${other}.${column}`)})`);

      return `CASE WHEN ${differ.join(" AND ")} THEN ${target.escapeLiteral(column)} END`;
    });

  const names = key.map(({ name }) => `coalesce(l.${name}, w.${name})`);

  const rows = await queryRows<{ columns: string[]; how: string | null; key: string[] }>(
    target,
    `SELECT ARRAY[${names.map((name) => `${name}::text`).join(", ")}] AS key, c.columns,
      CASE WHEN w.${key[0].name} IS NULL THEN 'added' WHEN l.${key[0].name} IS NULL THEN 'deleted' END AS how
      FROM (${mine.before} l FULL JOIN ${mine.after} w ON ${sameKey("l", "w", key)})
      JOIN (${later.before} b FULL JOIN ${later.after} a ON ${sameKey("b", "a", key)})
        ON ${key.map(({ equals, name }, index) => `coalesce(b.${name}, a.${name}) ${equals} ${names[index]}`).join(" AND ")}
      CROSS JOIN LATERAL (SELECT array_remove(ARRAY[${both.join(", ")}]::text[], NULL) AS columns) c
      WHERE c.columns <> '{}' ORDER BY ${names.join(", ")}`
  );

  return rows.map(({ columns, how, key: id }) => `${label} ${id.join("/")} (${how ?? columns.map(plain).join(", ")})`);
}

/**
 * Refuses when a merge of `later` changed the same as `changes`. The start of its branch has that already, so it would not come
 * over again, and the next merge the other way would take it out of the branch.
 */
async function assertOnlyHere(
  target: Client,
  catalog: Catalog,
  changes: Map<string, Change>,
  { connectionString, later, others, target: targetDb }: UndoRequest & { later: string[] }
): Promise<void> {
  const found = later.length > 0 ? await readKept(connectionString, others) : [];
  const merges: Kept[] = [];

  // The newest first: that is the one to undo first.
  for (const mergedAt of later.toReversed()) {
    const merge = await findKept(target, catalog, found, targetDb, mergedAt);

    if (merge === undefined) {
      throw new RefusalError(
        `a later merge into ${targetDb} can't be undone any more. Whether it changed the same can't be told, so this one can't be undone either`,
        { code: "UNDO_LOST" }
      );
    }

    merges.push(merge);
  }

  for (const { dbName, record } of merges) {
    const rows = await withClients(connectionString, [dbName], async (start) => {
      const both: string[][] = [];

      for (const [number, { name }] of record.counts.entries()) {
        const mine = changes.get(name);

        if (mine !== undefined) {
          const change = changeOf(mine.table, changes.size);

          await createRows(target, mine.table, [change.before, change.after]);
          await copyTable(start, kept(number).before, target, change.before, mine.table);
          await copyTable(start, kept(number).after, target, change.after, mine.table);
          both.push(await changedByBoth(target, mine, change));
          await target.query(`DROP TABLE ${change.before}, ${change.after}`);
        }
      }

      return both.flat();
    });

    if (rows.length > 0) {
      throw new RefusalError(
        `${record.source} was merged after it and changed the same, so undoing this merge would lose that: ${named(rows)}. Undo that merge first`,
        { code: "CHANGED_SINCE_MERGE" }
      );
    }
  }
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
    const usedBy = starts[0]?.usedBy ?? [];
    const record = usedBy.includes(branch) ? await readRecord(start) : null;

    if (record?.into !== targetDb || record.mergedAt !== mergedAt) {
      throw new RefusalError(
        `the last merge into ${targetDb} can't be undone any more: that needs what ${branch} kept of it, which goes with its next merge or migration, with \`reset\`, \`rm\` or \`promote\`, and when a checkpoint of before the merge is restored`,
        { code: "UNDO_LOST" }
      );
    }

    const [catalog, startCatalog] = [await readCatalog(target), await readCatalog(start)];
    const differences = differencesSince(record.counts, { catalog, name: targetDb }, { catalog: startCatalog, name: "the merge" });

    if (differences.length > 0) {
      throw new RefusalError(`the tables changed since the merge, so it can't be undone: ${differences.join("; ")}`, {
        code: "TABLES_DIFFER",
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

    // It writes whole rows, so a column that came while it waited for the locks would be emptied.
    if (!isSameCatalog(catalog, await readCatalog(target))) {
      throw new RefusalError(`the tables of ${targetDb} changed just now, so nothing was undone. Try again`, {
        code: "CHANGED_MEANWHILE",
      });
    }

    const merges = await readMerges(target);

    if (!merges.includes(mergedAt) || (await isReplaced(target, record, usedBy))) {
      throw new RefusalError(`${targetDb} was replaced since the merge or got another comment, so that can't be undone any more`, {
        code: "UNDO_LOST",
      });
    }

    await assertOnlyHere(target, catalog, changes, { ...request, later: merges.slice(merges.indexOf(mergedAt) + 1) });
    const undone = await takeBack(target, catalog, changes);

    // The starts first: should this stop before the target commits, undoing it again does the same to them once more.
    for (const [index, { dbName, usedBy: users }] of starts.entries()) {
      const client = clients[index];

      await client.query("BEGIN");

      for (const [{ table }, rows] of copies) {
        await replaceRows(client, table, [rows.after, rows.before], rows.before);
      }

      // A merge by an earlier Branchkit did not keep all of it.
      await client.query(`${CREATE_STATE_SQL} CREATE TABLE IF NOT EXISTS ${U}.known_rows (LIKE ${S}.known_rows);
        ${REMEMBERED.map((name) => `TRUNCATE ${S}.${name}; INSERT INTO ${S}.${name} TABLE ${U}.${name};`).join(" ")}`);

      await writePoints(client, { branch, start: dbName, users }, pointsOf(record.start));
      await client.query("COMMIT");
    }

    await forgetMerge(target, targetDb, mergedAt);
    await target.query("COMMIT");

    for (const client of clients) {
      await client.query(`DROP SCHEMA ${U} CASCADE`);
    }

    return undone;
  });
}
