/**
 * How a comparison reads, in three steps: which tables differ, what differs in one table, and one row in full.
 * Base and branch stand side by side in each. For `diff`, for `promote` before it asks, and for the interactive view.
 */
import {
  type DataDiffProgress,
  type DataDiffTableRef,
  ROW_DIFF_CAP,
  type RowDiff,
  type RowDiffBucket,
  type TableDataDiff,
  tableKey,
  type TableRowCounts,
} from "@branchkit/core/data-diff";
import { dataDiffSummaryLine, dataDiffTableName } from "@branchkit/core/promote-presentation";
import type { ColumnShape, ConstraintDiff, SchemaChange, TableSchemaDiff } from "@branchkit/core/schema-diff";
import type { DifferingRow } from "@branchkit/core/table-rows";

import type { BranchDiff } from "./diff";
import { wrap } from "./init-view";
import { cut, padEnd, type Paint, painter, table, takeStart, textWidth } from "./text-width";
import { plural, shorten } from "./tree";

export const STYLE = { added: "green", changed: "yellow", removed: "red" } as const;
/** "Only in base": deleted in the branch and added to the base since look the same. */
export const WORD: Record<SchemaChange, string> = { added: "new", changed: "changed", removed: "only in base" };
const KINDS = ["added", "changed", "removed"] as const;

const count = (rows: number): string => rows.toLocaleString("en-US");
const widest = (texts: string[]): number => texts.reduce((width, text) => Math.max(width, textWidth(text)), 0);

const CONTROL: Record<string, string> = { "\n": String.raw`\n`, "\r": String.raw`\r`, "\t": String.raw`\t` };

/** Text from a database on one line: a value, a name or a default must not move the cursor or colour the terminal. */
export const escaped = (text: string): string =>
  text.replaceAll(/\p{Cc}/gu, (char) => CONTROL[char] ?? `\\x${char.codePointAt(0)?.toString(16).padStart(2, "0")}`);

/** `value` as a shell takes it. */
export function quoted(value: string): string {
  if (/^[\w.:@%+=/-]+$/.test(value)) {
    return value;
  }
  // bash and zsh read what `escaped` writes only in $'…'.
  return /\p{Cc}/u.test(value)
    ? `$'${escaped(value.replaceAll(/[\\']/g, String.raw`\$&`))}'`
    : `'${value.replaceAll("'", String.raw`'\''`)}'`;
}

/** How far a comparison is, e.g. `table 12 of 64: orders`; empty while it lists the tables, and for the one table it was asked for. */
export const comparedSoFar = ({ table: name, tablesDone, tablesTotal }: DataDiffProgress): string =>
  name === undefined || tablesTotal === 1 ? "" : `table ${tablesDone + 1} of ${tablesTotal}: ${escaped(name)}`;

/** `diff` for a table, or a row by its key; `option` goes first, as nothing after a `--` is one. */
export function diffCommand(names: string[], option?: "--json"): string {
  const options = [...(option ? [option] : []), ...(names.some((name) => name.startsWith("-")) ? ["--"] : [])];
  return ["branchkit diff", ...options, ...names.map(quoted)].join(" ");
}

/** A table as it is shown: with its schema when that is not `public`. */
export const tableName = (ref: DataDiffTableRef): string => escaped(dataDiffTableName(ref));

/** Lines below their titles. An item is one table, column or row, and takes more than one line when its text is long. */
export interface Block {
  items: string[][];
  titles: string;
}

/** `rows` in columns under `titles`; an item each. */
export function columnsBlock(titles: string[], rows: string[][], paint: Paint): Block {
  const [head, ...lines] = table([titles.map((title) => paint("dim", title)), ...rows]).split("\n");
  return { items: lines.map((line) => [`  ${line}`]), titles: `  ${head}` };
}

export const flat = ({ items, titles }: Block): string[] => [titles, ...items.flat()];

// ---------------------------------------------------------------------------
// Which tables differ
// ---------------------------------------------------------------------------

/** A table that differs, in its columns, its rows or both. */
export interface TableItem {
  data?: TableDataDiff;
  name: string;
  ref: DataDiffTableRef;
  schema?: TableSchemaDiff;
}

export function tableItems({ data, schema }: Pick<BranchDiff, "data" | "schema">): TableItem[] {
  const items = new Map<string, TableItem>();
  for (const entry of schema.tables) {
    items.set(tableKey(entry.ref), { name: tableName(entry.ref), ref: entry.ref, schema: entry });
  }
  for (const entry of data.tables) {
    const key = tableKey(entry.ref);
    items.set(key, { ...items.get(key), data: entry, name: tableName(entry.ref), ref: entry.ref });
  }
  return [...items.values()].sort((a, b) => a.name.localeCompare(b.name));
}

/** How many rows of each kind; null when that is not known. */
function rowCounts({ counts, rowCount: { base }, status }: TableDataDiff): TableRowCounts | null {
  // Core counts neither: all rows of a table only the base has are the base's alone, and an identical one has none to show.
  return status === "dropped" || status === "identical"
    ? { added: 0, changed: 0, removed: status === "dropped" ? (base ?? 0) : 0 }
    : counts;
}

function columnsCell(schema: TableSchemaDiff | undefined, paint: Paint): string {
  if (schema === undefined) {
    return paint("dim", "same");
  }
  if (schema.change !== "changed") {
    return paint(STYLE[schema.change], schema.change === "added" ? "new table" : WORD.removed);
  }
  const kinds = new Set(schema.columns.map((column) => column.change));
  if (kinds.size > 0) {
    const [change] = kinds.size === 1 ? kinds : ["changed" as const];
    return paint(STYLE[change], `${count(schema.columns.length)} ${WORD[change]}`);
  }
  const constraints = constraintPairs(schema).length;
  const indexes = indexPairs(schema).length;
  return paint(
    "yellow",
    [...(constraints > 0 ? [plural(constraints, "constraint")] : []), ...(indexes > 0 ? [plural(indexes, "index", "indexes")] : [])].join(
      ", "
    )
  );
}

function rowsCell(data: TableDataDiff | undefined, paint: Paint): string {
  if (data === undefined) {
    return paint("dim", "same");
  }
  const counts = rowCounts(data);
  if (counts === null) {
    const { base, worktree } = data.rowCount;
    return paint("yellow", base === worktree ? `some of ${count(base ?? 0)}` : `${count(worktree ?? 0)} instead of ${count(base ?? 0)}`);
  }
  const parts = KINDS.filter((kind) => counts[kind] > 0).map((kind) => paint(STYLE[kind], `${count(counts[kind])} ${WORD[kind]}`));
  return parts.join(paint("dim", " · ")) || paint("dim", data.status === "new" || data.status === "dropped" ? "none" : "same");
}

/** The tables that differ, a line each. A long name gives way to the counts beside it. */
export function tablesBlock(items: TableItem[], color: boolean, columns: number): Block {
  const paint = painter(color);
  const titles = ["TABLE", "COLUMNS", "ROWS"];
  const cells = items.map((item) => [columnsCell(item.schema, paint), rowsCell(item.data, paint)]);
  const beside = [0, 1].reduce((width, index) => width + 2 + widest([titles[index + 1], ...cells.map((row) => row[index])]), 2);
  const rows = items.map((item, index) => [cut(item.name, Math.max(12, columns - beside)), ...cells[index]]);
  return columnsBlock(titles, rows, paint);
}

/** The migrations and enum values that differ: they belong to no table. */
export function otherLines({ migrations, schema }: Pick<BranchDiff, "migrations" | "schema">, color: boolean): string[] {
  const paint = painter(color);
  const line = (label: string, text: string, change: SchemaChange, verb = "is"): string =>
    `  ${paint("dim", padEnd(label, 9))}  ${escaped(text)} ${verb} ${paint(STYLE[change], WORD[change])}`;
  const values = (name: string, of: string[], change: SchemaChange): string[] =>
    of.length === 0 ? [] : [line("Enum", `${name}: ${of.join(", ")}`, change, of.length === 1 ? "is" : "are")];
  return [
    ...(migrations?.onlyInBranch ?? []).map((name) => line("Migration", name, "added")),
    ...(migrations?.onlyInBase ?? []).map((name) => line("Migration", name, "removed")),
    ...schema.enums.flatMap((entry) => {
      const name = dataDiffTableName({ schema: entry.schema, table: entry.name });
      return entry.change === "changed"
        ? [...values(name, entry.valuesOnlyInBranch, "added"), ...values(name, entry.valuesOnlyInBase, "removed")]
        : [line("Enum", name, entry.change)];
    }),
  ];
}

/** Which tables differ. */
export function overviewLines(diff: BranchDiff, color: boolean, columns = Number.POSITIVE_INFINITY): string[] {
  const items = tableItems(diff);
  const others = otherLines(diff, color);
  return [
    `${painter(color)("bold", escaped(diff.branch ?? diff.name))} compared with base`,
    ...(items.length > 0 ? ["", ...flat(tablesBlock(items, color, columns))] : []),
    ...(others.length > 0 ? ["", ...others] : []),
    ...(items.length + others.length === 0 ? ["", "  No differences."] : []),
  ];
}

/** What a promote loses, in one line. */
export function lostDataLine({ data }: BranchDiff, color: boolean): string {
  const { text, tone } = dataDiffSummaryLine(data);
  return tone === "red" ? painter(color)("red", escaped(text)) : escaped(text);
}

// ---------------------------------------------------------------------------
// Base and branch side by side
// ---------------------------------------------------------------------------

/** Something as each side has it: null for a side without it. */
interface Pair {
  base: string | null;
  branch: string | null;
  name: string;
}

type Side = "base" | "branch";
const SIDES: Record<Side, { style: "green" | "red"; title: string }> = {
  base: { style: "red", title: "BASE" },
  branch: { style: "green", title: "THIS BRANCH" },
};

/** The lines a value takes at most. */
const MAX_LINES = 5;

/** What ends a word, so that one that differs is marked whole: `49.00`, a date and a url are one word each. */
const WORD_END = /[\s,;"'(){}[\]<>]/;

/** Where `text` differs from `other`: from the first to the last word that does. */
function differing(text: string, other: string): [from: number, end: number] {
  const shorter = Math.min(text.length, other.length);
  const isWord = (char: string | undefined): boolean => char !== undefined && !WORD_END.test(char);
  let from = 0;
  while (from < shorter && text[from] === other[from]) {
    from += 1;
  }
  let same = 0;
  while (same < shorter - from && text[text.length - 1 - same] === other[other.length - 1 - same]) {
    same += 1;
  }
  if (isWord(text[from]) || isWord(other[from])) {
    while (isWord(text[from - 1])) {
      from -= 1;
    }
  }
  if (isWord(text[text.length - same - 1]) || isWord(other[other.length - same - 1])) {
    while (same > 0 && isWord(text[text.length - same])) {
      same -= 1;
    }
  }
  return [from, text.length - same];
}

/** `text` in lines of at most `width` columns, broken after a space or a comma where there is one. */
function broken(text: string, width: number): string[] {
  const lines: string[] = [];
  let rest = text;
  while (textWidth(rest) > width) {
    // At least one character, also when it is wider than the line.
    const fits = takeStart(rest, width) || [...rest][0];
    const line = rest[fits.length] === " " ? `${fits} ` : (/^.*[ ,]/.exec(fits)?.[0] ?? fits);
    lines.push(line);
    rest = rest.slice(line.length);
  }
  return [...lines, rest];
}

/** `index`, or the one before it when that would split a character in two. */
const between = (text: string, index: number): number => (/[\uDC00-\uDFFF]/.test(text[index] ?? "") ? index - 1 : index);

/** One side's text in a column of `width`: what differs from the other side in `style`. Of a long one only that, and `lead` characters before it. */
function cell(
  text: string,
  other: string | null,
  { lead, paint, style, width }: { lead: number; paint: Paint; style: "green" | "red"; width: number }
): { isCut: boolean; lines: string[] } {
  const [from, end] = other === null ? [0, text.length] : differing(text, other);
  const room = width * (MAX_LINES - 1);
  const isLong = text.length > room;
  const start = isLong ? between(text, Math.max(0, from - lead)) : 0;
  const stop = isLong ? between(text, start + room) : text.length;
  const before = start > 0 ? `…${text.slice(start, from).replace(/^\S*\s/, "")}` : text.slice(0, from);
  const after = stop < text.length ? `${text.slice(end, stop).replace(/\s\S*$/, "")}…` : text.slice(end);
  const marked = [before, text.slice(from, Math.min(end, stop)), after].map(escaped);
  const first = marked[0].length;
  const last = first + marked[1].length;
  let at = 0;
  const lines = broken(marked.join(""), width).map((line) => {
    const [a, b] = [first - at, last - at].map((edge) => Math.max(0, Math.min(line.length, edge)));
    at += line.length;
    return `${line.slice(0, a)}${paint(style, line.slice(a, b))}${line.slice(b)}`.trimEnd();
  });
  const isTall = lines.length > MAX_LINES;
  return { isCut: isTall || start > 0 || stop < text.length, lines: isTall ? [...lines.slice(0, MAX_LINES - 1), "…"] : lines };
}

/** Each pair below the titles of `sides`, in at most `columns`. */
function pairsBlock(pairs: Pair[], sides: Side[], color: boolean, columns: number): Block & { isCut: boolean } {
  const paint = painter(color);
  const names = pairs.map((pair) => escaped(pair.name));
  const nameWidth = Math.max("COLUMN".length, Math.min(widest(names), Math.floor(columns * 0.35)));
  const room = Math.max(20, columns - 4 - nameWidth - 2 * (sides.length - 1));
  // Measured only as far as it matters: a value can be megabytes.
  const needed = (side: Side): number =>
    Math.max(SIDES[side].title.length, widest(pairs.map((pair) => escaped((pair[side] ?? "–").slice(0, room)))));
  // Base takes what it needs: up to half, or more when the branch leaves it.
  const base = Math.min(needed("base"), Math.max(Math.floor(room / 2), room - needed("branch")));
  const widths = sides.length === 1 ? [room] : [base, room - base];
  // The same on both sides, so that they read alike.
  const lead = Math.min(...widths);
  let isCut = false;
  const items = pairs.map((pair, index) => {
    const cells = sides.map((side, position) => {
      const text = pair[side];
      if (text === null) {
        return [paint("dim", "–")];
      }
      const drawn = cell(text, pair[side === "base" ? "branch" : "base"], {
        lead,
        paint,
        style: SIDES[side].style,
        width: widths[position],
      });
      isCut ||= drawn.isCut;
      return drawn.lines;
    });
    return Array.from({ length: Math.max(...cells.map((lines) => lines.length)) }, (_, line) => {
      const name = line === 0 ? shorten(names[index], nameWidth) : "";
      return `  ${[padEnd(name, nameWidth), ...cells.map((lines, position) => padEnd(lines[line] ?? "", widths[position]))].join("  ")}`.trimEnd();
    });
  });
  const titles = ["COLUMN", ...sides.map((side) => SIDES[side].title)].map((title, index) =>
    padEnd(paint("dim", title), index === 0 ? nameWidth : widths[index - 1])
  );
  return { isCut, items, titles: `  ${titles.join("  ")}`.trimEnd() };
}

// ---------------------------------------------------------------------------
// What differs in one table
// ---------------------------------------------------------------------------

/** A type as people write it: `timestamptz(3)`, not `timestamp(3) with time zone`. */
const typeText = (type: string): string =>
  type
    .replace(/^character varying/, "varchar")
    .replace(/^timestamp(\(\d\))? with time zone/, "timestamptz$1")
    .replace(/^timestamp(\(\d\))? without time zone/, "timestamp$1");

const SERIAL: Record<string, string> = { bigint: "bigserial", integer: "serial", smallint: "smallserial" };

/** A column's type and what holds for it, e.g. `text, not null, unique`; `exact`: as Postgres has it. */
function columnText({ default: value, notNull, type }: ColumnShape, constraints: string[], exact: boolean): string {
  const serial = value?.startsWith("nextval(") && !exact ? SERIAL[type] : undefined;
  const implied = serial !== undefined || (constraints.includes("primary key") && !exact);
  // The cast Postgres adds to a text default says nothing the type does not.
  const text = exact ? value : value?.replace(/^('(?:[^']|'')*')::[\w ."()]+(\[\])*$/, "$1");
  return [
    serial ?? typeText(type),
    ...(notNull && !implied ? ["not null"] : []),
    ...(!text || serial !== undefined ? [] : [text.startsWith("generated ") ? text : `default ${text}`]),
    ...constraints,
  ].join(", ");
}

/** An expression as it was most likely written: Postgres casts every text in it, and turns `in ('a', 'b')` into an array. */
const expressionText = (sql: string): string =>
  sql
    .replaceAll(/\((\w+)\)::text\b/g, "$1")
    .replaceAll(/('(?:[^']|'')*')::(?:text|character varying|bpchar)\b/g, "$1")
    .replaceAll(
      / = ANY \((?:ARRAY\[([^\]]*)\]|\(ARRAY\[([^\]]*)\]\)::text\[\])\)/g,
      (_, plain?: string, cast?: string) => ` IN (${plain ?? cast})`
    );

/** A constraint as its kind and the rest, e.g. `check` and `(total > 0)`. */
function constraintText(definition: string): [kind: string, text: string] {
  const [, kind, rest] = /^(PRIMARY KEY|UNIQUE|CHECK|FOREIGN KEY|EXCLUDE) ?(.*)$/s.exec(definition) ?? ["", "constraint", definition];
  const text = rest.replaceAll(/\b(?:REFERENCES|ON (?:UPDATE|DELETE) (?:CASCADE|RESTRICT|SET NULL|SET DEFAULT))\b/g, (keywords) =>
    keywords.toLowerCase()
  );
  // Postgres puts a check in parentheses twice.
  return [kind.toLowerCase(), kind === "FOREIGN KEY" ? text : expressionText(rest).replace(/^\(\((.*)\)\)$/s, "$1")];
}

/** A one-column key or reference as it reads after that column; null for any other constraint. */
function inlineConstraint({ columns, definition }: ConstraintDiff): string | null {
  const [kind, text] = constraintText(definition);
  const inline = /^\((?:"[^"]*"|[^",)]*)\) ?(.*)$/s.exec(text);
  if (columns.length !== 1 || inline === null || !["foreign key", "primary key", "unique"].includes(kind)) {
    return null;
  }
  return kind === "foreign key" ? inline[1] : [kind, inline[1]].filter(Boolean).join(" ");
}

/** The constraint as part of the column that is new or gone with it, as it would be in SQL; else null. */
const ownConstraint = ({ columns }: TableSchemaDiff, constraint: ConstraintDiff): string | null =>
  columns.some(({ change, name }) => name === constraint.columns[0] && change === constraint.change) ? inlineConstraint(constraint) : null;

/** Each side as `text` writes it: in short, or exactly when that leaves out what differs. */
function pairOf<T>(name: string, base: T | null, branch: T | null, text: (side: T, exact: boolean) => string): Pair {
  const write = (exact: boolean): Pair => ({ base: base && text(base, exact), branch: branch && text(branch, exact), name });
  const short = write(false);
  return short.base === short.branch ? write(true) : short;
}

/** The definitions of one kind of thing, the old one beside the new one that replaces it: they have the same `name` and `on`. */
function definitionPairs(
  definitions: Array<{ change: "added" | "removed"; name: string; on: string; sql: string }>,
  text: (sql: string) => string
): Pair[] {
  const pairs: Array<Pair & { on: string }> = [];
  for (const { change, name, on, sql } of definitions) {
    const side: Side = change === "added" ? "branch" : "base";
    const other = pairs.find((pair) => pair.name === name && pair.on === on && pair[side] === null);
    if (other === undefined) {
      pairs.push({ base: null, branch: null, name, on, [side]: sql });
    } else {
      other[side] = sql;
    }
  }
  return pairs.map(({ base, branch, name }) => pairOf(name, base, branch, (sql, exact) => (exact ? sql : text(sql))));
}

/** The constraints that are no part of a column. */
const constraintPairs = (schema: TableSchemaDiff): Pair[] =>
  definitionPairs(
    schema.constraints
      .filter((constraint) => ownConstraint(schema, constraint) === null)
      .map(({ change, columns, definition }) => ({
        change,
        name: constraintText(definition)[0],
        on: JSON.stringify(columns),
        sql: definition,
      })),
    (sql) => constraintText(sql)[1]
  );

const indexText = (sql: string): string => expressionText(sql.replace(/^btree /, ""));

const indexPairs = ({ indexes }: TableSchemaDiff): Pair[] =>
  definitionPairs(
    indexes.map(({ change, definition, unique }) => ({
      change,
      name: unique ? "unique index" : "index",
      on: indexText(definition),
      sql: definition,
    })),
    indexText
  );

/** What differs in a table's columns, constraints and indexes. */
function schemaPairs(schema: TableSchemaDiff): Pair[] {
  const columns = schema.columns.map(({ base, branch, name }) => {
    const constraints = schema.constraints
      .filter((constraint) => constraint.columns[0] === name)
      .flatMap((constraint) => ownConstraint(schema, constraint) ?? []);
    return pairOf(name, base, branch, (shape, exact) => columnText(shape, constraints, exact));
  });
  return [...columns, ...constraintPairs(schema), ...indexPairs(schema)];
}

/** The one side of a table or a row that the other has not; both when both have it. */
const sidesOf = (change: SchemaChange): Side[] => (change === "added" ? ["branch"] : change === "removed" ? ["base"] : ["base", "branch"]);

/** What differs in the columns of a table; null when they are the same. */
export const schemaBlock = ({ schema }: TableItem, color: boolean, columns: number): Block | null =>
  schema === undefined ? null : pairsBlock(schemaPairs(schema), sidesOf(schema.change), color, columns);

/** A primary key as it is shown, and as `diff <table>` takes it. */
export const keyText = (pk: Record<string, string>): string => Object.values(pk).map(escaped).join(" ");

/** As many of `names` as fit in `width`, at least one, and how many more there are. */
function namesIn(names: string[], width: number): string {
  const all = names.join(", ");
  if (names.length < 2 || textWidth(all) <= width) {
    return all;
  }
  let shown = names[0];
  let text = `${shown} and ${names.length - 1} more`;
  for (const [index, name] of names.slice(1, -1).entries()) {
    shown += `, ${name}`;
    const longer = `${shown} and ${names.length - index - 2} more`;
    if (textWidth(longer) > width) {
      break;
    }
    text = longer;
  }
  return text;
}

/** The rows that differ, a line each. A key takes at most `keyWidth`: by default all it needs, to copy it from. */
export function rowsBlock(rows: DifferingRow[], color: boolean, columns: number, keyWidth = Number.POSITIVE_INFINITY): Block {
  const paint = painter(color);
  const keys = rows.map((row) => shorten(keyText(row.pk), keyWidth));
  const words = rows.map((row) => WORD[row.change]);
  const room = Math.max(16, columns - widest(keys) - widest(words) - 6);
  const titles = ["ROW", "", rows.some((row) => row.columns.length > 0) ? "COLUMNS THAT DIFFER" : ""];
  return columnsBlock(
    titles,
    rows.map((row, index) => [keys[index], paint(STYLE[row.change], words[index]), namesIn(row.columns.map(escaped), room)]),
    paint
  );
}

/** How many rows differ that are not among `rows`. */
export const unlisted = ({ data }: TableItem, rows: DifferingRow[]): number => {
  const counts = data && rowCounts(data);
  return counts ? KINDS.reduce((sum, kind) => sum + counts[kind], 0) - rows.length : 0;
};

/** Why no rows are listed. `branchArg`: the branch that `diff` has to be given before the table, if any. */
export function noRowsNote({ data, name, schema }: TableItem, branchArg: string[] = []): string {
  const total = rowsCell(data, painter(false));
  if (data?.mode === "too-large") {
    return `Rows: ${total}. Over ${count(ROW_DIFF_CAP)} are too many to compare one by one. For one of them: ${diffCommand([...branchArg, name])} <id>`;
  }
  if (total === "same") {
    return schema === undefined ? "The same in both." : "The rows are the same.";
  }
  return total === "none"
    ? "It has no rows."
    : `Rows: ${total}. They can't be listed without a primary key${data?.status === "differs" ? " that both have" : ""}.`;
}

const title = (name: string, change: SchemaChange | undefined, paint: Paint): string =>
  `${paint("bold", name)} ${change === "added" || change === "removed" ? `is ${paint(STYLE[change], WORD[change])}` : "compared with base"}`;

/** What differs in one table: its columns, then which rows. `branchArg`: as in {@link noRowsNote}. */
export function tableLines(item: TableItem, rows: DifferingRow[], color: boolean, columns: number, branchArg: string[] = []): string[] {
  const paint = painter(color);
  const schema = schemaBlock(item, color, columns);
  const more = unlisted(item, rows);
  const below =
    rows.length === 0
      ? wrap(noRowsNote(item, branchArg), columns - 2).map((line) => `  ${line}`)
      : [
          ...flat(rowsBlock(rows, color, columns)),
          ...(more > 0 ? [`  ${paint("dim", `… ${count(more)} more. To list them, run branchkit and press enter on this branch.`)}`] : []),
          "",
          paint("dim", `One row: ${diffCommand([...branchArg, item.name, ...Object.values(rows[0].pk)])}`),
        ];
  return [title(item.name, item.schema?.change, paint), ...(schema === null ? [] : ["", ...flat(schema)]), "", ...below];
}

// ---------------------------------------------------------------------------
// One row
// ---------------------------------------------------------------------------

/** A value as text: null for a column its side has not. */
const valueText = (value: string | null | undefined): string | null =>
  value === undefined ? null : value === null ? "null" : value === "" ? "''" : value;

/** What `of` has under `key` itself: a column can be called `constructor`, which every object answers to. */
const valueIn = <T>(of: Record<string, T>, key: string): T | undefined => (Object.hasOwn(of, key) ? of[key] : undefined);

const isTree = (value: unknown): value is Record<string, unknown> | unknown[] => typeof value === "object" && value !== null;

/** What differs between two JSON values, a pair per path. A list that got longer or shorter is one value: its positions say nothing. */
function jsonPairs(name: string, base: unknown, branch: unknown): Pair[] {
  if (JSON.stringify(base) === JSON.stringify(branch)) {
    return [];
  }
  if (isTree(base) && isTree(branch) && Array.isArray(base) === Array.isArray(branch)) {
    const [before, after] = [base, branch] as Array<Record<string, unknown>>;
    if (!Array.isArray(base) || base.length === (branch as unknown[]).length) {
      return [...new Set([...Object.keys(before), ...Object.keys(after)])].flatMap((key) =>
        jsonPairs(Array.isArray(base) ? `${name}[${key}]` : `${name}.${key}`, valueIn(before, key), valueIn(after, key))
      );
    }
  }
  const text = (value: unknown): string | null => (typeof value === "string" ? valueText(value) : (JSON.stringify(value) ?? null));
  return [{ base: text(base), branch: text(branch), name }];
}

/** A value that differs: per path when both are JSON objects or lists. */
function valuePairs(name: string, base: string | null | undefined, branch: string | null | undefined): Pair[] {
  // JSON.parse rounds a number of more than 15 digits: then a difference could go unseen.
  const isJson = [base, branch].every((value) => typeof value === "string" && /^\s*[[{]/.test(value) && !/\d(?:\.?\d){15}/.test(value));
  if (isJson) {
    try {
      const pairs = jsonPairs(name, JSON.parse(String(base)), JSON.parse(String(branch)));
      // None: only the order of the keys or the spaces differ.
      if (pairs.length > 0) {
        return pairs;
      }
    } catch {
      // A Postgres array, or text that only starts like JSON.
    }
  }
  return [{ base: valueText(base), branch: valueText(branch), name }];
}

/** Which side a row is only on; "changed" for one that both have. */
const rowChange = ({ base, worktree }: RowDiff): RowDiffBucket => (base === null ? "added" : worktree === null ? "removed" : "changed");

/**
 * A row as each side has it: the values that differ, or all there are of a row only one side has. And what that leaves out.
 * `names`: what `diff` is given before the row's key.
 */
export function rowBlock(names: string[], row: RowDiff, color: boolean, columns: number): { block: Block | null; notes: string[] } {
  const change = rowChange(row);
  const [base, branch] = [row.base ?? {}, row.worktree ?? {}];
  const all = [...new Set([...Object.keys(branch), ...Object.keys(base)])];
  const shown = all.filter((column) => (valueIn(base, column) ?? null) !== (valueIn(branch, column) ?? null));
  const pairs = shown.flatMap((column) => valuePairs(column, valueIn(base, column), valueIn(branch, column)));
  const drawn = pairs.length === 0 ? null : pairsBlock(pairs, sidesOf(change), color, columns);
  const left = all.length - shown.length;
  const others = left === 1 ? "The other column is" : `The other ${count(left)} columns are`;
  const notes = [
    ...(change === "changed" && shown.length === 0 ? ["The same in both."] : []),
    ...(change === "changed" && shown.length > 0 && left > 0 ? [`${others} the same.`] : []),
    ...(change !== "changed" && left > 0 ? [`${others} empty.`] : []),
    ...(change !== "changed" && all.length === 0 ? ["It has no other columns."] : []),
    ...(drawn?.isCut ? [`Long values are cut. In full: ${diffCommand([...names, ...Object.values(row.pk)], "--json")}`] : []),
  ];
  return { block: drawn, notes };
}

/** One row in full. `branchArg`: as in {@link noRowsNote}. */
export function rowLines(name: string, row: RowDiff, color: boolean, columns: number, branchArg: string[] = []): string[] {
  const paint = painter(color);
  const { block, notes } = rowBlock([...branchArg, name], row, color, columns);
  return [
    title(`${name} ${keyText(row.pk)}`, rowChange(row), paint),
    ...(block === null ? [] : ["", ...flat(block)]),
    ...(notes.length > 0 ? ["", ...notes.map((note) => `  ${paint("dim", note)}`)] : []),
  ];
}
