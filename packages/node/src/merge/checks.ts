/**
 * The rules between rows. While a merge writes, Postgres checks no foreign key, and a unique rule only
 * once a row breaks it. So these checks look at the target as it would be: its rows without `gone`,
 * plus `added`.
 */
import type { Client } from "pg";

import { type Catalog, type ForeignKey, plain, type Table } from "./catalog";
import type { Change } from "./changes";
import { type Conflict, type Found, NUMBER } from "./classify";
import { hasRow, queryRows, rowKey, rowOrder, sameKey, sameRow, sameValue } from "./session";
import { pointsAt } from "./stays";

interface Check {
  catalog: Catalog;
  changes: Map<string, Change>;
  target: Client;
  /** The changes are in the tables already. */
  written: boolean;
}

/** SQL for whether the target ends up with a row `alias` of `table` for which `condition` holds. */
function endsUpWith(
  { changes, written }: Check,
  table: Table,
  alias: string,
  condition: string,
): string {
  const change = written ? undefined : changes.get(table.name);
  const stays = change ? ` AND NOT ${hasRow(change.gone, alias, table)}` : "";
  const there = `EXISTS (SELECT FROM ${table.from} ${alias} WHERE ${condition}${stays})`;
  return change
    ? `(${there} OR EXISTS (SELECT FROM ${change.added} ${alias} WHERE ${condition}))`
    : there;
}

/** The rows `alias` of `rows`, which are `added` or `gone`, for which `broken` is true. */
async function findBroken(
  target: Client,
  change: Change,
  rows: string,
  alias: string,
  broken: string,
  rule: Pick<Conflict, "because" | "kind">,
): Promise<Found[]> {
  const { table } = change;
  const found = await queryRows<{ key: string[]; number: number }>(
    target,
    `SELECT ${rowKey(alias, table)} AS key, ${alias}.${NUMBER}::int AS number FROM ${rows} ${alias} WHERE ${broken} ORDER BY ${rowOrder(alias, table)}`,
  );
  // Rows without a key can be there more than once, all with the number of their content.
  const byNumber = new Map(found.map((row) => [row.number, row]));
  return [...byNumber.values()].map(({ key, number }) => ({
    change,
    conflict: { ...rule, key, oneSided: true, table: table.label, taken: null, values: [] },
    number,
  }));
}

async function brokenForeignKey(check: Check, foreignKey: ForeignKey): Promise<Found[]> {
  const { catalog, changes, target, written } = check;
  const [child, parent] = [foreignKey.child, foreignKey.parent].map(
    (name) => catalog.tables.get(name) as Table,
  );
  const [childChange, parentChange] = [changes.get(child.name), changes.get(parent.name)];
  const because = { columns: foreignKey.childColumns.map(plain), table: child.label };
  const pointing = pointsAt("p", "c", foreignKey);
  const broken: Found[][] = [];
  if (childChange) {
    const isSet = foreignKey.childColumns
      .map((column) => `c.${column} IS NOT NULL`)
      .join(foreignKey.full ? " OR " : " AND ");
    // The target's row can point at nothing already, by a foreign key that is NOT VALID.
    const same = foreignKey.childColumns
      .map((column) => sameValue(`g.${column}`, `c.${column}`))
      .join(" AND ");
    const isRemoved = parentChange
      ? ` AND NOT EXISTS (SELECT FROM ${parentChange.gone} p WHERE ${pointing})`
      : "";
    const wasMissing = `EXISTS (SELECT FROM ${childChange.gone} g WHERE ${sameRow("g", "c", child)} AND ${same})${isRemoved}`;
    const isMissing = `(${isSet}) AND NOT ${endsUpWith(check, parent, "p", pointing)} AND NOT (${wasMissing})`;
    broken.push(
      await findBroken(target, childChange, childChange.added, "c", isMissing, {
        because,
        kind: "missing-parent",
      }),
    );
  }
  if (parentChange) {
    // Only by rows that stay as they are: one that comes over is without a parent, above.
    const stays = childChange && !written ? ` AND NOT ${hasRow(childChange.gone, "c", child)}` : "";
    const same = foreignKey.parentColumns
      .map((column, i) => `q.${column} ${foreignKey.parentEquals[i]} p.${column}`)
      .join(" AND ");
    const isUsed = `EXISTS (SELECT FROM ${child.from} c WHERE ${pointing}${stays}) AND NOT ${endsUpWith(check, parent, "q", same)}`;
    broken.push(
      await findBroken(target, parentChange, parentChange.gone, "p", isUsed, {
        because,
        kind: "still-used",
      }),
    );
  }
  return broken.flat();
}

/** The changes that leave a row pointing at nothing. */
export async function brokenReferences(check: Check): Promise<Found[]> {
  const broken: Found[][] = [];
  for (const foreignKey of check.catalog.foreignKeys.filter(({ enforced }) => enforced)) {
    broken.push(await brokenForeignKey(check, foreignKey));
  }
  return broken.flat();
}

/** A last look once the changes are written: with foreign keys kept quiet, nothing else would notice. */
export async function assertReferences(check: Omit<Check, "written">): Promise<void> {
  const broken = await brokenReferences({ ...check, written: true });
  if (broken.length > 0) {
    throw new Error(
      `the merge would leave ${broken.length} rows that point at nothing. Nothing was changed`,
    );
  }
}

/** The merged rows that break a CHECK, which each side's own version did not. */
export async function brokenChecks(target: Client, changes: Iterable<Change>): Promise<Found[]> {
  const broken: Found[][] = [];
  for (const change of changes) {
    for (const { columns, name, sql } of change.table.checks) {
      const because = { columns, rule: name, table: change.table.label };
      broken.push(
        await findBroken(target, change, change.added, "a", `(${sql}) IS FALSE`, {
          because,
          kind: "broken-check",
        }),
      );
    }
  }
  return broken.flat();
}

/** The changes that give a second row the same value where only one may have it. */
export async function duplicates(target: Client, changes: Iterable<Change>): Promise<Found[]> {
  const broken: Found[][] = [];
  for (const change of changes) {
    const { added, gone, table } = change;
    for (const unique of table.uniques) {
      const isDuplicate = `(EXISTS (SELECT FROM ${table.from} t WHERE ${sameKey("t", "a", unique)}
          AND NOT ${hasRow(gone, "t", table)})
        OR EXISTS (SELECT FROM ${added} o WHERE ${sameKey("o", "a", unique)} AND o.ctid <> a.ctid))`;
      const because = { columns: unique.map(({ name }) => plain(name)), table: table.label };
      broken.push(
        await findBroken(target, change, added, "a", isDuplicate, { because, kind: "duplicate" }),
      );
    }
  }
  return broken.flat();
}
