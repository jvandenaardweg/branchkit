/** What a merge does, or did, as lines to read. */
import type { Conflict, ConflictKind } from "@branchkit/node/merge/classify";
import type { TablePlan } from "@branchkit/node/merge/plan";
import { type HeldReference, type StayedRow, TAKEN } from "@branchkit/node/merge/stays";

import { columnsBlock, escaped, flat, quoted, STYLE } from "./diff-lines";
import { cut, type Paint, painter, table } from "./text-width";
import { plural } from "./tree";

/** The two databases of a merge, as `--take` calls them. */
export type TakeSide = "base" | "branch";

export interface MergeConflict {
  /** For a rule that would be broken: the columns it is about, their table, and the name of a CHECK. */
  because?: Conflict["because"];
  /** What can be given with `--take`. */
  choices: TakeSide[];
  key: string[];
  /** Seen from `from`, which is named first: `changed-deleted` was changed there, and deleted in `into`. */
  kind: ConflictKind;
  table: string;
  /** What it is called in `--take`, e.g. `orders:1`. */
  take: string;
  taken: TakeSide | null;
  values: Array<{ base: string | null; branch: string | null; column: string; start: string | null }>;
}

/** What `merge --json` prints. */
export interface MergeResult {
  conflicts: MergeConflict[];
  from: string;
  /** References that keep their old value: the row they should point at stays behind. */
  heldBack: HeldReference[];
  into: string;
  merged: boolean;
  /** New rows of `from` that did not come over. */
  stayed: StayedRow[];
  tables: TablePlan[];
  warnings: string[];
}

/** How many conflicts, and how many rows of anything else, are listed. A program gets them all. */
const MAX_CONFLICTS = 20;
const MAX_ROWS = 10;
/** The most a value takes, so that three fit next to each other. */
const VALUE_WIDTH = 40;

const count = (rows: number): string => rows.toLocaleString("en-US");
const newRows = (rows: number): string => `${count(rows)} new ${rows === 1 ? "row stays" : "rows stay"}`;
const rowName = ({ key, table: name }: { key: string[]; table: string }): string => escaped(`${name} ${key.join("/")}`);

/** `lines` below `title`, and how many are left out. */
function listed(title: string, lines: string[], total: number): string[] {
  const left = total - lines.length;
  return [title, ...lines.map((line) => `  ${line}`), ...(left > 0 ? [`  … and ${count(left)} more (--json lists them all)`] : [])];
}

const alignedRows = (rows: string[][]): string[] => (rows.length === 0 ? [] : table(rows).split("\n"));

/** What happened to a row on both sides, or which rule it would break. */
function whatClashes({ because, kind }: MergeConflict, fromBranch: boolean): string {
  const [from, into] = fromBranch ? ["the branch", "the base"] : ["the base", "the branch"];
  const columns = escaped(because?.columns.join(", ") ?? "");
  switch (kind) {
    case "broken-check":
      return `merged with what ${into} has, it breaks the rule ${escaped(because?.rule ?? "")}`;
    case "both-added":
      return "both added it, with different values";
    case "both-changed":
      return "both changed it";
    case "changed-deleted":
      return `${from} changed it, ${into} deleted it`;
    case "deleted-changed":
      return `${from} deleted it, ${into} changed it`;
    case "duplicate":
      return `${into} has another row with the same ${columns}`;
    case "missing-parent":
      return `${into} does not have the row that its ${columns} points at`;
    case "replaced-changed":
      return "the base was replaced, and has other values";
    case "replaced-deleted":
      return "the base was replaced, and does not have it";
    default:
      return `${from} deleted it, or changed its key, and ${escaped(because?.table ?? "")}.${columns} still points at it in ${into}`;
  }
}

function conflictLines(conflict: MergeConflict, fromBranch: boolean, paint: Paint): string[] {
  const text = (value: string | null): string => (value === null ? paint("dim", "–") : cut(escaped(value.slice(0, 200)), VALUE_WIDTH));
  const titles = ["COLUMN", "BEFORE", "BASE", "BRANCH"];
  const values = conflict.values.map(({ base, branch, column, start }) => [
    cut(escaped(column), VALUE_WIDTH),
    ...[start, base, branch].map(text),
  ]);
  const takes = conflict.choices.map((side) => `--take ${quoted(`${conflict.take}=${side}`)}`);
  return [
    `${paint("bold", cut(rowName(conflict), 80))}: ${whatClashes(conflict, fromBranch)}`,
    ...(values.length > 0 ? flat(columnsBlock(titles, values, paint)) : []),
    `  ${takes.join("  or  ")}${takes.length === 1 ? "  leaves it as it is there" : ""}`,
  ];
}

function changesOf({ deleted, inserted, updated }: TablePlan, paint: Paint): string {
  const parts = [
    [inserted, "new", STYLE.added],
    [updated, "changed", STYLE.changed],
    [deleted, "deleted", STYLE.removed],
  ] as const;
  return parts.flatMap(([rows, word, style]) => (rows > 0 ? [paint(style, `${count(rows)} ${word}`)] : [])).join(paint("dim", " · "));
}

/** The tables that change, and how. */
export const changedTables = (tables: TablePlan[], paint: Paint): string[] =>
  tables.length === 0
    ? []
    : flat(
        columnsBlock(
          ["TABLE", "ROWS"],
          tables.map((plan) => [escaped(plan.table), changesOf(plan, paint)]),
          paint
        )
      );

/** `title`, then everything in `result`. `fromBranch`: the changes are the branch's, not the base's. */
export function mergeLines(title: string, result: MergeResult, fromBranch: boolean, color: boolean): string[] {
  const paint = painter(color);
  const { conflicts, from, heldBack, into, stayed, tables, warnings } = result;
  const open = conflicts.filter(({ taken }) => taken === null);
  const settled = conflicts.filter(({ taken }) => taken !== null);
  const parts = [
    changedTables(tables, paint),
    settled.length === 0
      ? []
      : listed(
          `${plural(settled.length, "conflict")} settled:`,
          alignedRows(settled.slice(0, MAX_ROWS).map((conflict) => [rowName(conflict), `the ${conflict.taken as string} wins`])),
          settled.length
        ),
    open.length === 0
      ? []
      : [
          paint("yellow", `${plural(open.length, "conflict")}. Merge again and say which side wins:`),
          ...open
            .slice(0, MAX_CONFLICTS)
            .flatMap((conflict) => ["", ...conflictLines(conflict, fromBranch, paint).map((line) => `  ${line}`)]),
          "",
          ...(open.length > MAX_CONFLICTS ? [`  … and ${count(open.length - MAX_CONFLICTS)} more (--json lists them all)`] : []),
          `  ${paint("dim", `For a whole table: --take ${quoted(`${open[0].table}=base`)}. For everything: --take base, or --take branch`)}`,
        ],
    stayed.length === 0
      ? []
      : listed(
          `${newRows(stayed.length)} in ${from}${stayed.some(({ reason }) => reason === TAKEN) ? `: an id never changes, and ${into} gave the number to another row` : ""}`,
          alignedRows(stayed.slice(0, MAX_ROWS).map((row) => [rowName(row), escaped(row.reason)])),
          stayed.length
        ),
    heldBack.length === 0
      ? []
      : listed(
          `${plural(heldBack.length, "row")} in ${into} still ${heldBack.length === 1 ? "points" : "point"} where it did: the new row stays behind`,
          alignedRows(heldBack.slice(0, MAX_ROWS).map((row) => [rowName(row), escaped(row.columns.join(", "))])),
          heldBack.length
        ),
    warnings.map((warning) => paint("yellow", `warning: ${escaped(warning)}`)),
  ];
  return [title, ...parts.flatMap((lines) => (lines.length > 0 ? ["", ...lines] : []))];
}
