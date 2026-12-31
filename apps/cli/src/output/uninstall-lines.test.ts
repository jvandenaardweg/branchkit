import { describe, expect, it } from "vitest";

import type { DoomedDb } from "../actions/uninstall";
import { databaseLines, doomedText, fewLines, usedByText } from "./uninstall-lines";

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

  it("are few words in the question, those of another clone first", () => {
    const branch = (name: string): DoomedDb => db(`shop_dev_${name}`, { branch: name });

    const databases = [
      branch("add-sale"),
      db("shop_dev_x", { otherClone: "/home/me/other/.git" }),
      db("ckpt_1", { kind: "checkpoint" }),
      db("shop_dev_bak_1", { kind: "backup" }),
      db("shop_dev_bak_2", { kind: "backup" }),
      db("shop_snapshot", { kind: "copy" }),
    ];

    expect(doomedText(databases, "/home/me")).toBe("2 databases (shop_dev_x of ~/other and add-sale), 1 checkpoint and 2 backups");

    expect(doomedText(["a", "b", "c", "d", "e"].map(branch), "/home/me")).toBe("5 databases (a, b, c and 2 more)");
    expect(doomedText([branch("a")], "/home/me")).toBe("1 database (a)");
    expect(doomedText([db("shop_snapshot", { kind: "copy" })], "/home/me")).toBe("");
  });

  it("have a few lines about rows at most", () => {
    expect(fewLines(["a", "b", "c"])).toEqual(["a", "b", "c"]);
    expect(fewLines(["a", "b", "c", "d"])).toEqual(["a", "b", "c", "and more in 1 other branch"]);
  });
});

describe("Branchkit itself", () => {
  it("names who still uses it", () => {
    const blog = { base: "blog_dev", paths: ["/home/me/blog/.git"] };

    expect(usedByText([], "/home/me")).toBe("");
    expect(usedByText([blog], "/home/me")).toBe(", which ~/blog still uses");
    expect(usedByText([blog, { base: "docs", paths: [] }], "/home/me")).toBe(", which ~/blog and docs still use");
  });
});
