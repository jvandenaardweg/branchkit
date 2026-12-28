/** Works out what a merge does to the target, in a transaction that the caller commits or undoes. */
import type { Client } from "pg";

import { plain, type Catalog } from "./catalog";
import { type Change, hasRows } from "./changes";
import { brokenChecks, brokenReferences, duplicates } from "./checks";
import {
  askForDeleted,
  compareVersions,
  type Conflict,
  countRows,
  dataConflicts,
  forgetRows,
  type Found,
  hashRows,
  leaveOut,
  ownRows,
  planRows,
  readVersions,
  type RowCounts,
  settle,
  type Side,
  type Take,
} from "./classify";
import type { KnownRow, RowId } from "./state";
import type { StayedRow } from "./stays";

export interface TablePlan extends RowCounts {
  table: string;
}

/** Which side `take` gives a conflict. When only the target's can be used, choosing the source's means that one as well. */
function sideOf(take: Take, { conflict }: Found): Side | null {
  const side = take(conflict);

  return side !== null && conflict.oneSided ? "target" : side;
}

const ruleKey = ({ change, conflict, number }: Found): string =>
  JSON.stringify([change.table.name, number, conflict.kind, conflict.because]);

/** Fills in the versions of the values that the rules in `found` are about. */
async function describeBroken(target: Client, found: Found[]): Promise<void> {
  for (const change of new Set(found.map((one) => one.change))) {
    const ours = found.filter((one) => one.change === change);

    const versions = await readVersions(
      target,
      change,
      ours.map(({ number }) => number)
    );

    for (const { conflict, number } of ours) {
      // The columns of `because` are this row's own, unless other rows point at it.
      conflict.values = (versions.get(number) ?? [])
        .map((value) => ({ ...value, column: plain(value.column) }))
        .filter(({ column }) => conflict.kind !== "still-used" && conflict.because?.columns.includes(column));
    }
  }
}

/** Why the target can't take a row, when that is not for its number. */
export function reasonOf({ because = { columns: [], table: "" }, kind }: Conflict): string {
  const columns = because.columns.join(", ");

  switch (kind) {
    case "broken-check":
      return `it breaks the rule ${because.rule}`;
    case "duplicate":
      return `its ${columns} is taken`;
    case "missing-parent":
      return `its ${columns} points at a row that is not there`;
    case "still-used":
      return `${because.table}.${columns} points at it`;
    default:
      return "both changed how many there are of it";
  }
}

/** A row that the target can't take. */
interface LeftOut {
  counted: string | null;
  known: KnownRow;
  stayed: StayedRow;
}

const idOf = ({ id, table, version }: KnownRow): string => JSON.stringify([table, id, version]);

export interface PlanOptions {
  /** The rows of the source that the target could not take before. While they stay the same, that is no question any more. */
  known: KnownRow[];
  /** Per table for which the source is another database than the one that the target was merged into: the rows that the target deleted before that. */
  replaced: Map<string, string[]>;
  take: Take;
}

export interface Planned {
  conflicts: Conflict[];
  /** What the source changed, as a hash per table. */
  hashes: string[];
  /** What to know again of the rows in `stayed`. */
  left: KnownRow[];
  /** The numbers of the new ones of them. */
  numbers: RowId[];
  stayed: StayedRow[];
  tables: TablePlan[];
}

/**
 * Fills `merged`, `gone` and `added` of every change. What the source did to a row where nobody chose a side is
 * left out, and stays in the conflicts it returns with `taken` null: the merge can't be written then.
 *
 * What the target can't take is no change of the source any more afterwards, so that the start doesn't get it either. With
 * it in the start, the next merge the other way would take the target for the one that deleted it.
 */
export async function planChanges(
  target: Client,
  catalog: Catalog,
  changes: Map<string, Change>,
  { known, replaced, take }: PlanOptions
): Promise<Planned> {
  const conflicts: Conflict[] = [];
  const hashes: string[] = [];
  const left = new Map<Change, Map<number, LeftOut>>();
  const before = new Set(known.map(idOf));
  const isKnown = (row: LeftOut | undefined): boolean => row !== undefined && before.has(idOf(row.known));

  /** What the source keeps to itself when the target's version is used. */
  async function leftOutIn(found: Found[]): Promise<Map<Found, LeftOut>> {
    const rows = new Map<Found, LeftOut>();
    const oneSided = found.filter(({ conflict }) => conflict.oneSided);

    for (const change of new Set(oneSided.map((one) => one.change))) {
      const ours = oneSided.filter((one) => one.change === change);

      const own = await ownRows(
        target,
        change,
        ours.map(({ number }) => number)
      );

      for (const one of ours) {
        const row = own.get(one.number);

        if (row !== undefined) {
          const { counted, id, isNew, version } = row;
          const { key, table } = one.conflict;

          rows.set(one, {
            counted,
            known: { id, table: change.table.name, version },
            stayed: { isNew, key, reason: reasonOf(one.conflict), table },
          });
        }
      }
    }

    return rows;
  }

  function takeSide(one: Found, row: LeftOut | undefined): void {
    const { change, conflict, number } = one;

    conflict.taken = isKnown(row) ? "target" : sideOf(take, one);

    if (!isKnown(row)) {
      conflicts.push(conflict);
    }

    const rows = left.get(change) ?? new Map<number, LeftOut>();

    if (row !== undefined && conflict.taken !== null && !rows.has(number)) {
      left.set(change, rows.set(number, row));
    }
  }

  for (const change of changes.values()) {
    const deleted = replaced.get(change.table.name);

    await compareVersions(target, change, deleted !== undefined);

    if (deleted !== undefined && deleted.length > 0) {
      await askForDeleted(target, change, deleted);
    }

    const hash = await hashRows(target, change);

    if (hash !== null) {
      hashes.push(`${change.table.name} ${hash}`);
    }

    const found = await dataConflicts(target, change);
    const rows = await leftOutIn(found);

    for (const one of found) {
      takeSide(one, rows.get(one));
    }

    for (const side of ["source", "target"] as const) {
      const settled = found.filter(({ conflict }) => conflict.taken === side).map(({ number }) => number);

      if (settled.length > 0) {
        await settle(target, change, settled, side);
      }
    }

    await planRows(target, change);
  }

  // Leaving a row out can break a rule for another one: a line can't come over without its order.
  const open = new Set<string>();

  for (let more = true; more;) {
    more = false;

    const rules = [
      ...(await brokenReferences({ catalog, changes, target, written: false })),
      ...(await duplicates(target, changes.values())),
      ...(await brokenChecks(target, changes.values())),
    ];

    const broken = rules.filter((one) => !open.has(ruleKey(one)));
    const rows = await leftOutIn(broken);
    // Without those of before, there can be nothing left to ask.
    const again = broken.filter((one) => isKnown(rows.get(one)));
    const found = again.length > 0 ? again : broken;

    if (again.length === 0) {
      await describeBroken(target, found);
    }

    const settled = new Map<Change, number[]>();

    for (const one of found) {
      takeSide(one, rows.get(one));

      if (one.conflict.taken === null) {
        open.add(ruleKey(one));
      } else {
        const numbers = settled.get(one.change) ?? [];

        numbers.push(one.number);
        settled.set(one.change, numbers);
        more = true;
      }
    }

    for (const [change, numbers] of settled) {
      await leaveOut(target, change, numbers);
    }
  }

  const tables: TablePlan[] = [];

  for (const change of changes.values()) {
    const counts = await countRows(target, change);

    if (counts.deleted + counts.inserted + counts.updated > 0) {
      tables.push({ table: change.table.label, ...counts });
    }
  }

  const all: LeftOut[] = [];

  for (const change of changes.values()) {
    const rows = left.get(change);

    if (rows !== undefined) {
      for (const row of rows.values()) {
        all.push(row);
      }

      await forgetRows(target, change, [...rows.keys()]);

      if (!(await hasRows(target, change))) {
        changes.delete(change.table.name);
      }
    }
  }

  const numbers = all.flatMap(({ counted, known: { table }, stayed }) =>
    counted !== null && stayed.isNew ? [{ id: counted, table }] : []
  );

  return { conflicts, hashes, left: all.map((row) => row.known), numbers, stayed: all.map((row) => row.stayed), tables };
}
