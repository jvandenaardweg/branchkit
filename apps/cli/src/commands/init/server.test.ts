import { expect, it } from "vitest";

import { baseChoices, familyKey } from "./server";

it("offers every database that can be a base: no copy, no backup of any of them, and not Postgres' own", () => {
  const db = (name: string, meta = {}) => ({ meta, name, sizeBytes: null });
  const databases = [
    db("crm"),
    db("postgres"),
    db("shop_development"),
    db("shop_development_bak_20261223060457"),
    db("shop_dev_feature", { clonedFrom: "shop_snapshot", createdBy: "branchkit" }),
  ];
  expect(baseChoices(databases).map(({ name }) => name)).toEqual(["crm", "shop_development"]);
});

it("knows a database again on a server in a folder with a percent sign in its name", () => {
  expect(familyKey("postgres://me@%2Ftmp%2F100%25/shop")).toBe(familyKey("postgres://you@%2Ftmp%2F100%25:5432/shop"));
});
