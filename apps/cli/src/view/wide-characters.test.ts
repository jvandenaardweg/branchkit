import { describe, expect, it } from "vitest";

import { tableView } from "../output/table-view";
import { textWidth } from "../output/text-width";
import { renderList } from "../output/tree-lines";
import type { TreeDb } from "../project-tree";
import { layoutFrame } from "./frame";

describe("the database views with wide characters in a path", () => {
  const db = (over: Partial<TreeDb>): TreeDb =>
    ({
      about: null,
      at: null,
      branch: null,
      checkpoint: null,
      current: false,
      freshness: null,
      from: null,
      migrations: null,
      name: "shop_development",
      orphan: false,
      parent: null,
      path: null,
      pinned: false,
      role: "base",
      sizeBytes: 1000,
      snapshotDrift: null,
      ...over,
    }) as TreeDb;

  const dbs = [
    db({ path: "/home/me/shop" }),
    db({
      about: { number: null, source: "commit", text: "データベース分岐の検索を追加する 🚀 データベース分岐の検索" },
      branch: "機能/検索",
      name: "shop_dev_search",
      path: "/home/me/プロジェクト/データベース分岐/🚀-search",
      pinned: true,
      role: "branch",
    }),
    db({ branch: "b", name: "shop_dev_b", path: "/home/me/b", pinned: true, role: "branch" }),
  ];

  const options = {
    color: false,
    home: "/home/me",
    naming: { baseDbName: "shop_development", devDbPrefix: "shop_dev_", snapshotDbName: "shop_snapshot" } as never,
    now: 0,
    project: "ショップ",
    server: "localhost:5432",
    startCopies: [],
    unfinished: [],
  };

  it.each([60, 80, 100])("keeps every line of the full-screen view within %i columns", (width) => {
    const view = tableView(dbs, { ...options, columns: width - 5 });

    for (const row of view.rows) {
      expect(textWidth(row.text)).toBeLessThanOrEqual(width - 5);
      expect(row.text.includes("🔒")).toBe(row.db.pinned);
    }

    const { lines } = layoutFrame(
      {
        busy: [],
        color: false,
        columns: view.columns,
        details: [{ label: "path", value: `/home/me/${"データ".repeat(30)}` }],
        header: view.facts,
        here: -1,
        prompt: { cursor: 0, kind: "input", label: "名前", value: "データ".repeat(30) },
        rows: view.rows.map((row) => row.text),
        selected: 0,
        top: 0,
        width,
      },
      30
    );

    for (const line of lines) {
      // The rules are drawn one wider and clipped with the rest.
      expect(textWidth(line)).toBeLessThanOrEqual(width - 1);
    }
  });

  it("lines up what follows a path in the plain tree", () => {
    const current = dbs.map((entry) => ({ ...entry, current: true }));

    const ends = renderList(current, { ...options, columns: 70 })
      .split("\n")
      .filter((line) => line.endsWith("← here"))
      .map((line) => textWidth(line));

    expect(ends).toHaveLength(3);
    expect(new Set(ends).size).toBe(1);
  });
});
