import { describe, expect, it } from "vitest";

import { type MergeConflict, mergeLines, type MergeResult } from "./merge-lines";

const conflict = (fields: Partial<MergeConflict>): MergeConflict => ({
  choices: ["base", "branch"],
  key: ["1"],
  kind: "both-changed",
  table: "orders",
  take: "orders:1",
  taken: null,
  values: [],
  ...fields,
});

const text = (fields: Partial<MergeResult>, fromBranch = true): string =>
  mergeLines(
    "title",
    { conflicts: [], from: "shop_dev_a", heldBack: [], into: "shop", merged: false, stayed: [], tables: [], warnings: [], ...fields },
    fromBranch,
    false
  ).join("\n");

describe("mergeLines", () => {
  it("is only the title when nothing changes", () => {
    expect(text({})).toBe("title");
  });

  it("says what happened to a row, seen from the side that is merged", () => {
    const says = (fields: Partial<MergeConflict>, fromBranch?: boolean): string => {
      const line = text({ conflicts: [conflict(fields)] }, fromBranch).split("\n")[4];
      return line.slice(line.indexOf(": ") + 2);
    };
    expect(says({ kind: "both-added" })).toBe("both added it, with different values");
    expect(says({ kind: "changed-deleted" })).toBe("the branch changed it, the base deleted it");
    expect(says({ kind: "deleted-changed" }, false)).toBe("the base deleted it, the branch changed it");
    const because = { columns: ["email", "team"], table: "users" };
    expect(says({ because, kind: "duplicate" })).toBe("the base has another row with the same email, team");
    expect(says({ because: { ...because, rule: "low_first" }, kind: "broken-check" })).toBe(
      "merged with what the base has, it breaks the rule low_first"
    );
    expect(says({ because, kind: "missing-parent" })).toBe("the base does not have the row that its email, team points at");
    expect(says({ kind: "replaced-changed" }, false)).toBe("the base was replaced, and has other values");
    expect(says({ kind: "replaced-deleted" }, false)).toBe("the base was replaced, and does not have it");
    expect(says({ because, kind: "still-used" })).toBe(
      "the branch deleted it, or changed its key, and users.email, team still points at it in the base"
    );
  });

  it("shows a conflict with the value on each side, and how to take one of them", () => {
    const values = [
      { base: "12", branch: "15", column: "amount", start: "10" },
      { base: "", branch: null, column: "note", start: "new" },
    ];
    const conflicts = [conflict({ values }), conflict({ key: ["2"], kind: "both-added", take: "orders:2" })];
    expect(text({ conflicts })).toBe(`title

2 conflicts. Merge again and say which side wins:

  orders 1: both changed it
    COLUMN  BEFORE  BASE  BRANCH
    amount  10      12    15
    note    new           –
    --take orders:1=base  or  --take orders:1=branch

  orders 2: both added it, with different values
    --take orders:2=base  or  --take orders:2=branch

  For a whole table: --take orders=base. For everything: --take base, or --take branch`);
  });

  it("counts what changes in each table, and names the side that won a settled conflict", () => {
    const tables = [
      { deleted: 1, inserted: 1200, table: "orders", updated: 2 },
      { deleted: 0, inserted: 0, table: "users", updated: 3 },
    ];
    expect(text({ conflicts: [conflict({ taken: "branch" })], tables })).toBe(`title

  TABLE   ROWS
  orders  1,200 new · 2 changed · 1 deleted
  users   3 changed

1 conflict settled:
  orders 1  the branch wins`);
  });

  it("offers only the side that can be taken, quoted for a shell, and shows a line break as text", () => {
    const shown = text({
      conflicts: [
        conflict({
          choices: ["base"],
          key: ["it's\nnew"],
          take: "tags:it's\nnew",
          values: [{ base: null, branch: "a\nb", column: "body", start: "x".repeat(90) }],
        }),
      ],
    });
    expect(shown).toContain("  leaves it as it is there");
    expect(shown).not.toContain("=branch  ");
    expect(shown).not.toContain("a\nb");
    expect(shown).toContain("–");
    expect(shown).not.toContain("x".repeat(41));
    expect(shown).toContain(String.raw`--take $'tags:it\'s\nnew=base'`);
  });

  it("lists the first ones, and counts the rest", () => {
    const stayed = Array.from({ length: 1200 }, (_, id) => ({ key: [String(id)], reason: "its number is taken", table: "orders" }));
    const shown = text({
      conflicts: [
        ...Array.from({ length: 25 }, (_, id) => conflict({ key: [String(id)] })),
        ...Array.from({ length: 11 }, (_, id) => conflict({ key: [String(id)], taken: "base" })),
      ],
      heldBack: [{ columns: ["order_id"], key: ["7"], table: "refunds" }],
      stayed,
      warnings: ["shop has large objects. Those are not merged"],
    });
    expect(shown).toContain("11 conflicts settled:");
    expect(shown).toContain("  … and 1 more (--json lists them all)");
    expect(shown).toContain("  … and 5 more (--json lists them all)");
    expect(shown).toContain("1,200 new rows stay in shop_dev_a");
    expect(shown).toContain("  … and 1,190 more (--json lists them all)");
    expect(shown).toContain("shop_dev_a: an id never changes, and shop gave out the number already");
    expect(text({ stayed: [{ key: ["1"], reason: "it points at phone_numbers", table: "calls" }] })).toContain(
      "1 new row stays in shop_dev_a\n"
    );
    expect(shown).toContain("1 row in shop still points where it did: the new row stays behind\n  refunds 7  order_id");
    const held = [7, 8].map((id) => ({ columns: ["order_id"], key: [String(id)], table: "refunds" }));
    expect(text({ heldBack: held })).toContain("2 rows in shop still point where they did");
    expect(shown.split("\n").at(-1)).toBe("warning: shop has large objects. Those are not merged");
  });
});
