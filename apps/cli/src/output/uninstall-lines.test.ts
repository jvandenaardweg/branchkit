import { describe, expect, it } from "vitest";

import { wholePart } from "../actions/parts";
import type { DoomedDb } from "../actions/uninstall";
import { databaseLines, shortLines } from "./uninstall-lines";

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

    const lines = shortLines(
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
      [wholePart("a", "its setup in .git", () => null), wholePart("b", "its setup in .git", () => null)],
      [{ database: "shop_dev_x", file: "/home/me/x/.env", keys: ["DATABASE_URL", "DIRECT_URL"] }],
      "shop_dev",
      "/home/me"
    );

    expect(trimmed(lines)).toEqual([
      "",
      "Drops the databases of these branches:",
      "  add-sale     shop_dev_add_sale · 1.0 MB · 1 checkpoint",
      "  (no branch)  shop_dev_x · of another clone: ~/other/.git",
      "",
      "Also removes:",
      "  1 checkpoint of databases that are gone",
      "  3 backups of shop_dev · 3.0 MB · 2026-12-02 to 2026-12-30",
      "  1 copy that Branchkit works with",
      "  its setup in .git",
      "",
      "Your env files stay as they are, so you change these yourself afterwards:",
      "  DATABASE_URL and DIRECT_URL in ~/x/.env",
    ]);
  });

  it("have no day for a backup without one", () => {
    expect(shortLines([db("shop_dev_bak_1", { kind: "backup" })], [], [], "shop_dev", "/home/me")).toEqual([
      "",
      "Removes:",
      "  1 backup of shop_dev",
    ]);
  });
});
