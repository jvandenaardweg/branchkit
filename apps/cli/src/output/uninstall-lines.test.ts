import { describe, expect, it } from "vitest";

import type { DoomedDb } from "../actions/uninstall";
import { databaseLines, doomedRows, usedByText } from "./uninstall-lines";

const db = (name: string, more: Partial<DoomedDb> = {}): DoomedDb => ({
  branch: null,
  checkpoint: null,
  checkpointOf: null,
  createdAt: null,
  kind: "branch",
  name,
  otherClone: null,
  sizeBytes: null,
  ...more,
});

const trimmed = (lines: string[]): string[] => lines.map((line) => line.trimEnd());

describe("the databases that an uninstall drops", () => {
  it("have only what is known of them", () => {
    expect(trimmed(databaseLines([db("shop_dev_fix_tax")], "shop_dev", "/home/me", 0))).toEqual([
      "",
      "Drops these databases:",
      "  shop_dev_fix_tax",
    ]);
  });

  it("are only a name and a size before the question", () => {
    expect(trimmed(doomedRows([db("shop_dev_a", { sizeBytes: 1024 * 1024 }), db("shop_snapshot", { kind: "copy" })]))).toEqual([
      "These 2 databases are about to be dropped:",
      "  shop_dev_a     1.0 MB",
      "  shop_snapshot",
    ]);

    expect(trimmed(doomedRows([db("shop_dev_a")]))).toEqual(["This database is about to be dropped:", "  shop_dev_a"]);

    expect(doomedRows([])).toEqual([]);
  });
});

describe("Branchkit itself", () => {
  it("names who still uses it", () => {
    const blog = { base: "blog_dev", paths: ["/home/me/blog/.git"] };

    expect(usedByText([], "/home/me")).toBe("");
    expect(usedByText([blog], "/home/me")).toBe(", which ~/blog still uses");
    expect(usedByText([blog, { base: "docs", paths: [] }], "/home/me")).toBe(", which ~/blog and docs still use");

    const many = ["a", "b", "c", "d", "e"].map((base) => ({ base, paths: [] }));

    expect(usedByText(many, "/home/me")).toBe(", which a, b, c and 2 more still use");
  });
});
