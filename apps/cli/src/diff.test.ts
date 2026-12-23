import type { TableDataDiff } from "@branchkit/core/data-diff";
import { rollupTotals } from "@branchkit/core/data-diff";
import { describe, expect, it } from "vitest";

import { type BranchDiff, diffLines, lostDataLine } from "./diff";

const entry = (table: string, fields: Partial<TableDataDiff>): TableDataDiff => ({
  columnsOnlyInBase: [],
  columnsOnlyInWorktree: [],
  counts: null,
  mode: "rows",
  pk: ["id"],
  ref: { schema: "public", table },
  rowCount: { base: 0, worktree: 0 },
  status: "differs",
  truncated: false,
  ...fields,
});

const diffOf = (tables: TableDataDiff[], migrations: BranchDiff["migrations"] = null): BranchDiff => ({
  base: "shop_development",
  data: { computedAt: "2026-12-23T00:00:00Z", tables, totals: rollupTotals(tables) },
  migrations,
  name: "shop_dev_coupons",
});

describe("diffLines", () => {
  it("lists the schema first, then the rows per table in columns", () => {
    const diff = diffOf(
      [
        entry("audit", { mode: "counts-only", rowCount: { base: 1200, worktree: null }, status: "dropped" }),
        entry("coupons", { counts: { added: 2, changed: 0, removed: 0 }, mode: "counts-only", status: "new" }),
        entry("orders", { columnsOnlyInWorktree: ["coupon_id"], counts: { added: 0, changed: 3, removed: 1 } }),
        // The same rows, in the columns both have: only its shape differs.
        entry("users", { columnsOnlyInBase: ["legacy"], status: "identical" }),
      ],
      { onlyInBase: ["20260202000000_audit"], onlyInBranch: ["20260101000000_coupons"] }
    );

    expect(diffLines(diff, false)).toEqual([
      "shop_dev_coupons compared with shop_development",
      "",
      "Schema",
      "  + migration 20260101000000_coupons",
      "  - migration 20260202000000_audit",
      "  - table audit",
      "  + table coupons",
      "  + column orders.coupon_id",
      "  - column users.legacy",
      "",
      "Rows       ADDED  CHANGED  ONLY IN BASE",
      "  audit    -      -        1,200",
      "  coupons  2      -        -",
      "  orders   -      3        1",
    ]);
    expect(lostDataLine(diff, false)).toBe("Data: 3 tables differ · 1,201 base rows will be lost · base columns lost: users.legacy");
  });

  it("names the tables whose rows could not be counted, instead of calling them safe", () => {
    const diff = diffOf([
      entry("events", { mode: "counts-only", pk: null, ref: { schema: "log", table: "events" }, rowCount: { base: 2, worktree: 3 } }),
      entry("visits", { mode: "too-large", rowCount: { base: 600_000, worktree: 600_001 } }),
    ]);

    expect(diffLines(diff, false).slice(-3)).toEqual([
      "Rows differ, not counted one by one",
      "  log.events: 2 rows in shop_development, 3 here (no primary key to match them by)",
      "  visits: 600,000 rows in shop_development, 600,001 here (over 500,000 rows)",
    ]);
    expect(lostDataLine(diff, false)).toBe("Data: 2 tables differ · not counted: rows of log.events, visits");
  });

  it("never calls the data identical when the base has a column the branch lacks", () => {
    const diff = diffOf([entry("users", { columnsOnlyInBase: ["legacy"], status: "identical" })]);

    expect(lostDataLine(diff, false)).toBe("Data: rows match in the columns both have · base columns lost: users.legacy");
    expect(lostDataLine(diff, true)).toContain("\u001B[31m");
  });

  it("has only a title when nothing differs", () => {
    expect(diffLines(diffOf([]), false)).toEqual(["shop_dev_coupons compared with shop_development"]);
    expect(lostDataLine(diffOf([]), false)).toBe("Data: identical to base");
  });
});
