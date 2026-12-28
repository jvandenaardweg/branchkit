import { expect, it } from "vitest";

import { familyKey } from "../../context";
import { baseChoices } from "./server";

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

it("does not offer a backup from when a long name was only cut, unless nothing else starts like it", () => {
  const db = (name: string) => ({ meta: {}, name, sizeBytes: null });
  const start = "a_very_long_product_name_for_the_acme_office"; // 44 characters
  const [base, backup] = [db(`${start}_billing`), db(`${start}_bak_20261223060457`)];

  expect(baseChoices([backup, base])).toEqual([base]);
  expect(baseChoices([backup])).toEqual([backup]);
});

it("knows a database again on a server in a folder with a percent sign in its name", () => {
  expect(familyKey("postgres://me@%2Ftmp%2F100%25/shop")).toBe(familyKey("postgres://you@%2Ftmp%2F100%25:5432/shop"));
});
