/**
 * Merges what one database changed into another: the changes of a branch into base, or those of
 * base into a branch. Both began with the same data, which is still there in a database of its own
 * ("the start"), so what each side changed since can be told apart, column by column.
 *
 * - An id never changes. What can't keep its number stays behind, see ./stays.
 * - What both sides changed is a conflict. Nothing is written while one is open.
 * - The target is written in one transaction. Then the start becomes what the source is now, so
 *   the next merge brings only what is new.
 */
import { createHash } from "node:crypto";

import { CodedError, RefusalError } from "@branchkit/core/errors";
import { dataDiffTableName } from "@branchkit/core/promote-presentation";
import type { MergeStart } from "@branchkit/core/worktree-ops";
import type { Client } from "pg";

import { readShared } from "../shared-counters";
import { freshSql, isOutdated, POINT_SQL, queryRow } from "../snapshot-sync";
import { type Catalog, catalogDifferences, type CatalogOptions, findTable, isSameCatalog, plain, qualified, readCatalog } from "./catalog";
import { type Change, changeOf, loadChange } from "./changes";
import { assertReferences } from "./checks";
import type { Conflict, Take } from "./classify";
import { findLooseIds, type LooseId } from "./loose-ids";
import { findDoubled } from "./migrated-rows";
import { planChanges, type TablePlan } from "./plan";
import { queryRows, withClients } from "./session";
import {
  addIds,
  CREATE_STATE_SQL,
  type MergeSide,
  type KnownRow,
  noteBase,
  noteLeftOut,
  type Point,
  pointsOf,
  noteReserving,
  readIds,
  readKnownRows,
  readOwnColumns,
  readReplaced,
  readReserving,
  type RowId,
  settleIds,
  writePoints,
} from "./state";
import {
  createOwnIds,
  findMoved,
  findReserved,
  followCounters,
  type HeldReference,
  leaveBehind,
  markNew,
  readCounters,
  reserveIds,
  type StayedRow,
} from "./stays";
import { moveStart } from "./undo";
import { brokenRule, keepQuiet, keepsOldRows, keptIds, lockTables, noteMerge, readNotes, writeRows } from "./write";

export interface MergeRequest {
  base: string;
  branch: string;
  connectionString: string;
  /** Whose changes to bring over. */
  from: MergeSide;
  logs?: CatalogOptions["logs"];
  /** `skip` of earlier merges. A table that is not there any more is passed over. */
  remembered?: string[];
  /** Ends the search for changes before the next table. */
  signal?: AbortSignal;
  skip?: string[];
  start: MergeStart;
}

export interface MergePlan {
  conflicts: Conflict[];
  /** The same for two plans only when they do the same: with the same values, conflicts, rows that stay behind and warnings. */
  digest: string;
  held: HeldReference[];
  loose: LooseId[];
  stayed: StayedRow[];
  /** What happens to the target's tables. */
  tables: TablePlan[];
  warnings: string[];
}

export interface Merge {
  /** Base was replaced since the branch was merged into it: what that brought over can be missing there. */
  isReplaced: boolean;
  /** What the merge would do now, with each of `takes` for the conflicts, all by the same state of the target. Changes nothing. */
  plan<Takes extends Take[]>(...takes: Takes): Promise<{ [K in keyof Takes]: MergePlan }>;
  /**
   * Does it, unless that leaves a conflict open, or gives one that is not in `shown`: `merged` is then false. With `isExact`,
   * also when it would do anything else than `shown`.
   */
  write(take: Take, shown: MergePlan, isExact: boolean): Promise<MergePlan & { merged: boolean }>;
}

/** One consistent view of the source, in a transaction it leaves open. */
interface SourceView {
  catalog: Catalog;
  /** Per table, SQL that is true for a row of `t` that can differ from the start; null when that can't be told. */
  isFresh(table: string): string | null;
  now: Point;
}

/**
 * The tables are locked before the view is fixed: a TRUNCATE between the two would make a table look empty that
 * is not. `since`: when the source and the start had the same rows, as far as is known.
 */
async function viewSource(source: Client, side: MergeSide, since: Point | null, options: CatalogOptions): Promise<SourceView> {
  const before = await readCatalog(source, options);

  await source.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
  const names = [...before.tables.values()].map(({ from }) => from);

  if (names.length > 0) {
    await source.query(`LOCK TABLE ${names.join(", ")} IN ACCESS SHARE MODE`);
  }

  const point = await queryRow<{ database: string; next: string; xid: string }>(source, POINT_SQL);
  const catalog = await readCatalog(source, options);

  if ([...catalog.tables.keys()].join(",") !== [...before.tables.keys()].join(",")) {
    throw new CodedError("tables were created or dropped just now. Try again", { code: "CHANGED_MEANWHILE" });
  }

  // Base can be replaced by another database with the same name. A worktree's can't without losing its start.
  const now: Point = { database: side === "base" ? point.database : point.database.split("/")[0], xid: BigInt(point.xid) };
  const next = BigInt(point.next);

  if (since === null || isOutdated(since, now.database, next)) {
    return { catalog, isFresh: () => null, now };
  }

  // Altering a table can change its rows without saying so in them, and so can giving it or its schema another's name.
  const fresh = (xmin: string): string => freshSql(xmin, since.xid, next);

  const altered = await queryRows<{ name: string; schema: string }>(
    source,
    `SELECT n.nspname AS schema, c.relname AS name FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE ${fresh("c.xmin")} OR ${fresh("n.xmin")} OR EXISTS (SELECT FROM pg_attribute a WHERE a.attrelid = c.oid AND a.attnum > 0 AND ${fresh("a.xmin")})`
  );

  const unsure = new Set(altered.map(({ name, schema }) => qualified(schema, name)));

  return { catalog, isFresh: (table) => (unsure.has(table) || catalog.tables.get(table)?.partitioned ? null : fresh("t.xmin")), now };
}

/** What `fn` makes of each of `items`, without those it refuses. Exported for tests. */
export function known<T, R>(items: T[], fn: (item: T) => R): R[] {
  return items.flatMap((item) => {
    try {
      return [fn(item)];
    } catch (error) {
      if (error instanceof RefusalError) {
        return [];
      }

      throw error;
    }
  });
}

/** A change to the target that Postgres refused, in words that say what to do. */
function explain(error: unknown, target: string): unknown {
  const rule = brokenRule(error);

  if (rule === null) {
    return error;
  }

  const what = `the merged rows of ${rule.table} would break ${rule.name} in ${target}, so nothing was changed.`;
  const words = [what, rule.rows, "Change one of the two rows, and merge again"].filter((part) => part !== "");

  return new RefusalError(words.join(" "), { cause: error, code: "BREAKS_RULE" });
}

const conflictKey = ({ taken: _, ...conflict }: Conflict): string => JSON.stringify(conflict);

/** What a warning about ids says, without which of them is the example: that can be any. */
const looseKey = ({ column, of, rows, table }: LooseId): string => JSON.stringify({ column, of: of.toSorted(), rows, table });

/**
 * Whether `settled` has a conflict or a warning that `open` lacks, which is the same merge with its conflicts open. A row is held
 * against the rules of the tables only once its conflict is settled, and one that then stays behind can be what others point at.
 */
export function bringsUpMore(open: MergePlan, settled: MergePlan): boolean {
  const seen = new Set([...open.conflicts.map(conflictKey), ...open.loose.map(looseKey)]);

  return [...settled.conflicts.map(conflictKey), ...settled.loose.map(looseKey)].some((one) => !seen.has(one));
}

/** `about`: what else tells one plan from another. */
function digestOf({ conflicts, held, loose, stayed, tables, warnings }: Omit<MergePlan, "digest">, about: string[]): string {
  // Postgres gives some of these in any order.
  const ids = loose.map(looseKey);
  const lists = [about, conflicts, held, ids, stayed, tables, warnings].map((list) => list.map((one) => JSON.stringify(one)).sort());

  return createHash("sha256").update(JSON.stringify(lists)).digest("hex");
}

/**
 * What no merge brings over or up to date, as warnings. `stale` is only for a merge that writes something: that is what
 * makes a materialized view out of date.
 */
async function leftAsItIs(
  sides: Record<"source" | "start" | "target", Client> & Record<"sourceDb" | "targetDb", string>
): Promise<Record<"always" | "stale", string[]>> {
  const { source, sourceDb, start, target, targetDb } = sides;
  const { files } = await queryRow<{ files: boolean }>(source, "SELECT EXISTS (SELECT FROM pg_largeobject_metadata) AS files");
  const { views } = await queryRow<{ views: boolean }>(target, "SELECT EXISTS (SELECT FROM pg_matviews) AS views");

  return {
    always: [
      ...(files ? [`${sourceDb} has large objects. Those are not merged`] : []),
      ...(await findMoved(source, start)).map((name) => `${sourceDb} moved the sequence ${name}. That is not merged`),
    ],
    stale: views ? [`${targetDb} has materialized views. Those are not refreshed`] : [],
  };
}

/** Whether a merge can match the tables of all `databases`, or refuses with TABLES_DIFFER. Only reads. */
export function haveSameTables(connectionString: string, databases: string[], logs?: CatalogOptions["logs"]): Promise<boolean> {
  return withClients(connectionString, databases, async (...clients) => {
    const [first, ...others] = await Promise.all(clients.map((client) => readCatalog(client, { logs })));

    return others.every((other) => catalogDifferences({ catalog: first, name: "" }, { catalog: other, name: "" }).length === 0);
  });
}

/** Runs `fn` with the merge, whose changes are loaded once. Runs inside core's lock on the branch: nothing else may use the start. */
export function withMerge<T>(request: MergeRequest, fn: (merge: Merge) => Promise<T>): Promise<T> {
  const { base, branch, connectionString, from, logs, remembered = [], signal, skip = [], start: mergeStart } = request;
  const [sourceDb, targetDb] = from === "branch" ? [branch, base] : [base, branch];
  const into: MergeSide = from === "branch" ? "base" : "branch";

  return withClients(connectionString, [mergeStart.dbName, sourceDb, targetDb], async (start, source, target) => {
    await keepQuiet(start, target);
    await start.query(CREATE_STATE_SQL);
    const points = pointsOf(mergeStart);
    const own = await readOwnColumns(start);
    const options = { logs, own };
    const catalog = await readCatalog(target, options);
    const view = await viewSource(source, from, points[from], options);

    const differences = catalogDifferences({ catalog, name: targetDb }, { catalog: view.catalog, name: sourceDb });

    if (differences.length > 0) {
      throw new RefusalError(`${sourceDb} and ${targetDb} don't have the same tables, and a merge needs that: ${differences.join("; ")}`, {
        code: "TABLES_DIFFER",
      });
    }

    const outdated = catalogDifferences(
      { catalog, name: targetDb },
      { catalog: await readCatalog(start, options), name: "the data the branch began with" }
    );

    if (outdated.length > 0) {
      throw new RefusalError(
        `the tables changed since ${branch} began, in a way that no migration tells, so its changes can't be told apart: ${outdated.join("; ")}`,
        { code: "TABLES_DIFFER" }
      );
    }

    const nameOf = (typed: string): string => findTable(catalog, typed).name;
    const logNames = new Set(logs?.logs.flatMap((log) => [dataDiffTableName(log), `${log.schema}.${log.table}`]));
    // Drizzle's log is left out as it is. Until a migration in it was known, it had to be skipped by its name.
    const skipped = new Set([...skip.filter((typed) => !logNames.has(typed)).map(nameOf), ...known(remembered, nameOf)]);
    const loader = { source, start, target };
    const { database } = await queryRow<{ database: string }>(from === "base" ? source : target, POINT_SQL);
    const idsOf = { base: database, branch: "branch" };
    const replaced = await readReplaced(start, database);
    const knownRows = await readKnownRows(start, from);
    const deleted = from === "base" && replaced.size > 0 ? await readKnownRows(start, "deleted") : [];

    /** Of these, base can have an older version than the branch brought there. */
    const older = new Map(
      from === "base" ? [...replaced].map((name) => [name, deleted.filter(({ table }) => table === name).map(({ id }) => id)]) : []
    );

    const looked = [...catalog.tables.keys()].filter((name) => !skipped.has(name));
    const same: string[] = [];
    const loaded = new Map<string, Change>();
    const leftOut = new Map<string, Change>();

    for (const [index, table] of [...catalog.tables.values()].entries()) {
      const change = changeOf(table, index);
      const isSkipped = skipped.has(table.name);

      // Of a skipped table only its new rows matter, to what points at them.
      if (isSkipped && !catalog.foreignKeys.some(({ child, parent }) => parent === table.name && !skipped.has(child))) {
        continue;
      }

      signal?.throwIfAborted();

      if (await loadChange(loader, change, view.isFresh(table.name))) {
        await markNew(loader, change);
        (isSkipped ? leftOut : loaded).set(table.name, change);

        if (table.obstacle !== null && !isSkipped) {
          throw new RefusalError(
            `${table.label} has changes, but it ${table.obstacle}, so they can't be merged. --skip ${table.label} leaves it alone`,
            { code: "TABLE_NOT_MERGEABLE" }
          );
        }
      } else if (!isSkipped) {
        same.push(table.name);
      }
    }

    if (from === "base") {
      await noteBase(start, from, same, database);
    }

    const isReplaced = [...(from === "base" ? loaded : catalog.tables).keys()].some((name) => replaced.has(name) && !skipped.has(name));
    const asItIs = await leftAsItIs({ source, sourceDb, start, target, targetDb });

    const warnings = [
      ...[...catalog.tables.values()].flatMap(({ columns, compared, label, name }) =>
        (skipped.has(name) ? [] : columns)
          .filter((column) => !compared.includes(column))
          .map((column) => `a migration gave ${label}.${plain(column)} other values in every database, so ${targetDb} keeps its own`)
      ),
      ...(isReplaced
        ? [
            `${base} was replaced since ${branch} was merged into it, so ${
              from === "base" ? "it can be older: what it changed or lacks is a conflict" : "what came over then can be missing there"
            }`,
          ]
        : []),
      ...asItIs.always,
      ...((await readNotes(target)) === null
        ? [`${targetDb} has a comment of its own, which branchkit leaves alone, so this can't be undone`]
        : []),
    ];

    const sharedFrom = await readShared(from === "branch" ? source : target);
    const counters = await readCounters(source);

    const given = (table: string, column: string): string | null => {
      const filled = view.catalog.tables.get(table)?.counters.find((counter) => counter.column === column);

      return counters.find(({ name }) => name === filled?.sequence)?.last ?? null;
    };

    // Nothing more to read there: its tables are not kept locked while somebody thinks about the plan.
    await source.query("COMMIT");

    /** What a merge reserved that was stopped before it could note so. */
    const stoppedIds = async (): Promise<RowId[]> => findReserved(target, catalog, await readReserving(start, idsOf[into]));

    /** Everything up to writing, in the target's transaction. */
    async function work(changes: Map<string, Change>, take: Take): Promise<{ left: KnownRow[]; plan: MergePlan }> {
      const { held, numbers, stayed } = await leaveBehind(target, changes, leftOut, catalog.foreignKeys, sharedFrom);

      const doubled = (await findDoubled(target, start, changes.values())).map(
        (row) => `a migration added ${row} to both databases, with another key in each, so ${targetDb} can have it twice now`
      );

      const {
        hashes,
        left,
        numbers: others,
        ...planned
      } = await planChanges(target, catalog, changes, { known: knownRows, replaced: older, take });

      const loose = await findLooseIds(target, catalog, changes.values(), [...numbers, ...others]);
      const stale = planned.tables.length > 0 ? asItIs.stale : [];
      const plan = { ...planned, held, loose, stayed: [...stayed, ...planned.stayed], warnings: [...warnings, ...doubled, ...stale] };

      return { left, plan: { ...plan, digest: digestOf(plan, [`${sourceDb} into ${targetDb}`, ...hashes]) } };
    }

    return fn({
      isReplaced,
      plan: async <Takes extends Take[]>(...takes: Takes) => {
        await target.query("BEGIN ISOLATION LEVEL REPEATABLE READ");

        try {
          await createOwnIds(target, [...(await readIds(start, idsOf[into])), ...(await stoppedIds())]);
          await target.query("SAVEPOINT planned");
          const plans: MergePlan[] = [];

          for (const take of takes) {
            plans.push((await work(new Map(loaded), take)).plan);
            await target.query("ROLLBACK TO SAVEPOINT planned");
          }

          return plans as { [K in keyof Takes]: MergePlan };
        } finally {
          await target.query("ROLLBACK");
        }
      },

      write: async (take, shown, isExact) => {
        if (loaded.size === 0) {
          await noteLeftOut(start, from, looked, []);

          return { ...shown, merged: true };
        }

        const changes = new Map(loaded);
        let isWritten = false;

        await target.query("BEGIN");

        try {
          await lockTables(target, catalog, changes);

          if (!isSameCatalog(catalog, await readCatalog(target, options))) {
            throw new RefusalError(`the tables of ${targetDb} changed just now, so nothing was merged. Try again`, {
              code: "CHANGED_MEANWHILE",
            });
          }

          await settleIds(start, idsOf[into], await stoppedIds());
          await createOwnIds(target, await readIds(start, idsOf[into]));
          // Kept whatever happens next: the counters don't go back when this transaction is undone.
          const note = (ids: RowId[]): Promise<void> => noteReserving(start, idsOf[into], ids);

          await settleIds(start, idsOf[into], await reserveIds(target, changes, catalog.foreignKeys, sharedFrom, given, note));
          const { left, plan } = await work(changes, take);
          const seen = new Set(shown.conflicts.map(conflictKey));
          const isOther = isExact && plan.digest !== shown.digest;

          if (isOther || plan.conflicts.some((conflict) => conflict.taken === null || !seen.has(conflictKey(conflict)))) {
            await target.query("ROLLBACK");

            return { ...plan, merged: false };
          }

          if (changes.size === 0 && plan.conflicts.length === 0) {
            await target.query("ROLLBACK"); // So the merge before this one can still be undone.
            await noteLeftOut(start, from, looked, left);

            return { ...plan, merged: true };
          }

          await followCounters(target, catalog, changes.values(), given);

          for (const change of changes.values()) {
            await writeRows(target, change);
          }

          await assertReferences({ catalog, changes, target });
          const mergedAt = new Date().toISOString();

          // Settling a conflict says what the next merges do, so that can be undone as well.
          await noteMerge(target, targetDb, mergedAt, plan.tables.length + plan.conflicts.length > 0 ? sourceDb : null);

          await start.query("BEGIN");
          const now = { ...points };

          if (plan.stayed.length === 0 && plan.held.length === 0 && skipped.size === 0) {
            now[from] = view.now;
          }

          for (const change of changes.values()) {
            // A new base may never have had the row, and can give its number to another one.
            if (from === "branch" || !replaced.has(change.table.name)) {
              await addIds(start, idsOf[from], await keptIds(target, change));
            }

            if (await keepsOldRows(target, change)) {
              now[into] = null;
            }
          }

          await moveStart(start, target, [...changes.values()], {
            from,
            into: targetDb,
            mergedAt,
            source: sourceDb,
            start: mergeStart,
            tables: plan.tables,
          });

          await noteLeftOut(start, from, looked, left);
          await noteBase(start, from, [...(from === "base" ? loaded : changes).keys()], database);
          // Should this stop between the two, the next merge finds the target's rows as they should be, and moves the start.
          await target.query("COMMIT");
          isWritten = true;
          // Now the target's comment can be written. A column with other values in every database makes no old row the same.
          await writePoints(start, { branch, start: mergeStart.dbName }, own.size > 0 ? { base: null, branch: null } : now);
          await start.query("COMMIT");

          return { ...plan, merged: true };
        } catch (error) {
          await Promise.all([start, target].map((client) => client.query("ROLLBACK").catch(() => {})));

          if (isWritten) {
            throw new CodedError(
              `${targetDb} has the changes, but that could not be noted (${(error as Error).message}). Merge once more, which changes nothing there`,
              { cause: error, code: "MERGE_NOT_NOTED" }
            );
          }

          throw explain(error, targetDb);
        }
      },
    });
  });
}
