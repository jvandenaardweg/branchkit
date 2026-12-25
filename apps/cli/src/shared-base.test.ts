import { describe, expect, it } from "vitest";

import { alsoOnBaseText, type MissingMigration, missingLines, type Place, readSharedBase, type SharedBase } from "./shared-base";

const at = (branch: string): Place => ({ branch, path: `/code/${branch}` });
const lacks = (name: string, worktrees: Place[] = [], onMain = false): MissingMigration => ({ name, onMain, worktrees });
const shared = (fields: Partial<SharedBase>): SharedBase => ({ alsoOnBase: [], missingMigrations: [], ...fields });
const lines = (...missingMigrations: MissingMigration[]): string[] => missingLines("shop_dev", shared({ missingMigrations }));

describe("alsoOnBaseText", () => {
  it("names a few checkouts, one without a branch by its folder", () => {
    expect(alsoOnBaseText(shared({ alsoOnBase: [at("add-sale"), { branch: null, path: "/code/try" }] }))).toBe("add-sale, /code/try");
    expect(alsoOnBaseText(shared({ alsoOnBase: ["a", "b", "c", "d", "e"].map(at) }))).toBe("a, b, c and 2 more");
  });

  it("has nothing to say without any, or when that can't be told", () => {
    expect(alsoOnBaseText(shared({}))).toBeNull();
    expect(alsoOnBaseText(shared({ alsoOnBase: null }))).toBeNull();
  });
});

describe("missingLines", () => {
  it("has nothing to say without any, or when that can't be told", () => {
    expect(lines()).toEqual([]);
    expect(missingLines("shop_dev", shared({ missingMigrations: null }))).toEqual([]);
  });

  it("says that a branch is only behind when the main branch has the migration, whoever else has it", () => {
    expect(lines(lacks("0001_carts", [at("add-sale")], true))).toEqual([
      "shop_dev has 0001_carts, which is on the main branch but not in this folder: merge the main branch into this one",
    ]);
    expect(lines(lacks("0001_carts", [], true), lacks("0002_tax", [], true))[0]).toContain(
      "has 0001_carts, 0002_tax, which are on the main"
    );
  });

  it("says which checkouts have the others, in a line for each group", () => {
    expect(
      lines(lacks("0001_sale", [at("add-sale")]), lacks("0002_sale", [at("add-sale")]), lacks("0001_tax", [at("a"), at("b")]))
    ).toEqual([
      "shop_dev has 0001_sale, 0002_sale, which this folder lacks (add-sale has them). Until this folder has them too, a new migration here can fail or be skipped, also in a copy of shop_dev",
      "shop_dev has 0001_tax, which this folder lacks (a, b have it). Until this folder has it too, a new migration here can fail or be skipped, also in a copy of shop_dev",
    ]);
  });

  it("shortens the hash that Drizzle leaves of a migration that is gone", () => {
    expect(lines(lacks("e7378821768b2cdf7ccb37c06847cf2fcb50259fc6274ffc4160bbb5b1c40dfb"))[0]).toContain(
      "shop_dev has e7378821768b…, which this folder lacks (no worktree here has it)."
    );
  });
});

describe("readSharedBase", () => {
  it("gives null for what it can't find out", async () => {
    const context = {} as Parameters<typeof readSharedBase>[0];
    expect(await readSharedBase(context, { worktrees: [] })).toEqual({ alsoOnBase: null, missingMigrations: null });
    expect(await readSharedBase(context, Promise.reject(new Error("no server")))).toEqual({ alsoOnBase: null, missingMigrations: null });
  });
});
