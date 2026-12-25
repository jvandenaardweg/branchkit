/**
 * The same databases as the table of the interactive view.
 */
import { formatSize } from "@branchkit/core/format-size";

import { rowLabel, type TreeDb } from "../project-tree";
import { escaped, formatAge, shorten, tilde } from "./text";
import { cut, painter, textWidth } from "./text-width";
import { glyph, headerFacts, type RenderOptions, status, treeLines } from "./tree-lines";

/** The interactive view's tree: fixed columns under a header row, the worktree path last so it is the one cut short. */
export interface TableView {
  /** The column titles, aligned with the rows. */
  columns: string;
  /** The header's facts, unstyled: the project first. */
  facts: string[];
  rows: Array<{ db: TreeDb; text: string }>;
}

/** `14m ago` → `14m`: the AGE column's compact form. */
const shortAge = (iso: string, now: number): string => formatAge(iso, now).replace(/ ago$/, "").replace("just now", "now");

export function tableView(dbs: TreeDb[], options: RenderOptions & { columns: number }): TableView {
  const paint = painter(options.color);
  const cells = treeLines(dbs).map(({ db, prefix }) => {
    const pill = status(db);
    // Where you are is the interactive view's gutter marker (⌂), not a status.
    const marks = db.pinned ? "protected" : "";
    return {
      age: db.at === null ? "–" : shortAge(db.at, options.now),
      db,
      name: rowLabel(db),
      pill,
      prefix,
      size: db.sizeBytes === null ? "–" : formatSize(db.sizeBytes),
      status: [pill?.text, marks].filter(Boolean).join("  "),
      worktree: db.path === null ? "–" : escaped(tilde(db.path, options.home)),
    };
  });
  const width = options.columns;
  const sizeWidth = Math.max(4, ...cells.map((c) => c.size.length));
  const ageWidth = Math.max(3, ...cells.map((c) => c.age.length));
  const statusWidth = Math.max(6, ...cells.map((c) => c.status.length));
  // A name column never takes more than ~45% of the width, so the status always fits.
  const naturalName = Math.max(8, ...cells.map((c) => c.prefix.length + 2 + textWidth(c.name)));
  // Nor less than the deepest row's branch lines, its glyph and one character of the name.
  const deepest = Math.max(...cells.map((c) => c.prefix.length + 3));
  const nameWidth = Math.min(naturalName, Math.max(24, deepest, Math.floor(width * 0.45)));
  const worktreeWidth = Math.max(8, width - nameWidth - sizeWidth - ageWidth - statusWidth - 8);

  const columns = paint(
    "dim",
    ["DATABASE".padEnd(nameWidth), "SIZE".padStart(sizeWidth), "AGE".padStart(ageWidth), "STATUS".padEnd(statusWidth), "WORKTREE"].join(
      "  "
    )
  );
  const rows = cells.map((c) => {
    const { char, style } = glyph(c.db);
    const name = cut(c.name, nameWidth - c.prefix.length - 2);
    const pad = " ".repeat(nameWidth - c.prefix.length - 2 - textWidth(name));
    const pillText = c.pill?.text ?? "";
    const statusText = `${c.pill ? paint(c.pill.style, pillText) : ""}${c.status.slice(pillText.length)}`;
    const worktree = shorten(c.worktree, worktreeWidth);
    return {
      db: c.db,
      text: [
        `${paint("dim", c.prefix)}${paint(style, char)} ${c.db.current ? paint("bold", name) : name}${pad}`,
        paint("dim", c.size.padStart(sizeWidth)),
        paint("dim", c.age.padStart(ageWidth)),
        `${statusText}${" ".repeat(statusWidth - c.status.length)}`,
        paint("dim", worktree),
      ].join("  "),
    };
  });
  return { columns, facts: headerFacts(dbs, options), rows };
}
