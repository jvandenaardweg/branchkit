import { describe, expect, it } from "vitest";

import { databaseLines } from "./uninstall-lines";

describe("the databases that an uninstall drops", () => {
  it("have only what is known of them", () => {
    const db = {
      branch: null,
      checkpoint: null,
      createdAt: null,
      kind: "branch",
      name: "shop_dev_fix_tax",
      otherClone: null,
      sizeBytes: null,
    } as const;

    expect(databaseLines([db], "shop_dev", "/home/me", 0).map((line) => line.trimEnd())).toEqual([
      "",
      "Drops these databases:",
      "  shop_dev_fix_tax",
    ]);
  });
});
