import { assessMigrationStatus } from "@branchkit/core/worktree-migrations";
import { defaultNamingForBase } from "@branchkit/core/worktree-naming";
import type { BranchWork, MergedRequest } from "@branchkit/node/branch-work";
import { describe, expect, it } from "vitest";

import { type About, foundIn, nameRows, searchTexts, wordsOf } from "./about";
import type { TreeDb } from "./project-tree";
import { treeOf } from "./testing/tree";

const naming = defaultNamingForBase("shop_dev");
const at = "2026-12-10T12:00:00Z";
const merged = (patch: Partial<MergedRequest> = {}): MergedRequest => ({
  at,
  isSame: true,
  number: "#12",
  parent: "a".repeat(40),
  tip: "b".repeat(40),
  title: "Add a sale price",
  ...patch,
});
const work = (name: string, commits: string[], request: MergedRequest | null = null): Map<string, BranchWork> =>
  new Map([[name, { commits, merged: request }]]);

/** The base, the database of `add-sale` and a worktree of `fix-tax` without one. */
const rowsOf = (meta: object = {}): TreeDb[] =>
  treeOf({
    catalog: [
      { meta: {}, name: "shop_dev", sizeBytes: 1 },
      { meta: { clonedAt: "2026-12-01T12:00:00Z", clonedFrom: "shop_snapshot", ...meta }, name: "shop_dev_add_sale", sizeBytes: 1 },
    ],
    checkpoints: [],
    currentDb: null,
    naming,
    worktrees: [
      { branch: "main", isMain: true, path: "/code/shop" },
      { branch: "fix-tax", isMain: false, path: "/code/shop-fix-tax" },
    ],
  });
const [SALE, TAX] = ["shop_dev_add_sale", "worktree:/code/shop-fix-tax"];
const rowIn = (rows: TreeDb[], name: string): TreeDb => rows.find((db) => db.name === name) as TreeDb;
const migrationsAhead = (...names: string[]): TreeDb["migrations"] => ({
  ...assessMigrationStatus({ applied: names, mainOnDisk: [], worktreeOnDisk: names }),
  guarded: true,
});
const named = (known: Map<string, BranchWork> | null, opts: { meta?: object; migrations?: string[]; random?: boolean } = {}): TreeDb[] => {
  const rows = rowsOf(opts.meta);
  if (opts.migrations) {
    rowIn(rows, SALE).migrations = migrationsAhead(...opts.migrations);
  }
  nameRows(rows, known, naming, opts.random ?? false);
  return rows;
};
const sale = (...args: Parameters<typeof named>): About | null => rowIn(named(...args), SALE).about;

describe("nameRows", () => {
  const recorded = { worktreeBranch: "add-sale" };
  const migrations = ["20261201093000_add_old_price", "20261202093000_add_sale_price"];

  it("goes by the description, then the merge, the newest migration and the first commit", () => {
    const all = work("add-sale", ["First", "Second"], merged());
    const open = work("add-sale", ["First", "Second"]);

    expect(sale(all, { meta: { ...recorded, about: "The sale" }, migrations })).toEqual({
      number: null,
      source: "description",
      text: "The sale",
    });
    expect(sale(all, { meta: recorded, migrations })).toEqual({ number: "#12", source: "pull_request", text: "Add a sale price" });
    expect(sale(open, { meta: recorded, migrations })).toEqual({ number: null, source: "migration", text: "add sale price" });
    expect(sale(open, { meta: recorded })).toEqual({ number: null, source: "commit", text: "First" });
  });

  it("goes by a migration with a made-up name only when there is no commit", () => {
    expect(sale(work("add-sale", ["First"]), { meta: recorded, migrations, random: true })?.source).toBe("commit");
    expect(sale(null, { meta: recorded, migrations, random: true })?.source).toBe("migration");
  });

  it("leaves the tags before a title out, unless there is nothing else", () => {
    const title = (text: string): string | undefined => sale(work("add-sale", [], merged({ title: text })), { meta: recorded })?.text;
    expect(title("[WIP] [db] Add a [big] sale")).toBe("Add a [big] sale");
    expect(title("[WIP]")).toBe("[WIP]");
  });

  it("finds the branch of an older database by the name it gives one", () => {
    expect(sale(work("add-sale", [], merged({ isSame: false, at: "2026-12-20T12:00:00Z" })))?.text).toBe("Add a sale price");
    expect(sale(work("new-cart", [], merged()))).toBeNull();
  });

  it("does not take a new branch for an old one with its name", () => {
    const old = merged({ at: "2026-11-01T12:00:00Z", isSame: false });
    expect(sale(work("add-sale", [], old), { meta: recorded })).toBeNull();
    expect(sale(work("add-sale", [], { ...old, isSame: true }), { meta: recorded })?.source).toBe("pull_request");
  });

  it("tells a branch without work of its own from one that git says nothing of", () => {
    const idle = (known: Map<string, BranchWork> | null): boolean | undefined => rowIn(named(known), TAX).idle;
    expect(idle(work("fix-tax", []))).toBe(true);
    expect(idle(work("fix-tax", ["Fix the tax"]))).toBe(false);
    expect(idle(null)).toBe(false);
    expect(rowIn(named(work("main", ["x"])), "shop_dev")).toMatchObject({ about: null, idle: false });
  });
});

describe("a search", () => {
  it("looks through the name, the folder and all of the work", async () => {
    const known = work("add-sale", ["Show the Sale", "Round prices"], merged({ title: "[UI] Sale", parent: "none" }));
    const rows = named(known, { meta: { worktreeBranch: "add-sale" }, migrations: ["20261201_add_price"] });
    const texts = await searchTexts("/nowhere", rows, known, naming);
    const found = (name: string, typed: string): string[] | null => foundIn(rowIn(rows, name), texts.get(name) as string[], wordsOf(typed));

    expect(found(SALE, " sale  SHOP ")).toEqual([]);
    expect(found(SALE, "round sale")).toEqual(["Round prices"]);
    expect(found(SALE, "round prices ui")).toEqual(["Round prices", "[UI] Sale"]);
    expect(found(SALE, "add_price")).toEqual(["20261201_add_price"]);
    expect(found(SALE, "round tax")).toBeNull();
    expect(found(TAX, "fix-tax")).toEqual([]);
    expect(found("shop_dev", "round")).toBeNull();
  });
});
