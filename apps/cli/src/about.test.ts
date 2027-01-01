import type { DbWithMeta } from "@branchkit/core/worktree-link";
import { assessMigrationStatus } from "@branchkit/core/worktree-migrations";
import { defaultNamingForBase } from "@branchkit/core/worktree-naming";
import type { BranchWork, MergedRequest } from "@branchkit/node/branch-work";
import { describe, expect, it } from "vitest";

import { type About, findRows, nameRows, searchTexts, wordsOf } from "./about";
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
  new Map([[name, { commits, first: commits[0] ?? null, merged: request }]]);

type Meta = DbWithMeta["meta"];

const catalogOf = (meta: Meta, forkMeta: Meta): Array<DbWithMeta & { sizeBytes: number }> => [
  { meta: {}, name: "shop_dev", sizeBytes: 1 },
  { meta: { clonedAt: "2026-12-01T12:00:00Z", clonedFrom: "shop_snapshot", ...meta }, name: "shop_dev_add_sale", sizeBytes: 1 },
  { meta: { clonedAt: "2026-12-02T12:00:00Z", clonedFrom: "shop_dev_add_sale", ...forkMeta }, name: "shop_dev_new_cart", sizeBytes: 1 },
];

/** The base, the database of `add-sale`, a fork of that for `new-cart`, and a worktree of `fix-tax` without one. */
const rowsOf = (catalog: ReturnType<typeof catalogOf>): TreeDb[] =>
  treeOf({
    catalog,
    checkpoints: [],
    currentDb: null,
    naming,
    worktrees: [
      { branch: "main", isMain: true, path: "/code/shop" },
      { branch: "fix-tax", isMain: false, path: "/code/shop-fix-tax" },
    ],
  });

const [SALE, CART, TAX] = ["shop_dev_add_sale", "shop_dev_new_cart", "worktree:/code/shop-fix-tax"];
const rowIn = (rows: TreeDb[], name: string): TreeDb => rows.find((db) => db.name === name) as TreeDb;

const migrationsAhead = (...names: string[]): TreeDb["migrations"] => ({
  ...assessMigrationStatus({ applied: names, mainOnDisk: [], worktreeOnDisk: names }),
  guarded: true,
});

interface Setup {
  forkMeta?: Meta;
  forkMigrations?: string[];
  meta?: Meta;
  migrations?: string[];
  random?: boolean;
}

function nameAll(known: Map<string, BranchWork> | null, setup: Setup = {}): { rows: TreeDb[]; works: Map<string, BranchWork> } {
  const catalog = catalogOf(setup.meta ?? {}, setup.forkMeta ?? {});
  const rows = rowsOf(catalog);

  for (const [db, migrations] of [
    [SALE, setup.migrations],
    [CART, setup.forkMigrations],
  ] as const) {
    if (migrations) {
      rowIn(rows, db).migrations = migrationsAhead(...migrations);
    }
  }

  return { rows, works: nameRows(rows, { dbs: catalog, naming, randomNames: setup.random ?? false, work: known }) };
}

const named = (...args: Parameters<typeof nameAll>): TreeDb[] => nameAll(...args).rows;
const sale = (...args: Parameters<typeof nameAll>): About | null => rowIn(named(...args), SALE).about;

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

  it("does not take a hash for the name of a migration, nor the time in one for a word", () => {
    const hashes = ["a".repeat(64), `sha256:${"b".repeat(64)}`];

    expect(sale(null, { meta: recorded, migrations: ["20261201T0930_add_price", ...hashes] })?.text).toBe("add price");
    expect(sale(work("add-sale", ["First"]), { meta: recorded, migrations: hashes })?.text).toBe("First");

    expect(sale(null, { meta: recorded, migrations: ["shop.0002_add_price"] })?.text).toBe("add price");
    expect(sale(null, { meta: recorded, migrations: ["shop.0002_add_price (not the same file: 1a2b3c4)"] })?.text).toBe("add price");

    // Alembic's, without and with the day before it, and one of which the file is gone.
    for (const name of ["27594b0185f6_add_price", "2026_12_01-27594b0185f6_add_price", "2026_12_01_0930-27594b0185f6_add_price"]) {
      expect(sale(null, { meta: recorded, migrations: [name, "ca0b729065ad"] })?.text).toBe("add price");
    }

    // One that was made without a message.
    for (const name of ["27594b0185f6_", "2026_12_01-27594b0185f6_"]) {
      expect(sale(work("add-sale", ["First"]), { meta: recorded, migrations: [name] })?.text).toBe("First");
    }
  });

  it("says nothing of a fork by the migrations of the branch that it is a copy of", () => {
    const cart = (known: Map<string, BranchWork> | null, setup: Setup): About | null =>
      rowIn(named(known, { ...setup, forkMeta: { worktreeBranch: "new-cart" } }), CART).about;

    const own = [...migrations, "20261203093000_add_cart"];
    const commits = work("new-cart", ["Start a cart"]);

    expect(cart(commits, { forkMigrations: own, migrations })?.text).toBe("add cart");
    expect(cart(commits, { forkMigrations: migrations, migrations })?.text).toBe("Start a cart");
    expect(cart(null, { forkMigrations: migrations, migrations })).toBeNull();
    // Whose they are can't be told without those of the other.
    expect(cart(commits, { forkMigrations: own })?.text).toBe("Start a cart");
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
    const tax = (request: MergedRequest): About | null => rowIn(named(work("fix-tax", [], request)), TAX).about;

    expect(tax(merged({ isSame: false }))).toBeNull();
    expect(tax(merged())?.source).toBe("pull_request");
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
    const { rows, works } = nameAll(known, { meta: { worktreeBranch: "add-sale" }, migrations: ["20261201_add_price"] });
    const texts = await searchTexts("/nowhere", rows, works);
    const found = (row: string, typed: string): string[] | undefined => findRows(rows, texts, wordsOf(typed)).get(row);

    expect(found(SALE, " sale  SHOP ")).toEqual([]);
    expect(found(SALE, "round sale")).toEqual(["Round prices"]);
    expect(found(SALE, "round prices ui")).toEqual(["Round prices", "[UI] Sale"]);
    expect(found(SALE, "add_price")).toEqual(["20261201_add_price"]);
    expect(found(SALE, "round tax")).toBeUndefined();
    expect(found(TAX, "fix-tax")).toEqual([]);
    expect(found(TAX, "code")).toBeUndefined();
    expect(found("shop_dev", "round")).toBeUndefined();
    expect(findRows(rows, new Map(), ["fix-tax"])).toEqual(new Map([[TAX, []]]));
  });
});
