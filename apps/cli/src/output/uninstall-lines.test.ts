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

  it("are only names before the question, but for what nobody expects", () => {
    const rows = doomedRows(
      [db("shop_dev_a"), db("shop_dev_b", { otherClone: "/home/me/other/.git" }), db("shop_snapshot", { kind: "copy" })],
      new Map([["shop_dev_b", "only here: 1 new row in products"]]),
      "/home/me",
      (style, text) => `<${String(style)}>${text}`
    );

    expect(trimmed(rows)).toEqual([
      "  shop_dev_a",
      "  shop_dev_b     of another clone: ~/other · <yellow>only here: 1 new row in products",
      "  shop_snapshot",
    ]);

    expect(doomedRows([], new Map(), "/home/me", (_, text) => text)).toEqual([]);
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
