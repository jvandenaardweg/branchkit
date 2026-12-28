import { formatSize } from "@branchkit/core/format-size";
import { go as search } from "fuzzysort";

import { type ListedRow, rowLabel, type TreeDb } from "../project-tree";
import { clip, cutEnd, escaped, formatAge, lock } from "./text";
import { painter, textWidth } from "./text-width";
import { glyph, headerFacts, type RenderOptions, status, treeLines } from "./tree-lines";

/** The interactive view's tree: fixed columns under a header row, what each is about last so it is the one cut short. */
export interface TableView {
  /** The column titles, aligned with the rows. */
  columns: string;
  /** The header's facts, unstyled: the project first. */
  facts: string[];
  rows: Array<{ db: ListedRow; text: string }>;
}

/** `14m ago` → `14m`: the AGE column's compact form. */
const shortAge = (iso: string, now: number): string => formatAge(iso, now).replace(/ ago$/, "").replace("just now", "now");

/** What the ABOUT column says of a row, and whether that is about the work on it. */
function aboutOf(db: ListedRow): { isWork: boolean; text: string } {
  const other = db.role === "base" ? "your dev database" : db.idle ? "no unmerged commits" : "–";
  return { isWork: db.about !== null, text: db.about === null ? other : escaped(db.about.text) };
}

/**
 * `find`: only the databases with these letters in their name, in this order, and those of `found`. These go first, the best match
 * of a name before the others. All of them when it is empty.
 */
export function tableView(dbs: TreeDb[], options: RenderOptions & { columns: number; find?: string }): TableView {
  const paint = painter(options.color);
  const cells = treeLines(dbs).map(({ db, prefix }) => {
    const pill = status(db);
    return {
      about: aboutOf(db),
      age: db.at === null ? "–" : shortAge(db.at, options.now),
      db,
      lock: lock(db.pinned),
      name: rowLabel(db),
      pill,
      prefix,
      size: db.sizeBytes === null ? "–" : formatSize(db.sizeBytes),
      // Where you are is the interactive view's gutter marker (⌂), not a status.
      status: pill?.text ?? "",
    };
  });
  const width = options.columns;
  const sizeWidth = Math.max(4, ...cells.map((c) => c.size.length));
  const ageWidth = Math.max(3, ...cells.map((c) => c.age.length));
  const statusWidth = Math.max(6, ...cells.map((c) => c.status.length));
  // A name column never takes more than ~45% of the width, so the status always fits.
  const naturalName = Math.max(8, ...cells.map((c) => c.prefix.length + 2 + textWidth(c.name + c.lock)));
  // Nor less than the deepest row's branch lines, its glyph and one character of the name.
  const deepest = Math.max(...cells.map((c) => c.prefix.length + 3 + textWidth(c.lock)));
  const nameWidth = Math.min(naturalName, Math.max(24, deepest, Math.floor(width * 0.45)));
  const aboutWidth = Math.max(8, width - nameWidth - sizeWidth - ageWidth - statusWidth - 8);

  const columns = paint(
    "dim",
    ["DATABASE".padEnd(nameWidth), "SIZE".padStart(sizeWidth), "AGE".padStart(ageWidth), "STATUS".padEnd(statusWidth), "ABOUT"].join("  ")
  );
  // All that match, a weak match too. In this order the lines of the tree lead nowhere.
  const byName = search(options.find ?? "", cells, { key: "name", limit: 0, threshold: 0 }).map((result) => ({
    ...result.obj,
    name: result.highlight((letters) => paint(["cyan", "underline"], letters)).join(""),
    prefix: "",
  }));
  const { found = new Map<string, string[]>() } = options;
  const named = new Set(byName.map(({ db }) => db.name));
  const byText = cells.filter(({ db }) => found.has(db.name) && !named.has(db.name)).map((cell) => ({ ...cell, prefix: "" }));
  const matches = [...byName.filter(({ db }) => found.has(db.name)), ...byText, ...byName.filter(({ db }) => !found.has(db.name))].map(
    (cell) => {
      const [text] = found.get(cell.db.name) ?? [];
      return text === undefined ? cell : { ...cell, about: { isWork: true, text: escaped(text) } };
    }
  );
  const shown = options.find ? matches : cells;
  const rows = shown.map((c) => {
    const { char, style } = glyph(c.db);
    // The end of a long name goes, never the lock.
    const room = nameWidth - c.prefix.length - 2 - textWidth(c.lock);
    const name = (textWidth(c.name) <= room ? c.name : `${clip(c.name, room - 1)}…`) + c.lock;
    const pad = " ".repeat(nameWidth - c.prefix.length - 2 - textWidth(name));
    const statusText = c.pill ? paint(c.pill.style, c.pill.text) : "";
    const about = cutEnd(c.about.text, aboutWidth);
    return {
      db: c.db,
      text: [
        `${paint("dim", c.prefix)}${paint(style, char)} ${c.db.current ? paint("bold", name) : name}${pad}`,
        paint("dim", c.size.padStart(sizeWidth)),
        paint("dim", c.age.padStart(ageWidth)),
        `${statusText}${" ".repeat(statusWidth - c.status.length)}`,
        c.about.isWork ? about : paint("dim", about),
      ].join("  "),
    };
  });
  return { columns, facts: headerFacts(dbs, options), rows };
}
