/** Works out what a merge does to the target, in a transaction that the caller commits or undoes. */
import type { Client } from "pg";

import { plain, type Catalog } from "./catalog";
import type { Change } from "./changes";
import { brokenChecks, brokenReferences, duplicates } from "./checks";
import {
  compareVersions,
  type Conflict,
  countRows,
  dataConflicts,
  type Found,
  leaveOut,
  planRows,
  readVersions,
  type RowCounts,
  settle,
  type Side,
  type Take,
} from "./classify";

/** What happens to one table. */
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
      const columns = conflict.kind === "still-used" ? [] : (conflict.because?.columns ?? []);
      conflict.values = (versions.get(number) ?? [])
        .map((value) => ({ ...value, column: plain(value.column) }))
        .filter(({ column }) => columns.includes(column));
    }
  }
}

/**
 * Fills `merged`, `gone` and `added` of every change. What the source did to a row where nobody chose a side is
 * left out, and stays in the conflicts it returns with `taken` null: the merge can't be written then. `replaced`: the
 * tables for which the source is another database than the one that the target was merged into.
 */
export async function planChanges(
  target: Client,
  catalog: Catalog,
  changes: Map<string, Change>,
  replaced: Set<string>,
  take: Take
): Promise<{ conflicts: Conflict[]; tables: TablePlan[] }> {
  const conflicts: Conflict[] = [];
  for (const change of changes.values()) {
    await compareVersions(target, change, replaced.has(change.table.name));
    const found = await dataConflicts(target, change);
    for (const one of found) {
      one.conflict.taken = sideOf(take, one);
      conflicts.push(one.conflict);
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
    const found = rules.filter((one) => !open.has(ruleKey(one)));
    await describeBroken(target, found);
    const left = new Map<Change, number[]>();
    for (const one of found) {
      one.conflict.taken = sideOf(take, one);
      conflicts.push(one.conflict);
      if (one.conflict.taken === null) {
        open.add(ruleKey(one));
      } else {
        left.set(one.change, [...(left.get(one.change) ?? []), one.number]);
        more = true;
      }
    }
    for (const [change, numbers] of left) {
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
  return { conflicts, tables };
}
