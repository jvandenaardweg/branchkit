import { describe, expect, it } from "vitest";

import { inContainerLines, onBaseLines, otherBranchLines, type OtherSetting } from "./env-owner";

const setting = (fields: Partial<OtherSetting>): OtherSetting => ({
  branch: null,
  database: "shop_dev_a",
  file: ".env.local",
  key: "DATABASE_URL",
  ...fields,
});

describe("what is said of settings that lead elsewhere", () => {
  it("one line for each other branch's database, from where this worktree is", () => {
    const settings = [
      setting({ branch: "a" }),
      setting({ branch: "a", key: "DIRECT_URL" }),
      setting({ branch: "a", file: "api/.env" }),
      setting({ branch: "b", database: "shop_dev_b" }),
      // Whose it is can't be told.
      setting({ database: "shop_dev_c" }),
    ];

    expect(otherBranchLines("feature", settings)).toEqual([
      "you're on feature, but DATABASE_URL and DIRECT_URL in .env.local and DATABASE_URL in api/.env lead to shop_dev_a, the database of a",
      "you're on feature, but DATABASE_URL in .env.local leads to shop_dev_b, the database of b",
    ]);

    expect(otherBranchLines("feature", settings.slice(3), "feature")).toEqual([
      "in the folder of feature, DATABASE_URL in .env.local leads to shop_dev_b, the database of b",
    ]);

    expect(otherBranchLines(null, settings.slice(3))).toEqual([
      "you're on a detached HEAD, but DATABASE_URL in .env.local leads to shop_dev_b, the database of b",
    ]);
  });

  it("one line for each database that a setting names on a container's host", () => {
    const toBase = setting({ database: "shop", file: ".env", host: "db" });

    const settings = [
      toBase,
      { ...toBase, key: "DIRECT_URL" },
      setting({ database: "shop", host: "pgsql", key: "DB_DATABASE" }),
      // One that `new` changes.
      setting({}),
    ];

    expect(inContainerLines(settings)).toEqual([
      'DATABASE_URL and DIRECT_URL in .env lead to shop on the host "db", which Branchkit leaves alone',
      'DB_DATABASE in .env.local leads to shop on the host "pgsql", which Branchkit leaves alone',
    ]);

    expect(inContainerLines([setting({})])).toEqual([]);
    // No line of the other kinds is about one of these.
    expect(otherBranchLines("feature", settings.slice(0, 3))).toEqual([]);
  });

  it("one line for all that lead to the base, or none", () => {
    const toBase = setting({ database: "shop" });

    expect(onBaseLines([toBase])).toEqual(["DATABASE_URL in .env.local leads to the shared shop"]);

    expect(onBaseLines([toBase, { ...toBase, key: "DIRECT_URL" }])).toEqual([
      "DATABASE_URL and DIRECT_URL in .env.local lead to the shared shop",
    ]);

    expect(onBaseLines([])).toEqual([]);
  });
});
