/**
 * The page of `diff` in the interactive view: the steps of `diff`, each a list to select from.
 * Enter goes from the tables that differ to one table to one row, esc goes back. Pure layout and keys; the reading
 * is in ./view.
 */
import { type DataDiffDetail, type RowDiff, tableKey } from "@branchkit/core/data-diff";
import type { DifferingRow } from "@branchkit/core/table-rows";

import type { BranchDiff } from "../diff";
import {
  type Block,
  keyText,
  NO_DIFFERENCES,
  noRowsNote,
  notComparedLines,
  otherLines,
  rowBlock,
  rowsBlock,
  schemaBlock,
  STYLE,
  type TableItem,
  tableItems,
  tablesBlock,
  unlisted,
  WORD,
} from "../output/diff-lines";
import { loadingLine } from "../output/loading";
import { clip, keyLine, shorten, wrap } from "../output/text";
import { type Paint, painter, textWidth } from "../output/text-width";
import type { Key } from "../terminal";
import { lineWidth } from "./frame";

/** What there is to select: a table, a column, a row. */
interface Entry {
  lines: string[];
  /** What enter opens. */
  opens?: Pick<DiffView, "row"> | Pick<DiffView, "table">;
  /** How many it stands for, when not one. */
  stands?: number;
}

/** Entries below their column titles. */
interface Section {
  entries: Entry[];
  titles?: string;
}

/** Where a step of the page is, as last drawn. */
interface Place {
  /** The selected entry; null until a key moves it. */
  selected: number | null;
  /** The first line in view. */
  top: number;
}

/** What {@link diffPage} drew, for the next key to go by. */
interface Drawn {
  entries: number;
  /** What `sections` were made from: they are kept until one of these is another. */
  from: unknown[];
  /** How many lines of the list fit. */
  fits: number;
  opens?: Entry["opens"];
  sections: Section[];
  selected: number;
}

export interface DiffView {
  /** Which rows differ per table, to list them by. */
  detail: DataDiffDetail;
  diff: BranchDiff;
  drawn: Drawn;
  /** The place in each step: the tables, the table and the row. */
  places: Place[];
  project: string;
  /** When the page began to read what the open step lists. */
  readingSince: number;
  /** The open row; null on the steps above it. */
  row: DifferingRow | null;
  /** Per table (by tableKey) the rows that differ, or why they could not be read. Absent while they are. */
  rows: Map<string, DifferingRow[] | string>;
  /** The open table; null on the step above it. */
  table: TableItem | null;
  /** The open row as each side has it, or why it could not be read; null while it is. */
  values: RowDiff | string | null;
}

const START: Place = { selected: null, top: 0 };

/** The page as it opens: the tables, from the top. */
export const openDiff = (compared: { detail: DataDiffDetail; diff: BranchDiff }, project: string): DiffView => ({
  ...compared,
  drawn: { entries: 0, fits: 1, from: [], sections: [], selected: 0 },
  places: [START, START, START],
  project,
  readingSince: 0,
  row: null,
  rows: new Map(),
  table: null,
  values: null,
});

/** How many steps deep the page is: 0 at the tables, 1 in a table, 2 in a row. */
const stepOf = ({ row, table }: DiffView): number => [table, row].filter((open) => open !== null).length;

/** What a key changes in the page; null when it leaves the page. */
export function diffKey(view: DiffView, key: Key): Partial<DiffView> | null {
  const { entries, fits, opens, selected } = view.drawn;
  const step = stepOf(view);
  const at = (index: number, place: Place): Pick<DiffView, "places"> => ({ places: view.places.with(index, place) });

  const move = (by: number): Partial<DiffView> => {
    const { top } = view.places[step];

    // A row has nothing to select in it, so there the keys scroll.
    return at(
      step,
      step === 2 ? { selected: null, top: Math.max(0, top + by) } : { selected: Math.max(0, Math.min(entries - 1, selected + by)), top }
    );
  };

  switch (key.name) {
    case "up":
    case "k":
      return move(-1);
    case "down":
    case "j":
      return move(1);
    case "space":
    case "pagedown":
      return move(Math.max(1, fits - 1));
    case "pageup":
      return move(-Math.max(1, fits - 1));
    case "return":
    case "enter":
      return opens === undefined ? {} : { ...opens, ...at(step + 1, START), values: null };
    case "escape":
      return [null, { table: null }, { row: null }][step];
    default:
      return {};
  }
}

const listed = ({ items, titles }: Block, opens?: (index: number) => Entry["opens"]): Section => ({
  entries: items.map((lines, index) => ({ lines, opens: opens?.(index) })),
  titles,
});

/** What is still being read for the open step; null when it is all there. */
function toRead({ row, rows, table, values }: DiffView): string | null {
  if (row !== null) {
    return values === null ? "read the row" : null;
  }

  return table?.data === undefined || rows.has(tableKey(table.ref)) ? null : "read the rows";
}

/** What a step needs to draw itself. */
interface Drawing {
  /** The view opens any branch, so the commands it names say which. */
  branchArg: string[];
  color: boolean;
  columns: number;
  loading: Section;
  text: (note: string, style?: "dim" | "red", stands?: number) => Section;
}

/** The first step: the tables that differ. */
function tableSections(diff: DiffView["diff"], { color, columns, text }: Drawing): Section[] {
  const items = tableItems(diff);
  const others = otherLines(diff, color);

  return [
    ...(items.length > 0 ? [listed(tablesBlock(items, color, columns), (index) => ({ table: items[index] }))] : []),
    ...(others.length > 0 ? [{ entries: others.map((line) => ({ lines: [line] })) }] : []),
    ...(items.length + others.length === 0 ? [text(`${NO_DIFFERENCES} ${notComparedLines(diff.notCompared).join(". ")}`)] : []),
  ];
}

/** The second step: the rows of one table. */
function rowSections(
  table: TableItem,
  rows: ReturnType<DiffView["rows"]["get"]>,
  { branchArg, color, columns, loading, text }: Drawing
): Section[] {
  const schema = schemaBlock(table, color, columns);
  const above = schema === null ? [] : [listed(schema)];

  if (rows === undefined || typeof rows === "string") {
    return [...above, rows === undefined ? loading : text(rows, "red")];
  }

  if (rows.length === 0) {
    return [...above, text(noRowsNote(table, branchArg))];
  }

  const more = unlisted(table, rows);

  return [
    ...above,
    listed(rowsBlock(rows, color, columns, Math.max(16, columns - 36)), (index) => ({ row: rows[index] })),
    ...(more > 0 ? [text(`… ${more.toLocaleString("en-US")} more, not listed here`, "dim", more)] : []),
  ];
}

/** The last step: the values of one row. */
function valueSections(table: TableItem, values: DiffView["values"], { branchArg, color, columns, loading, text }: Drawing): Section[] {
  if (values === null || typeof values === "string") {
    return [values === null ? loading : text(values, "red")];
  }

  const { block, notes } = rowBlock([...branchArg, table.name], values, color, columns);

  return [
    ...(block === null ? [] : [listed(block)]),
    ...(notes.length > 0 ? [{ entries: notes.flatMap((note) => text(note, "dim").entries) }] : []),
  ];
}

/** What the open step lists, in at most `columns`; `reading` in place of what is still being read. */
function sectionsOf(view: DiffView, reading: string | null, color: boolean, columns: number): Section[] {
  const paint = painter(color);
  const { diff, row, table, values } = view;

  const drawing: Drawing = {
    branchArg: [diff.branch ?? diff.database],
    color,
    columns,
    loading: { entries: [{ lines: [`  ${paint("cyan", String(reading))}`] }] },
    text: (note, style, stands) => ({
      entries: [{ lines: wrap(note, columns - 2).map((line) => `  ${style ? paint(style, line) : line}`), stands }],
    }),
  };

  if (table === null) {
    return tableSections(diff, drawing);
  }

  if (row === null) {
    return rowSections(table, table.data === undefined ? [] : view.rows.get(tableKey(table.ref)), drawing);
  }

  return valueSections(table, values, drawing);
}

/** Where the page is, e.g. `shop › feature/coupons › orders`: from the end when it does not all fit. */
function crumbsLine(view: DiffView, paint: Paint, width: number): string {
  const { diff, project, row, table } = view;
  const change = row?.change ?? table?.schema?.change ?? "changed";
  const suffix = change === "changed" ? "" : `  ${WORD[change]}`;
  const parts = [project, diff.branch ?? diff.database, ...(table ? [table.name] : []), ...(row ? [keyText(row.pk)] : [])];
  const separator = "  ›  ";

  while (parts.length > 1 && textWidth(parts.join(separator) + suffix) > width) {
    parts.shift();
  }

  const last = shorten(parts.splice(-1)[0], Math.max(1, width - suffix.length));

  return `${paint("dim", parts.map((part) => part + separator).join(""))}${paint("bold", last)}${paint(STYLE[change], suffix)}`;
}

/** The keys of a step, with what they do in short when that is all that fits. */
function keysLine(step: number, opens: boolean, color: boolean, width: number): string {
  const back = ["databases", "tables", "rows"][step];

  const [long, short] = [
    [`open the ${step === 0 ? "table" : "row"}`, `back to the ${back}`],
    ["open", "back"],
  ].map(([open, leave]) =>
    keyLine(color, ["↑↓", step === 2 ? "scroll" : "select"], ...(opens ? [["enter", open] as [string, string]] : []), ["esc", leave])
  );

  return ` ${textWidth(long) < width ? long : short}`;
}

/** The page for a terminal of this size, and where it then is. */
export function diffPage(
  view: DiffView,
  color: boolean,
  width: number,
  height: number,
  now: number
): Pick<DiffView, "drawn" | "places"> & { lines: string[] } {
  const paint = painter(color);
  const room = lineWidth(width);
  const step = stepOf(view);
  const { row, table, values } = view;
  const what = toRead(view);
  const reading = what === null ? null : loadingLine(what, view.readingSince, now);
  // Laying out a row takes a while when its values are large, and most keys only scroll.
  const from = [table, row, values, table && view.rows.get(tableKey(table.ref)), reading, color, room];

  const sections = from.every((part, index) => part === view.drawn.from[index])
    ? view.drawn.sections
    : sectionsOf(view, reading, color, room);

  const entries = sections.flatMap((section) => section.entries);
  let next = 0;

  /** Every line of the list, with the entry it is of and the titles it stands below. */
  const list = sections.flatMap(({ entries: own, titles }, index) => [
    ...(index > 0 ? [{ entry: -1, text: "", titles: "" }] : []),
    ...(titles === undefined ? [] : [{ entry: -1, text: titles, titles }]),
    ...own.flatMap(({ lines }) => {
      const entry = next;

      next += 1;

      return lines.map((text) => ({ entry, text, titles: titles ?? "" }));
    }),
  ]);

  // Above it: the header and a blank. Below: a blank or how many more there are, the rule and the keys.
  const fits = Math.max(1, height - 5);
  const place = view.places[step];
  // On a table the first row, unless its columns push that out of view: then they come first.
  const firstRow = list.slice(0, fits).find(({ entry }) => entries[entry]?.opens !== undefined)?.entry;
  const selected = Math.min(place.selected ?? firstRow ?? 0, entries.length - 1);
  const { opens } = entries[selected];
  let top = Math.min(place.top, Math.max(0, list.length - fits));

  if (step < 2) {
    top = Math.max(top, list.findLastIndex(({ entry }) => entry === selected) - fits + 1);
    // With the line above it: the titles, or what makes way for them below.
    top = Math.max(0, Math.min(top, list.findIndex(({ entry }) => entry === selected) - 1));
  }

  // A lone note is nothing to select.
  const isList = step < 2 && (entries.length > 1 || opens !== undefined);

  const shown = list.slice(top, top + fits).map(({ entry, text, titles }, index) => {
    if (index === 0 && top > 0 && titles !== "") {
      return titles;
    }

    return isList && entry === selected && text === entries[entry].lines[0]
      ? text.replace(/^ {2}(.*?)(?= {2}|$)/, (_, name: string) => `${paint("cyan", "❯")} ${paint("bold", name)}`)
      : text;
  });

  const lastShown = list.slice(0, top + fits).findLast(({ entry }) => entry !== -1)?.entry ?? -1;
  const below = entries.slice(lastShown + 1).reduce((sum, { stands }) => sum + (stands ?? 1), 0);

  const lines = [
    crumbsLine(view, paint, room),
    "",
    ...shown,
    ...Array.from({ length: Math.max(0, fits - list.length) }, () => ""),
    below > 0 ? paint("dim", `  ↓ ${below.toLocaleString("en-US")} more`) : "",
  ].map((line) => clip(line, room));

  return {
    drawn: { entries: entries.length, fits, from, opens, sections, selected },
    lines: [...lines, paint("dim", "─".repeat(width)), clip(keysLine(step, opens !== undefined, color, room), room)],
    places: view.places.with(step, { selected: place.selected === null ? null : selected, top }),
  };
}
