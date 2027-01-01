import { rollupTotals, type RowDiff, type TableDataDiff } from "@branchkit/core/data-diff";
import type { ColumnDiff, SchemaDiff, TableSchemaDiff } from "@branchkit/core/schema-diff";
import type { DifferingRow } from "@branchkit/core/table-rows";
import { describe, expect, it } from "vitest";

import type { BranchDiff } from "../diff";
import { comparedSoFar, diffCommand, lostDataLine, notComparedOf, overviewLines, rowLines, type TableItem, tableLines } from "./diff-lines";
import { textWidth } from "./text-width";

const ref = (table: string) => ({ schema: "public", table });

const entry = (table: string, fields: Partial<TableDataDiff>): TableDataDiff => ({
  columnsOnlyInBase: [],
  columnsOnlyInWorktree: [],
  counts: null,
  mode: "rows",
  pk: ["id"],
  ref: ref(table),
  rowCount: { base: 0, worktree: 0 },
  status: "differs",
  truncated: false,
  ...fields,
});

const shape = (name: string, fields: Partial<TableSchemaDiff>): TableSchemaDiff => ({
  change: "changed",
  columns: [],
  constraints: [],
  indexes: [],
  ref: ref(name),
  ...fields,
});

/** A column as `type`, ` not null` and ` = default`; null on the side that lacks it. */
const column = (name: string, base: string | null, branch: string | null): ColumnDiff => {
  const side = (text: string | null) => {
    const [, type = "", notNull, value = null] = /^(.*?)( not null)?(?: = ([^]*))?$/.exec(text ?? "") ?? [];

    return text === null ? null : { default: value, notNull: notNull !== undefined, type };
  };

  const kept = branch === null ? "removed" : "changed";

  return { base: side(base), branch: side(branch), change: base === null ? "added" : kept, name };
};

const diffOf = (tables: TableDataDiff[], schema: Partial<SchemaDiff> = {}, migrations: BranchDiff["migrations"] = null): BranchDiff => ({
  base: "shop_development",
  branch: "coupons",
  data: { computedAt: "2026-12-23T00:00:00Z", tables, totals: rollupTotals(tables) },
  database: "shop_dev_coupons",
  migrations,
  notCompared: notComparedOf({ largeObjects: false, materializedViews: false }),
  schema: { enums: [], tables: [], ...schema },
});

const item = (name: string, fields: Partial<TableItem>): TableItem => ({ name, ref: ref(name), ...fields });

const ESC = "\u001B[31m";

describe("overviewLines", () => {
  const notCompared = "Not compared: views, functions, triggers, sequences, row level security";

  const diff = diffOf(
    [
      entry("audit", { mode: "counts-only", rowCount: { base: 1200, worktree: null }, status: "dropped" }),
      entry("coupons", { counts: { added: 2, changed: 0, removed: 0 }, mode: "counts-only", status: "new" }),
      entry("events", { mode: "counts-only", pk: null, rowCount: { base: 5000, worktree: 5006 } }),
      entry("labels", { counts: { added: 0, changed: 0, removed: 0 }, mode: "counts-only", status: "new" }),
      entry("orders", { columnsOnlyInWorktree: ["coupon_id"], counts: { added: 4, changed: 3, removed: 1 } }),
      // The same rows, in the columns both have: only its shape differs.
      entry("users", { columnsOnlyInBase: ["legacy"], status: "identical" }),
      entry("visits", { mode: "too-large", rowCount: { base: 1_200_000, worktree: 1_200_000 } }),
    ],
    {
      enums: [
        { change: "changed", name: "status", schema: "app", valuesOnlyInBase: ["void"], valuesOnlyInBranch: ["paid", "refunded"] },
        { change: "added", name: "kind", schema: "public", valuesOnlyInBase: [], valuesOnlyInBranch: ["a"] },
      ],
      tables: [
        shape("audit", { change: "removed" }),
        shape("coupons", { change: "added" }),
        shape("labels", { change: "added" }),
        shape("orders", { columns: [column("note", "text", "text not null"), column("coupon_id", null, "integer")] }),
        shape("users", { columns: [column("legacy", "text", null)] }),
        shape("visits", {
          constraints: [
            { change: "removed", columns: ["at"], definition: "UNIQUE (at)" },
            { change: "added", columns: ["status"], definition: "CHECK ((status = 'a'::text))" },
            { change: "removed", columns: ["status"], definition: "CHECK ((status = 'b'::text))" },
          ],
          indexes: [{ change: "added", definition: "btree (at)", unique: false }],
        }),
      ],
    },
    { onlyInBase: ["20260202000000_audit"], onlyInBranch: ["20260101000000_coupons"] }
  );

  it("has a line per table with what differs in its columns and its rows, then what belongs to no table", () => {
    expect(overviewLines(diff, false)).toEqual([
      "coupons compared with base",
      "",
      "  TABLE    COLUMNS                 ROWS",
      "  audit    only in base            1,200 only in base",
      "  coupons  new table               2 new",
      "  events   same                    5,006 instead of 5,000",
      "  labels   new table               none",
      "  orders   2 changed               4 new · 3 changed · 1 only in base",
      "  users    1 only in base          same",
      "  visits   2 constraints, 1 index  some of 1,200,000",
      "",
      "  Migration  20260101000000_coupons is new",
      "  Migration  20260202000000_audit is only in base",
      "  Enum       app.status: paid, refunded are new",
      "  Enum       app.status: void is only in base",
      "  Enum       kind is new",
      "",
      notCompared,
    ]);

    expect(lostDataLine(diff, false)).toBe(
      "Data: 6 tables differ · 3 base rows will be overwritten · 1,201 base rows will be lost · base columns lost: users.legacy · not counted: rows of events, visits"
    );
  });

  it("names only the kind of rule that differs, and one enum value as one", () => {
    const check = { change: "added" as const, columns: ["at"], definition: "CHECK ((at > 0))" };
    const index = { change: "added" as const, definition: "btree (at)", unique: false };

    const lines = overviewLines(
      diffOf([], {
        enums: [{ change: "changed", name: "status", schema: "public", valuesOnlyInBase: ["void"], valuesOnlyInBranch: [] }],
        tables: [shape("a", { constraints: [check] }), shape("b", { indexes: [index, { ...index, definition: "btree (b)" }] })],
      }),
      false
    );

    expect(lines.slice(3)).toEqual([
      "  a      1 constraint  same",
      "  b      2 indexes     same",
      "",
      "  Enum       status: void is only in base",
      "",
      notCompared,
    ]);
  });

  it("cuts a long name rather than the counts beside it", () => {
    const name = "a_table_with_a_very_long_name_that_goes_on";
    const lines = overviewLines(diffOf([entry(name, { counts: { added: 1, changed: 0, removed: 0 } })]), false, 40);

    expect(lines[3]).toBe("  a_table_with_a_very_l…  same     1 new");
  });

  it("says so when nothing differs", () => {
    expect(overviewLines({ ...diffOf([]), branch: null }, false)).toEqual([
      "shop_dev_coupons compared with base",
      "",
      "  No differences in tables, rows, enums or migrations.",
      "",
      notCompared,
    ]);

    // With what these databases have and no comparison looks at.
    const kinds = { largeObjects: true, materializedViews: true };

    expect(overviewLines({ ...diffOf([]), notCompared: notComparedOf(kinds) }, false).slice(-2)).toEqual([
      notCompared,
      "Also not compared: materialized views, large objects",
    ]);

    expect(notComparedOf({ ...kinds, materializedViews: false }).slice(-2)).toEqual(["row level security", "large objects"]);
    expect(lostDataLine(diffOf([]), false)).toBe("Data: identical to base");
    // Red is for data that is lost.
    expect(lostDataLine(diffOf([]), true)).toBe("Data: identical to base");
    const loses = diffOf([entry("orders", { counts: { added: 0, changed: 0, removed: 1 } })]);

    expect(lostDataLine(loses, true)).toBe(`\u001B[31m${lostDataLine(loses, false)}\u001B[39m`);
  });
});

describe("tableLines", () => {
  const changed: DifferingRow = { change: "changed", columns: ["status", "total"], pk: { id: "1042" } };

  it("shows both sides of each column, and one line per row", () => {
    const orders = item("orders", {
      data: entry("orders", { counts: { added: 1, changed: 12, removed: 1 } }),
      schema: shape("orders", { columns: [column("note", "character varying(80)", "text"), column("coupon_id", null, "integer")] }),
    });

    const rows: DifferingRow[] = [
      changed,
      { change: "added", columns: [], pk: { id: "1047" } },
      { change: "removed", columns: [], pk: { id: "1031" } },
    ];

    expect(tableLines(orders, rows, false, 80)).toEqual([
      "orders compared with base",
      "",
      "  COLUMN     BASE         THIS BRANCH",
      "  note       varchar(80)  text",
      "  coupon_id  –            integer",
      "",
      "  ROW                 COLUMNS THAT DIFFER",
      "  1042  changed       status, total",
      "  1047  new",
      "  1031  only in base",
      "  … 11 more. To list them, run branchkit, press enter on this branch and choose diff.",
      "",
      "One row: branchkit diff orders 1042",
    ]);
  });

  it("writes what belongs to a new column after it, and the rest on lines of their own, old beside new", () => {
    const schema = shape("orders", {
      columns: [
        column("note", "text = 'a'::text", "text not null"),
        column("coupon_id", null, "integer"),
        column("code", null, "text not null"),
        column("at", null, "timestamp(3) with time zone = now()"),
        column("total", null, "numeric = generated always as (a + b)"),
        column("legacy", "timestamp without time zone", null),
      ],
      constraints: [
        { change: "added", columns: ["coupon_id"], definition: 'FOREIGN KEY (coupon_id) REFERENCES "Coupon"(id) ON DELETE SET NULL' },
        { change: "added", columns: ["code"], definition: "UNIQUE (code)" },
        { change: "added", columns: ["code", "note"], definition: "UNIQUE (code, note)" },
        { change: "removed", columns: ["kind"], definition: "CHECK ((kind = ANY (ARRAY['a'::text, 'b'::text])))" },
        {
          change: "added",
          columns: ["kind"],
          definition: "CHECK (((kind)::text = ANY ((ARRAY['a'::character varying, 'c'::character varying])::text[])))",
        },
      ],
      indexes: [
        { change: "added", definition: "btree (coupon_id)", unique: false },
        { change: "removed", definition: "gin (tags)", unique: true },
      ],
    });

    expect(tableLines(item("orders", { schema }), [], false, 100).slice(2)).toEqual([
      "  COLUMN        BASE                THIS BRANCH",
      "  note          text, default 'a'   text, not null",
      '  coupon_id     –                   integer, references "Coupon"(id) on delete set null',
      "  code          –                   text, not null, unique",
      "  at            –                   timestamptz(3), default now()",
      "  total         –                   numeric, generated always as (a + b)",
      "  legacy        timestamp           –",
      "  unique        –                   (code, note)",
      "  check         kind IN ('a', 'b')  kind IN ('a', 'c')",
      "  index         –                   (coupon_id)",
      "  unique index  gin (tags)          –",
      "",
      "  The rows are the same.",
    ]);
  });

  it("lists every constraint, also of a column that was there, and pairs only what is about the same", () => {
    const added = (columns: string[], definition: string) => ({ change: "added" as const, columns, definition });
    const removed = (columns: string[], definition: string) => ({ change: "removed" as const, columns, definition });

    const schema = shape("orders", {
      columns: [column("code", null, "text"), column("note", "text", "character varying(9)")],
      constraints: [
        added(["code"], "FOREIGN KEY (code) REFERENCES codes(code)"),
        added(["email"], "UNIQUE (email)"),
        added(["note"], "UNIQUE (note)"),
        removed(["total"], "CHECK ((total > 0))"),
        removed(["total"], "CHECK ((total < 9))"),
        added(["total"], "CHECK ((total > 1))"),
        added(["total"], "UNIQUE (total)"),
        added(["price"], "CHECK ((price > 1))"),
      ],
    });

    expect(tableLines(item("orders", { schema }), [], false, 100).slice(3, -2)).toEqual([
      "  code    –          text, references codes(code)",
      "  note    text       varchar(9)",
      "  unique  –          (email)",
      "  unique  –          (note)",
      "  check   total > 0  total > 1",
      "  check   total < 9  –",
      "  unique  –          (total)",
      "  check   –          price > 1",
    ]);
  });

  it("says nothing of more rows or of columns where there are none", () => {
    const data = entry("orders", { counts: { added: 1, changed: 0, removed: 0 } });

    expect(tableLines(item("orders", { data }), [{ change: "added", columns: [], pk: { id: "7" } }], false, 80)).toEqual([
      "orders compared with base",
      "",
      "  ROW",
      "  7    new",
      "",
      "One row: branchkit diff orders 7",
    ]);
  });

  it("shows a definition as Postgres has it when only that tells the two sides apart", () => {
    const schema = shape("t", {
      columns: [
        column("id", "integer not null = nextval('a_seq'::regclass)", "integer not null = nextval('b_seq'::regclass)"),
        column("status", "character varying", "text"),
      ],
      constraints: [
        { change: "added", columns: ["status"], definition: "CHECK ((status = 'a'::text))" },
        { change: "removed", columns: ["status"], definition: "CHECK (((status)::text = 'a'::text))" },
      ],
      indexes: [
        { change: "added", definition: "btree (lower(status))", unique: false },
        { change: "removed", definition: "btree (lower((status)::text))", unique: false },
      ],
    });

    const lines = tableLines(item("t", { schema }), [], false, 160);

    expect(lines.slice(3, 7)).toEqual([
      "  id      integer, not null, default nextval('a_seq'::regclass)  integer, not null, default nextval('b_seq'::regclass)",
      "  status  varchar                                                text",
      "  check   CHECK (((status)::text = 'a'::text))                   CHECK ((status = 'a'::text))",
      "  index   btree (lower((status)::text))                          btree (lower(status))",
    ]);

    const { constraints, indexes } = schema;

    expect(overviewLines(diffOf([], { tables: [shape("t", { constraints, indexes })] }), false)[3]).toBe(
      "  t      1 constraint, 1 index  same"
    );
  });

  it("shows the one side of a table that the other has not", () => {
    const schema = shape("coupons", {
      change: "added",
      columns: [column("id", null, "bigint not null = nextval('coupons_id_seq'::regclass)")],
      constraints: [{ change: "added", columns: ["id"], definition: "PRIMARY KEY (id)" }],
    });

    const data = entry("coupons", { counts: { added: 0, changed: 0, removed: 0 }, mode: "counts-only", status: "new" });

    expect(tableLines(item("coupons", { data, schema }), [], false, 80)).toEqual([
      "coupons is new",
      "",
      "  COLUMN  THIS BRANCH",
      "  id      bigserial, primary key",
      "",
      "  It has no rows.",
    ]);

    const gone = entry("audit", { mode: "counts-only", rowCount: { base: 3, worktree: null }, status: "dropped" });

    expect(tableLines(item("audit", { data: gone, schema: shape("audit", { change: "removed" }) }), [], false, 80)).toEqual([
      "audit is only in base",
      "",
      "  COLUMN  BASE",
      "",
      "  Rows: 3 only in base. They can't be listed without a primary key.",
    ]);
  });

  it("says why no rows are listed", () => {
    const note = (fields: Partial<TableDataDiff>): string =>
      tableLines(item("events", { data: entry("events", { rowCount: { base: 5, worktree: 6 }, ...fields }) }), [], false, 200)[2];

    expect(note({ mode: "counts-only" })).toBe("  Rows: 6 instead of 5. They can't be listed without a primary key that both have.");

    expect(note({ mode: "too-large" })).toBe(
      "  Rows: 6 instead of 5. Over 500,000 are too many to compare one by one. For one of them: branchkit diff events <id>"
    );

    expect(tableLines(item("events", {}), [], false, 80)).toEqual(["events compared with base", "", "  The same in both."]);
  });

  it("names as many columns as fit, and the whole key", () => {
    const data = entry("orders", { counts: { added: 0, changed: 1, removed: 0 } });
    const pk = { a: "4f1c7a52-0000-4000-8000-000000000001", b: "it's" };
    const row = { ...changed, columns: ["first_name", "last_name", "nickname"], pk };
    const lines = tableLines(item("orders", { data }), [row], false, 80);

    expect(lines[3]).toBe("  4f1c7a52-0000-4000-8000-000000000001 it's  changed  first_name and 2 more");
    const names = (...columns: string[]): string => tableLines(item("orders", { data }), [{ ...row, columns }], false, 80)[3];

    expect(names("id", "city", "a_name_that_is_too_long_for_it")).toContain("  id, city and 1 more");
    expect(names("id", "a", "b", "c", "a_name_that_is_too_long_for_it")).toContain("  id, a, b, c and 1 more");
    expect(names("id", "a_name_that_is_too_long_for_it", "b", "c")).toMatch(/ {2}id and 3 more$/);
    expect(lines.at(-1)).toBe(String.raw`One row: branchkit diff orders 4f1c7a52-0000-4000-8000-000000000001 'it'\''s'`);
  });
});

describe("rowLines", () => {
  const row = (base: RowDiff["base"], worktree: RowDiff["worktree"]): RowDiff => ({ base, pk: { id: "7" }, worktree });

  const lines = (base: RowDiff["base"], worktree: RowDiff["worktree"], columns = 80): string[] =>
    rowLines("orders", row(base, worktree), false, columns);

  it("shows the values that differ side by side", () => {
    expect(
      lines({ legacy: "L-1", note: null, status: "open", total: "1", x: "" }, { coupon: "1", note: "", status: "paid", total: "1", x: "" })
    ).toEqual([
      "orders 7 compared with base",
      "",
      "  COLUMN  BASE  THIS BRANCH",
      "  coupon  –     1",
      "  note    null  ''",
      "  status  open  paid",
      "  legacy  L-1   –",
      "",
      "  The other 2 columns are the same.",
    ]);

    expect(lines({ a: "1" }, { a: "1" })).toEqual(["orders 7 compared with base", "", "  The same in both."]);
  });

  it("shows what there is of a row only one side has", () => {
    expect(lines(null, { note: null, total: "1" })).toEqual([
      "orders 7 is new",
      "",
      "  COLUMN  THIS BRANCH",
      "  total   1",
      "",
      "  The other column is empty.",
    ]);

    expect(lines({}, null)).toEqual(["orders 7 is only in base", "", "  It has no other columns."]);
  });

  it("names what differs within JSON, unless that can't be told", () => {
    const shown = (base: string, branch: string): string[] => lines({ v: base }, { v: branch }).slice(3);

    expect(shown('{"a": {"b": 1, "same": 2}, "l": [1, 2], "gone": null}', '{"a": {"b": "x", "same": 2}, "l": [1, 3], "new": []}')).toEqual([
      "  v.a.b   1     x",
      "  v.l[1]  2     3",
      "  v.gone  null  –",
      "  v.new   –     []",
    ]);

    // Positions say nothing in a list that got longer.
    expect(shown('{"l": [1, 2]}', '{"l": [0, 1, 2]}')).toEqual(["  v.l     [1,2]  [0,1,2]"]);

    expect(shown('{"n":10000000000000000001,"x":1}', '{"n":10000000000000000002,"x":2}')).toEqual([
      '  v       {"n":10000000000000000001,"x":1}  {"n":10000000000000000002,"x":2}',
    ]);

    expect(shown('{"n":12345678901.1234561,"x":1}', '{"n":12345678901.1234567,"x":2}')[0]).toContain("12345678901.1234567");
    expect(shown('{"a": 1, "b": 2}', '{"b": 2, "a": 1}')).toEqual(['  v       {"a": 1, "b": 2}  {"b": 2, "a": 1}']);
    expect(shown("{a,b}", "{a,c}")).toEqual(["  v       {a,b}  {a,c}"]);
  });

  it("shows a column or a JSON key with a name that every object answers to", () => {
    expect(lines({ constructor: "x", v: "{}" }, { v: '{"__proto__": 1, "toString": 2}' }).slice(3)).toEqual([
      "  v.__proto__  –     1",
      "  v.toString   –     2",
      "  constructor  x     –",
    ]);
  });

  it("wraps a long value in its column, and shows the part that differs of a longer one", () => {
    const long = (word: string): string => `${"The same start. ".repeat(40)}${word} and the end. ${"More. ".repeat(100)}`;
    const drawn = lines({ body: long("before") }, { body: long("after") }, 60);

    expect(drawn[3]).toMatch(/^ {2}body {4}….* {2}….*/);
    expect(drawn.join("\n")).toMatch(/before[^]*after|after[^]*before/);
    expect(drawn.length).toBeLessThanOrEqual(3 + 5 + 2);
    expect(drawn.at(-1)).toBe("  Long values are cut. In full: branchkit diff --json orders 7");
    expect(Math.max(...drawn.slice(0, -1).map((line) => line.length))).toBeLessThanOrEqual(60);

    expect(lines({ note: "one two three four five six" }, { note: "one two three four five seven" }, 40).slice(3)).toEqual([
      "  note    one two three   one two three",
      "          four five six   four five",
      "                          seven",
    ]);
  });

  it("cuts a value that fits by its length, but not in the lines its words need", () => {
    const words = (first: string): string => [first, ...Array.from({ length: 5 }, (_, index) => `${index}${"x".repeat(9)}`)].join(" ");

    expect(lines({ v: words("before-it.") }, { v: words("after-it..") }, 50).slice(3)).toEqual([
      "  v       before-it.           after-it..",
      "          0xxxxxxxxx           0xxxxxxxxx",
      "          1xxxxxxxxx           1xxxxxxxxx",
      "          2xxxxxxxxx           2xxxxxxxxx",
      "          …                    …",
      "",
      "  Long values are cut. In full: branchkit diff --json orders 7",
    ]);
  });

  it("colours only the words that differ", () => {
    const line = rowLines("orders", row({ v: "a 49.00 b" }, { v: "a 44.10 b" }), true, 80)[3];

    expect(line).toBe("  v       a \u001B[31m49.00\u001B[39m b  a \u001B[32m44.10\u001B[39m b");
  });

  it("colours what was added or left out between words, and not the words around it", () => {
    expect(rowLines("orders", row({ v: "a, b" }, { v: "a; b" }), true, 80)[3]).toBe(
      "  v       a\u001B[31m,\u001B[39m b  a\u001B[32m;\u001B[39m b"
    );

    expect(rowLines("orders", row({ v: "a b" }, { v: "a bc" }), true, 80)[3]).toBe(
      "  v       a \u001B[31mb\u001B[39m   a \u001B[32mbc\u001B[39m"
    );
  });

  it("leaves the words between two that differ as they are, the same ones on both sides", () => {
    const [red, green] = [31, 32].map((code) => (word: string) => `\u001B[${code}m${word}\u001B[39m`);

    const line = rowLines(
      "orders",
      row({ v: "ships in three days, with a two year warranty" }, { v: "ships in one day, with a five year warranty" }),
      true,
      120
    )[3];

    expect(line).toBe(
      `  v       ships in ${red("three")} ${red("days")}, with a ${red("two")} year warranty  ships in ${green("one")} ${green("day")}, with a ${green("five")} year warranty`
    );
  });

  it("looks for words only in the first part of what differs, and colours the rest", () => {
    const words = "same ".repeat(300);
    const drawn = (width: number): string => rowLines("orders", row({ v: `x ${words}x` }, { v: `y ${words}y` }), true, width).join("\n");

    expect(drawn(80)).toMatch(/x\S+ same same .*y\S+ same same/);
    // A terminal this wide shows more than that.
    expect(drawn(1000)).toContain(`${ESC}same same`);
  });

  it("shows the start of a long value that differs there, and the end of one that differs at the end", () => {
    const same = "word ".repeat(200);
    const [first] = lines({ v: `x${same}` }, { v: `y${same}` }, 60).slice(3);

    expect(first).toMatch(/^ {2}v {7}xword word.* yword word/);
    const last = lines({ v: `${same}x` }, { v: `${same}y` }, 60).slice(3);

    expect(last[0]).toMatch(/^ {2}v {7}…word.* …word/);
    expect(last.join("\n")).toMatch(/x +word word.*y$|x {2,}.*y$/m);
    expect(last.at(-1)).toBe("  Long values are cut. In full: branchkit diff --json orders 7");
  });

  it("shows a character at a time where not even one fits", () => {
    expect(lines({ v: "😀😀" }, { v: "" }, 10).slice(3, 5).join("")).toContain("😀");
  });

  it("breaks one that is wider than its column: old Korean, where every letter joins the next", () => {
    const drawn = lines({ v: "\u110F".repeat(40) }, { v: "\u110F".repeat(41) }, 60);

    expect(drawn.join("").match(/\u110F/g)).toHaveLength(81);
    expect(Math.max(...drawn.map((line) => textWidth(line)))).toBeLessThanOrEqual(60);
  });

  it("never splits a character, and measures the wide ones", () => {
    const drawn = lines({ v: `${"😀".repeat(400)}a` }, { v: `${"😀".repeat(400)}b` }, 61);

    expect(drawn.join("")).not.toMatch(/\p{Cs}/u);
    // Nor one that begins at an odd place.
    expect(lines({ v: `x${"😀".repeat(400)}` }, { v: `y${"😀".repeat(400)}` }, 61).join("")).not.toMatch(/\p{Cs}/u);
    expect(Math.max(...drawn.slice(0, -1).map((line) => textWidth(line)))).toBeLessThanOrEqual(61);
  });
});

describe("text from a database", () => {
  it("can't move the cursor or colour the terminal", () => {
    const events = { schema: "public", table: `t${ESC}` };

    const schema = shape("t", {
      columns: [column(`c${ESC}`, null, "text = 'a\nb'::text")],
      constraints: [{ change: "added", columns: [], definition: `CHECK (a <> '${ESC}')` }],
      indexes: [{ change: "added", definition: "btree (a) WHERE a <> '\n'", unique: false }],
      ref: events,
    });

    const enums = [{ change: "added" as const, name: `e${ESC}`, schema: "public", valuesOnlyInBase: [], valuesOnlyInBranch: [`v${ESC}`] }];
    const data = entry("t", { columnsOnlyInBase: [`c${ESC}`], counts: { added: 0, changed: 1, removed: 0 }, ref: events });
    const diff = diffOf([data], { enums, tables: [schema] }, { onlyInBase: [], onlyInBranch: [`m${ESC}`] });
    const pk = { id: `k${ESC}` };

    const all = [
      ...overviewLines({ ...diff, branch: `b${ESC}` }, false),
      ...tableLines(item("t", { data, schema }), [{ change: "changed", columns: [`c${ESC}`], pk }], false, 80),
      ...rowLines("t", { base: { [`c${ESC}`]: "\u009B2J\r" }, pk, worktree: { [`c${ESC}`]: ESC } }, false, 80),
      lostDataLine(diff, false),
    ];

    expect(all.filter((line) => /\p{Cc}/u.test(line))).toEqual([]);
    expect(all).toContain(String.raw`  c\x1b[31m  \x9b2J\r  \x1b[31m`);
  });
});

describe("diffCommand", () => {
  it("can be pasted into a shell", () => {
    expect(diffCommand(["orders"])).toBe("branchkit diff orders");
    expect(diffCommand(["Order Items", "a b", ""])).toBe("branchkit diff 'Order Items' 'a b' ''");
    expect(diffCommand(["orders", "-5"])).toBe("branchkit diff -- orders -5");
    // After the `--` it would be one more value of the key.
    expect(diffCommand(["orders", "-5"], "--json")).toBe("branchkit diff --json -- orders -5");
  });
});

describe("comparedSoFar", () => {
  const soFar = (table: string | undefined, tablesTotal: number): string =>
    comparedSoFar({ phase: "fingerprint", table, tablesDone: 0, tablesTotal });

  it("says which table it is at, unless there is only one", () => {
    expect(soFar(undefined, 0)).toBe("");
    expect(soFar("orders", 64)).toBe("table 1 of 64: orders");
    expect(soFar("orders", 1)).toBe("");
    expect(soFar("a\nb", 2)).toBe(String.raw`table 1 of 2: a\nb`);
  });
});
