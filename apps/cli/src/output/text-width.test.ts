import { describe, expect, it } from "vitest";

import { fieldText } from "../field";
import type { TreeDb } from "../project-tree";
import { layoutFrame } from "../view/frame";
import { tableView } from "./table-view";
import { clip, shorten, wrap } from "./text";
import { graphemes, padEnd, painter, takeEnd, takeStart, textWidth } from "./text-width";
import { renderTree } from "./tree-lines";

const FAMILY = "👨‍👩‍👧";
const plain = painter(false);
/** Marks the cursor, so it can be found in what is drawn. */
const marked = (style: unknown, text: string): string => (style === "inverse" ? `[${text}]` : text);

describe("text measured in columns", () => {
  it("counts wide characters and emoji as two, colour codes as none", () => {
    expect(textWidth("データ")).toBe(6);
    expect(textWidth("🚀")).toBe(2);
    expect(textWidth(FAMILY)).toBe(2);
    expect(textWidth("\u001B[31mred\u001B[39m")).toBe(3);
    // Every symbol the views draw themselves.
    expect(textWidth("●◇◌◆○▲✓·✕├─│└…❯⌂←↑↓✗⠼")).toBe(21);
  });

  it("cuts from either end without splitting a character", () => {
    expect(takeStart("データ", 5)).toBe("デー");
    expect(takeEnd("データ", 5)).toBe("ータ");
    expect(takeStart(`${FAMILY}x`, 1)).toBe("");
    expect(takeStart("abc", 0)).toBe("");
    expect(takeEnd("abc", 0)).toBe("");
  });

  it("pads, shortens and wraps to columns", () => {
    expect(padEnd("データ", 8)).toBe("データ  ");
    expect(textWidth(shorten("~/プロジェクト/データベース/🚀-launch", 20))).toBeLessThanOrEqual(20);
    expect(shorten("~/a/データ", 10)).toBe("~/a/データ");
    expect(wrap("データ ベース", 8)).toEqual(["データ", "ベース"]);
  });

  it("clips a coloured line to columns, and puts nothing after the cut", () => {
    expect(clip("\u001B[31mデータ\u001B[39mab", 5)).toBe("\u001B[31mデー\u001B[39m");
    expect(clip("\u001B[31mab\u001B[39mcd", 3)).toBe("\u001B[31mab\u001B[39mc");
  });
});

describe("a text field with wide characters", () => {
  const value = `~/データベース/🚀/${FAMILY}/feature`;

  it("never takes more than its room and always shows the cursor's character", () => {
    let cursor = 0;
    for (const cell of [...graphemes(value), " "]) {
      for (const room of [6, 10, 17, 80]) {
        expect(textWidth(fieldText(value, cursor, room, plain))).toBeLessThanOrEqual(room);
        expect(fieldText(value, cursor, room, marked)).toContain(`[${cell}]`);
      }
      cursor += cell.length;
    }
  });
});

describe("the database views with wide characters in a path", () => {
  const db = (over: Partial<TreeDb>): TreeDb =>
    ({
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
  };

  it.each([60, 80, 100])("keeps every line of the full-screen view within %i columns", (width) => {
    const view = tableView(dbs, { ...options, columns: width - 5 });
    for (const row of view.rows) {
      expect(textWidth(row.text)).toBeLessThanOrEqual(width - 5);
    }
    const { lines } = layoutFrame(
      {
        actions: [],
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
    const ends = renderTree(current, { ...options, columns: 70 })
      .split("\n")
      .filter((line) => line.endsWith("← here"))
      .map((line) => textWidth(line));
    expect(ends).toHaveLength(3);
    expect(new Set(ends).size).toBe(1);
  });
});
