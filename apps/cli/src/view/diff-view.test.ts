import { rollupTotals, type RowDiff, type TableDataDiff, tableKey } from "@branchkit/core/data-diff";
import type { DifferingRow } from "@branchkit/core/table-rows";
import { describe, expect, it } from "vitest";

import type { BranchDiff } from "../diff";
import { diffKey, diffPage, type DiffView, openDiff } from "./diff-view";

const ref = (table: string) => ({ schema: "public", table });

const entry = (table: string, fields: Partial<TableDataDiff>): TableDataDiff => ({
  columnsOnlyInBase: [],
  columnsOnlyInWorktree: [],
  counts: null,
  mode: "rows",
  pk: ["id"],
  ref: ref(table),
  rowCount: { base: 5, worktree: 6 },
  status: "differs",
  truncated: false,
  ...fields,
});

const tables = [
  entry("customers", { counts: { added: 0, changed: 0, removed: 1200 } }),
  entry("events", { mode: "counts-only", pk: null }),
  entry("orders", { counts: { added: 0, changed: 1030, removed: 0 } }),
];

const text = { default: null, notNull: false, type: "text" };

const diff: BranchDiff = {
  base: "shop_development",
  branch: "coupons",
  data: { computedAt: "2026-12-23T00:00:00Z", tables, totals: rollupTotals(tables) },
  database: "shop_dev_coupons",
  migrations: { onlyInBase: [], onlyInBranch: ["20260101000000_coupons"] },
  notCompared: ["views", "functions", "triggers", "sequences", "row level security", "large objects"],
  schema: {
    enums: [],
    tables: [
      {
        change: "changed",
        columns: [
          { base: null, branch: text, change: "added", name: "note" },
          { base: text, branch: null, change: "removed", name: "legacy" },
        ],
        constraints: [],
        indexes: [],
        ref: ref("orders"),
      },
    ],
  },
};

const orders: DifferingRow[] = Array.from({ length: 30 }, (_, index) => ({
  change: "changed",
  columns: ["status", "total"],
  pk: { id: String(index + 1) },
}));

const row: RowDiff = {
  base: Object.fromEntries(Array.from({ length: 20 }, (_, index) => [`c${index}`, "old"])),
  pk: { id: "1" },
  worktree: Object.fromEntries(Array.from({ length: 20 }, (_, index) => [`c${index}`, "new"])),
};

const SIZE = { height: 14, width: 70 };
const NOW = 5000;

const openView = (fields: Partial<DiffView> = {}): DiffView => ({
  ...openDiff({ detail: {}, diff }, "shop"),
  rows: new Map([
    [tableKey(ref("orders")), orders],
    [tableKey(ref("events")), []],
  ]),
  ...fields,
});

/** The page as the loop in ./view draws it: where it then is counts for the next key. */
const draw = (view: DiffView, { height, width } = SIZE): string[] => {
  const { lines, ...drawn } = diffPage(view, false, width, height, NOW);

  Object.assign(view, drawn);

  return lines;
};

/** The page after these keys, drawn after each. */
const press = (view: DiffView, keys: string, size = SIZE): string[] =>
  keys
    .split(" ")
    .filter(Boolean)
    .reduce<string[]>(
      (_, name) => {
        Object.assign(view, diffKey(view, { name }));

        return draw(view, size);
      },
      draw(view, size)
    );

const cursor = (lines: string[]): string | undefined => lines.find((line) => line.startsWith("❯"));

describe("the steps", () => {
  it("start at the tables that differ", () => {
    expect(draw(openView())).toEqual([
      "shop  ›  coupons",
      "",
      "  TABLE      COLUMNS    ROWS",
      "❯ customers  same       1,200 only in base",
      "  events     same       6 instead of 5",
      "  orders     2 changed  1,030 changed",
      "",
      "  Migration  20260101000000_coupons is new",
      "",
      "",
      "",
      "",
      "─".repeat(70),
      " [↑↓] select   [enter] open the table   [esc] back to the databases",
    ]);
  });

  it("go on to one table, from its first row", () => {
    expect(press(openView(), "down down enter")).toEqual([
      "shop  ›  coupons  ›  orders",
      "",
      "  COLUMN  BASE  THIS BRANCH",
      "  note    –     text",
      "  legacy  text  –",
      "",
      "  ROW           COLUMNS THAT DIFFER",
      "❯ 1    changed  status, total",
      "  2    changed  status, total",
      "  3    changed  status, total",
      "  4    changed  status, total",
      "  ↓ 1,026 more",
      "─".repeat(70),
      " [↑↓] select   [enter] open the row   [esc] back to the tables",
    ]);
  });

  it("end at one row, which scrolls", () => {
    const view = openView();

    press(view, "down down enter enter");
    expect(view.row).toBe(orders[0]);
    expect(draw(view)).toContain("  ⠋ read the row  ·  5s");

    view.values = row;
    const lines = press(view, "down down");

    expect(lines.slice(0, 5)).toEqual([
      "shop  ›  coupons  ›  orders  ›  1",
      "",
      "  COLUMN  BASE  THIS BRANCH",
      "  c2      old   new",
      "  c3      old   new",
    ]);

    expect(lines.slice(-3)).toEqual(["  ↓ 10 more", "─".repeat(70), " [↑↓] scroll   [esc] back to the rows"]);
    expect(press(view, "space space space").at(-4)).toBe("  c19     old   new");
  });

  it("go back to where they were, and out from the first", () => {
    const view = openView();

    expect(cursor(press(view, "down down enter down down down enter escape"))).toMatch(/^❯ 4 /);
    expect(cursor(press(view, "escape"))).toMatch(/^❯ orders/);
    expect(diffKey(view, { name: "escape" })).toBeNull();
  });

  it("move a page less one line at a time, and a line where only one fits", () => {
    const view = openView();

    expect(cursor(press(view, "down down enter space"))).toMatch(/^❯ 9 /);
    expect(cursor(press(view, "pagedown"))).toMatch(/^❯ 17 /);
    expect(cursor(press(view, "pageup"))).toMatch(/^❯ 9 /);
    const small = openView();

    press(small, "space", { height: 6, width: 70 });
    expect(small.drawn.selected).toBe(1);
    press(small, "pageup", { height: 6, width: 70 });
    expect(small.drawn.selected).toBe(0);
  });

  it("say in short what the keys do where that is all that fits", () => {
    const [long, short] = [
      " [↑↓] select   [enter] open the table   [esc] back to the databases",
      " [↑↓] select   [enter] open   [esc] back",
    ];

    const keys = (width: number): string | undefined => draw(openView(), { height: 14, width }).at(-1);

    expect([keys(long.length + 1), keys(long.length - 1)]).toEqual([long, short]);
  });

  it("open nothing from a line that has nothing behind it", () => {
    const view = openView();
    const lines = press(view, "j j j j j enter");

    expect(cursor(lines)).toMatch(/^❯ Migration/);
    expect(lines.at(-1)).toBe(" [↑↓] select   [esc] back to the databases");
    expect(cursor(press(view, "k k k up up"))).toMatch(/^❯ customers/);
    expect(cursor(press(view, "down return"))).toBeUndefined();
    expect(diffKey(view, { name: "x" })).toEqual({});
  });
});

describe("diffPage", () => {
  it("keeps the titles and the selected line in view, and never outgrows the terminal", () => {
    for (const [width, height] of [
      [70, 12],
      [40, 8],
      [100, 40],
      [20, 7],
    ]) {
      const view = openView();

      press(view, "down down enter", { height, width });

      for (const [keys, selected] of [
        ["space ".repeat(20), /^❯ …/],
        ["pageup", /^❯ (\d|note)/],
      ] as const) {
        const lines = press(view, keys, { height, width });

        expect(lines).toHaveLength(height);
        expect(Math.max(...lines.map((line) => line.length))).toBeLessThanOrEqual(width);
        expect(lines[2]).toMatch(/^ {2}(ROW|COLUMN) /);

        if (height > 7) {
          expect(cursor(lines)).toMatch(selected);
        }
      }
    }
  });

  it("counts what is below the screen, also when its last line is a blank or a title", () => {
    // Rows 1 to 30 and the 1,000 that are not listed; the third line of the screen is the last one with an entry.
    for (const height of [8, 9, 10, 11]) {
      expect(press(openView(), "down down enter", { height, width: 70 }).at(-3)).toBe(`  ↓ ${height < 11 ? "1,030" : "1,029"} more`);
    }
  });

  it("lays a step out once, however often it is drawn", () => {
    const view = openView();

    press(view, "down down enter");
    const { sections } = view.drawn;

    press(view, "down down");
    expect(view.drawn.sections).toBe(sections);
    press(view, "down", { height: 14, width: 60 });
    expect(view.drawn.sections).not.toBe(sections);
  });

  it("says that rows are not listed only when some are not", () => {
    const table = { data: entry("orders", { counts: { added: 0, changed: 30, removed: 0 } }), name: "orders", ref: ref("orders") };
    const lines = draw(openView({ table }), { height: 60, width: 70 });

    expect(lines.slice(0, 4)).toEqual([
      "shop  ›  coupons  ›  orders",
      "",
      "  ROW           COLUMNS THAT DIFFER",
      "❯ 1    changed  status, total",
    ]);

    expect(lines.slice(32, 35)).toEqual(["  30   changed  status, total", "", ""]);
    const some = draw(openView({ rows: new Map([[tableKey(ref("orders")), orders.slice(0, 29)]]), table }), { height: 60, width: 70 });

    expect(some.slice(31, 35)).toEqual(["  29   changed  status, total", "", "  … 1 more, not listed here", ""]);
  });

  it("starts at the columns when they leave no room for the rows", () => {
    expect(cursor(press(openView(), "down down enter", { height: 8, width: 70 }))).toMatch(/^❯ note/);
  });

  it("says when rows are being read, why they could not be, and why there are none", () => {
    const customers = tableKey(ref("customers"));

    expect(press(openView(), "enter")).toContain("  ⠋ read the rows  ·  5s");
    expect(press(openView({ rows: new Map([[customers, "error: gone"]]) }), "enter")).toContain("  error: gone");
    expect(press(openView(), "down enter").join("\n")).toContain("  Rows: 6 instead of 5. They can't be listed without a primary key");
    const [table] = tables;
    const failed = openView({ row: orders[0], table: { data: table, name: "orders", ref: table.ref }, values: "error: gone" });

    expect(draw(failed)).toContain("  error: gone");
    const bare = openView({ row: orders[0], table: failed.table, values: { base: null, pk: { id: "1" }, worktree: {} } });

    expect(draw(bare)).toContain("  It has no other columns.");
  });

  it("names the branch in the command it gives, as that need not be the one of this checkout", () => {
    const table = { data: entry("events", { mode: "too-large" }), name: "events", ref: ref("events") };

    expect(draw(openView({ table })).join(" ").replaceAll(/\s+/g, " ")).toContain("For one of them: branchkit diff coupons events <id>");
    const detached = { ...openView({ table }), diff: { ...diff, branch: null } };

    expect(draw(detached).join(" ").replaceAll(/\s+/g, " ")).toContain("branchkit diff shop_dev_coupons events <id>");
  });

  it("has nothing to read for a table of which only the columns differ, and shows no rows of one", () => {
    const onlyColumns = { ...diff, branch: null, data: { ...diff.data, tables: [] } };
    const lines = press({ ...openView(), ...openDiff({ detail: {}, diff: onlyColumns }, "shop") }, "enter", { height: 20, width: 90 });

    expect(lines[0]).toBe("shop  ›  shop_dev_coupons  ›  orders");
    expect(lines.join("\n")).toContain("note");
    expect(lines.join("\n")).not.toContain("read the rows");
  });

  it("still says how much there is where only the titles fit", () => {
    const lines = press(openView(), "", { height: 6, width: 70 });

    expect(lines).toHaveLength(6);
    expect(lines.at(-3)).toMatch(/↓ \d+ more/);
  });

  it("says so when nothing differs", () => {
    const same = { ...diff, data: { ...diff.data, tables: [] }, migrations: null, schema: { enums: [], tables: [] } };

    expect(
      draw(openView({ diff: same }))
        .join(" ")
        .replaceAll(/\s+/g, " ")
    ).toContain(
      "No differences in tables, rows, enums or migrations. Not compared: views, functions, triggers, sequences, row level security. Also not compared: large objects"
    );
  });

  it("says that a table or a row is on one side only, and drops the first parts of the path when they don't fit", () => {
    const added: DifferingRow = { change: "added", columns: [], pk: { id: "4f1c7a52-0000-4000-8000-000000000001" } };
    const view = openView({ row: added, table: { name: "orders", ref: ref("orders") }, values: { ...row, base: null } });

    expect(draw(view, { height: 14, width: 100 })[0]).toBe("shop  ›  coupons  ›  orders  ›  4f1c7a52-0000-4000-8000-000000000001  new");
    expect(draw(view, { height: 14, width: 60 })[0]).toBe("orders  ›  4f1c7a52-0000-4000-8000-000000000001  new");
    expect(draw(view, { height: 14, width: 30 })[0]).toMatch(/^4f1c7a52-.*…0+1 {2}new$/);
  });
});
