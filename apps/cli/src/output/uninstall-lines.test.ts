import { describe, expect, it } from "vitest";

import { wholePart } from "../actions/parts";
import type { DoomedDb } from "../actions/uninstall";
import { databaseLines, shortRows, staysLine, usedByLines } from "./uninstall-lines";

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

  it("are told in short by branch, and the rest by kind", () => {
    const mb = 1024 * 1024;

    const backup = (day: string): DoomedDb =>
      db(`shop_dev_bak_${day}`, { createdAt: `2026-12-${day}T00:00:00.000Z`, kind: "backup", sizeBytes: mb });

    const rows = shortRows(
      [
        db("shop_dev_add_sale", { branch: "add-sale", sizeBytes: mb }),
        db("shop_dev_x", { otherClone: "/home/me/other/.git" }),
        db("ckpt_1", { checkpoint: "a", checkpointOf: "shop_dev_add_sale", kind: "checkpoint" }),
        db("ckpt_2", { checkpoint: "a", checkpointOf: "shop_dev_gone", kind: "checkpoint" }),
        backup("09"),
        backup("02"),
        backup("30"),
        db("shop_snapshot", { kind: "copy" }),
      ],
      [wholePart("a", "settings in .git", () => null), wholePart("b", "settings in .git", () => null)],
      new Map([["shop_dev_x", "only here: 1 new row in products"]]),
      "/home/me",
      (style, text) => `<${String(style)}>${text}`
    );

    expect(trimmed(rows)).toEqual([
      "  add-sale      1.0 MB · 1 checkpoint",
      "  shop_dev_x    of another clone: ~/other/.git · <yellow>only here: 1 new row in products",
      "  1 checkpoint  of a database that is gone",
      "  3 backups     3.0 MB · 2026-12-02 to 2026-12-30",
      "  the setup     1 copy, settings in .git",
    ]);
  });

  it("have no day for a backup without one", () => {
    expect(trimmed(shortRows([db("shop_dev_bak_1", { kind: "backup" })], [], new Map(), "/home/me", (_, text) => text))).toEqual([
      "  1 backup",
    ]);
  });
});

describe("what stays after an uninstall", () => {
  const env = (name: string) => ({ database: "shop_dev_x", file: `/home/me/${name}/.env`, keys: ["DATABASE_URL"] });

  it("names a few of the env files that have to change", () => {
    expect(staysLine([], "shop_dev", "/home/me")).toBe("Keeps shop_dev and your env files");

    expect(staysLine(["a", "a", "b", "c", "d"].map(env), "shop_dev", "/home/me")).toBe(
      "Keeps shop_dev and your env files. Put shop_dev back afterwards in ~/a/.env, ~/b/.env, ~/c/.env, and 1 more"
    );
  });

  it("names who still uses Branchkit", () => {
    expect(usedByLines([], "/home/me")).toEqual([]);

    expect(
      usedByLines(
        [
          { base: "blog_dev", paths: ["/home/me/blog/.git"] },
          { base: "docs", paths: [] },
        ],
        "/home/me"
      )
    ).toEqual(["Branchkit is still used by blog_dev · ~/blog, docs"]);
  });
});
