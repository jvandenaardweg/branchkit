import { assessMigrationStatus } from "@branchkit/core/worktree-migrations";
import { defaultNamingForBase } from "@branchkit/core/worktree-naming";
import { describe, expect, it } from "vitest";

import type { TreeDb } from "../project-tree";
import { treeOf } from "../testing/tree";
import { tableView } from "./table-view";
import { type RenderOptions, snapshotSync } from "./tree-lines";

const naming = defaultNamingForBase("shop_development");
const NOW = Date.parse("2026-12-15T12:00:00Z");
const ago = (hours: number): string => new Date(NOW - hours * 3_600_000).toISOString();
const GB = 1024 ** 3;

const dbs = treeOf({
  catalog: [
    { meta: {}, name: "shop_development", sizeBytes: 2.4 * GB },
    { meta: { snapshotAt: ago(2) }, name: "shop_snapshot", sizeBytes: 2 * GB },
    { meta: { clonedAt: ago(14 * 24), clonedFrom: "shop_snapshot" }, name: "shop_dev_me_5f6376", sizeBytes: 2.4 * GB },
    {
      meta: { clonedAt: ago(21 * 24), clonedFrom: "shop_snapshot" },
      name: "shop_dev_feat_report_data",
      sizeBytes: 1.8 * GB,
    },
  ],
  checkpoints: [],
  currentDb: "shop_development",
  leftOver: new Map([["shop_dev_feat_report_data", null]]),
  naming,
  worktrees: [
    { branch: "main", isMain: true, path: "/Users/me/Projects/shop" },
    { branch: "me/5f6376", isMain: false, path: "/Users/me/.grok/build-desktop/worktrees/shop/5f6376" },
  ],
});
const branch = dbs.find((db) => db.name === "shop_dev_me_5f6376");
if (branch) {
  branch.migrations = {
    ...assessMigrationStatus({ applied: ["a", "b"], mainOnDisk: ["a"], worktreeOnDisk: ["a", "b"] }),
    guarded: true,
  };
}

const options: RenderOptions & { columns: number } = {
  color: false,
  columns: 100,
  home: "/Users/me",
  naming,
  now: NOW,
  project: "shop",
  server: "localhost:5432",
  startCopies: [],
};

describe("tableView", () => {
  it("still fits a chain of forks deeper than the name column on a narrow terminal", () => {
    const names = Array.from({ length: 14 }, (_, index) => `shop_dev_${index}`);
    const chain = treeOf({
      catalog: [
        { meta: {}, name: "shop_development", sizeBytes: GB },
        { meta: { snapshotAt: ago(2) }, name: "shop_snapshot", sizeBytes: GB },
        ...names.map((name, index) => ({ meta: { clonedFrom: names[index - 1] ?? "shop_snapshot" }, name, sizeBytes: GB })),
      ],
      checkpoints: [],
      currentDb: null,
      naming,
      worktrees: [],
    });
    expect(tableView(chain, { ...options, columns: 60 }).rows).toHaveLength(16);
  });

  it("lines every row up under the column titles, with the worktree last", () => {
    const view = tableView(dbs, options);
    const columnAt = (title: string): number => view.columns.indexOf(title);

    expect(view.columns.split(/\s{2,}/)).toEqual(["DATABASE", "SIZE", "AGE", "STATUS", "WORKTREE"]);
    const rows = view.rows.map((row) => row.text);
    for (const row of rows) {
      expect(row.slice(columnAt("WORKTREE") - 2, columnAt("WORKTREE"))).toBe("  ");
    }
    expect(rows[2].slice(columnAt("STATUS"))).toMatch(/^▲ 1 not on main/);
    expect(rows[3].slice(columnAt("STATUS"))).toMatch(/^orphan\s+–$/);
    expect(rows[2].slice(columnAt("AGE") - 1, columnAt("STATUS"))).toContain("14d");
  });

  it("cuts the worktree path, never the status, to fit the terminal", () => {
    const rows = tableView(dbs, options).rows.map((row) => row.text);

    for (const row of rows) {
      expect(row.length).toBeLessThanOrEqual(100);
    }
    expect(rows[2]).toContain("▲ 1 not on main");
    expect(rows[2]).toContain("…");
  });

  describe("while a database is looked for", () => {
    const found = (find: string, color = false): string[] => tableView(dbs, { ...options, color, find }).rows.map((row) => row.text);

    it("shows only the names with those letters in that order, the best match first, without the lines of the tree", () => {
      expect(found("dev").map((row) => /\S+(?= {2})/.exec(row.slice(2))?.[0])).toEqual([
        "shop_dev_me_5f6376",
        "shop_development",
        "shop_dev_feat_report_data",
      ]);
      expect(found("ftrep")).toEqual([expect.stringMatching(/^○ shop_dev_feat_report_data +1\.8 GB/)]);
      expect(found("data feat")).toHaveLength(1);
      expect(found("zz")).toEqual([]);
    });

    it("finds all of them, however many there are", () => {
      const many = Array.from({ length: 30 }, (_, index) => ({ ...dbs[0], name: `shop_dev_${index}` }));
      expect(tableView(many, { ...options, find: "sd" }).rows).toHaveLength(30);
    });

    it("shows the whole tree until something is typed", () => {
      expect(found(" ")).toEqual(tableView(dbs, options).rows.map((row) => row.text));
    });

    it("marks the letters it was found by, and keeps the columns where they were", () => {
      const [cyan, plain] = ["\u001B[36m\u001B[4m", "\u001B[24m\u001B[39m"];
      expect(found("me5", true)[0]).toContain(
        `shop_dev_${["m", "e"].map((letter) => cyan + letter + plain).join("")}_${cyan}5${plain}f6376`
      );
      const { columns } = tableView(dbs, options);
      expect(found("me5")[0].indexOf("▲")).toBe(columns.indexOf("STATUS"));
    });
  });
});

describe("snapshotSync", () => {
  const snapshot = dbs.find((db) => db.role === "snapshot") as TreeDb;
  const sync = (fields: Partial<TreeDb>): string | undefined => snapshotSync({ ...snapshot, ...fields })?.text;

  it("says whether the snapshot matches base: schema first, then data written since", () => {
    expect(sync({ freshness: { changedRows: null, snapshotAt: null, state: "fresh" }, snapshotDrift: { ahead: 0, behind: 0 } })).toBe(
      "✓ in sync"
    );
    expect(sync({ freshness: { changedRows: 42, snapshotAt: null, state: "stale" }, snapshotDrift: { ahead: 0, behind: 0 } })).toBe(
      "▲ base has newer data (~42 rows)"
    );
    expect(sync({ freshness: { changedRows: 42, snapshotAt: null, state: "stale" }, snapshotDrift: { ahead: 0, behind: 2 } })).toBe(
      "▲ 2 behind base"
    );
  });

  it("counts current data as in sync when there is no migration tool to compare schemas, and says nothing when nothing is known", () => {
    expect(sync({ freshness: { changedRows: null, snapshotAt: null, state: "fresh" }, snapshotDrift: null })).toBe("✓ in sync");
    expect(sync({ freshness: null, snapshotDrift: null })).toBeUndefined();
  });
});
