import { formatSize } from "@branchkit/core/format-size";
import { go as search } from "fuzzysort";

import { NO_WORK } from "../about";
import { type ListedRow, rowLabel, type TreeDb } from "../project-tree";
import { clip, escaped, formatAge, lock } from "./text";
import { cut, painter, textWidth } from "./text-width";
import { glyph, headerFacts, type RenderOptions, status, treeLines } from "./tree-lines";

/** The interactive view's tree: fixed columns under a header row, what each is about last so it is the one cut short. */
interface TableView {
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
  if (db.about !== null) {
    return { isWork: true, text: escaped(db.about.text) };
  }

  if (db.role === "base") {
    return { isWork: false, text: "the base" };
  }

  return { isWork: false, text: db.idle ? NO_WORK : "–" };
}

interface Cell {
  about: { isWork: boolean; text: string };
  age: string;
  db: ListedRow;
  lock: string;
  name: string;
  pill: ReturnType<typeof status>;
  prefix: string;
  size: string;
  status: string;
}

/** The cells that a search shows, as `find` of {@link tableView} says. In this order the lines of the tree lead nowhere. */
function matching(cells: Cell[], find: string, found: ReadonlyMap<string, string[]>, paint: ReturnType<typeof painter>): Cell[] {
  // All that match, a weak match too.
  const byName = search(find, cells, { key: "name", limit: 0, threshold: 0 }).map((result) => ({
    ...result.obj,
    name: result.highlight((letters) => paint(["cyan", "underline"], letters)).join(""),
  }));

  const named = new Set(byName.map(({ db }) => db));
  const all = [...byName, ...cells.filter(({ db }) => found.has(db.name) && !named.has(db))];

  return all
    .toSorted((a, b) => Number(found.has(b.db.name)) - Number(found.has(a.db.name)))
    .map((cell) => {
      const [text] = found.get(cell.db.name) ?? [];

      return { ...cell, prefix: "", ...(text !== undefined && { about: { isWork: true, text: escaped(text) } }) };
    });
}

/**
 * `find`: only the databases with these letters in their name, in this order, and those of `found`. These go first, the best match
 * of a name before the others. All of them when it is empty.
 */
export function tableView(dbs: TreeDb[], options: RenderOptions & { columns: number; find?: string }): TableView {
  const paint = painter(options.color);

  const cells = treeLines(dbs).map(({ db, prefix }): Cell => {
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

  const shown = options.find ? matching(cells, options.find, options.found ?? new Map(), paint) : cells;

  const rows = shown.map((c) => {
    const { char, style } = glyph(c.db);
    // The end of a long name goes, never the lock.
    const room = nameWidth - c.prefix.length - 2 - textWidth(c.lock);
    const name = (textWidth(c.name) <= room ? c.name : `${clip(c.name, room - 1)}…`) + c.lock;
    const pad = " ".repeat(nameWidth - c.prefix.length - 2 - textWidth(name));
    const statusText = c.pill ? paint(c.pill.style, c.pill.text) : "";
    const about = cut(c.about.text, aboutWidth);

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
