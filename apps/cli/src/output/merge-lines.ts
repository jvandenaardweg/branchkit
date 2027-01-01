/** What a merge does, or did, as lines to read. */
import type { Conflict, ConflictKind } from "@branchkit/node/merge/classify";
import type { TablePlan } from "@branchkit/node/merge/plan";
import type { MergeSide } from "@branchkit/node/merge/state";
import { type HeldReference, type StayedRow, TAKEN } from "@branchkit/node/merge/stays";
import type { KeptMerge } from "@branchkit/node/merge/undo";

import type { MergeSettings } from "../settings";
import { columnsBlock, flat, STYLE } from "./diff-lines";
import { escaped, formatAge, plural, quoted } from "./text";
import { cut, type Paint, painter, table } from "./text-width";

export interface MergeConflict {
  /** For a rule that would be broken: the columns it is about, their table, and the name of a CHECK. */
  because?: Conflict["because"];
  /** What can be given with `--take`. */
  choices: MergeSide[];
  key: string[];
  /** Seen from `from`, which is named first: `changed-deleted` was changed there, and deleted in `into`. */
  kind: ConflictKind;
  table: string;
  /** What it is called in `--take`, e.g. `orders:1`. */
  take: string;
  taken: MergeSide | null;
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
  /** What `--plan` takes, for a merge that does only this; null once it is done. */
  plan: string | null;
  /** Rows of `from` that did not come over: new ones, and changed ones whose change stays behind. */
  stayed: StayedRow[];
  tables: TablePlan[];
  warnings: string[];
}

/** What is set for every merge, as it is typed for one. */
export const mergeFlags = ({ skip }: MergeSettings): string[] => skip.map((name) => `--skip ${quoted(name)}`);

/** How many conflicts, and how many rows of anything else, are listed. A program gets them all. */
/** Each verb as it is said of what is done. */
export const DONE = { merge: "merged", sync: "synced" } as const;

const MAX_CONFLICTS = 20;
const MAX_ROWS = 10;
/** The most a value takes, so that three fit next to each other. */
const VALUE_WIDTH = 40;

const count = (rows: number): string => rows.toLocaleString("en-US");
const rowsStay = (rows: number, kind: "changed" | "new"): string => `${count(rows)} ${kind} ${rows === 1 ? "row stays" : "rows stay"}`;
const rowName = ({ key, table: name }: { key: string[]; table: string }): string => escaped(`${name} ${key.join("/")}`);

const more = (left: number): string[] => (left > 0 ? [`  … and ${count(left)} more (--json lists them all)`] : []);

/** `rows` below `title`, with what `said` says of each. */
function listed<T extends { key: string[]; table: string }>(rows: T[], title: string, said: (row: T) => string): string[] {
  if (rows.length === 0) {
    return [];
  }

  const lines = table(rows.slice(0, MAX_ROWS).map((row) => [rowName(row), said(row)])).split("\n");

  return [title, ...lines.map((line) => `  ${line}`), ...more(rows.length - MAX_ROWS)];
}

/** What happened to a row on both sides, or which rule it would break. */
function whatClashes({ because, kind }: MergeConflict, fromBranch: boolean): string {
  const [from, into] = fromBranch ? ["the branch", "the base"] : ["the base", "the branch"];
  // Only the kinds that break a rule of the tables have a `because`, and only a check has a name for it.
  const { rule = "", table: child, ...broken } = because ?? { columns: [], table: "" };
  const columns = escaped(broken.columns.join(", "));

  switch (kind) {
    case "broken-check":
      return `merged with what ${into} has, it breaks the rule ${escaped(rule)}`;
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
    case "replaced-added":
      return "the branch deleted it, and the base was replaced and has it";
    case "replaced-changed":
      return "the base was replaced, and has other values";
    case "replaced-deleted":
      return "the base was replaced, and does not have it";
    default:
      return `${from} deleted it, or changed its key, and ${escaped(child)}.${columns} still points at it in ${into}`;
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

/** `undo --list`: the merges and syncs that can be undone. */
export function keptLines(merges: KeptMerge[], now: number, paint: Paint): string[] {
  const limit = [
    "Only the last merge or sync of a branch can be undone, until a migration changes the tables or its database is gone.",
    "One from before another that can't be undone, can't be either.",
  ];

  if (merges.length === 0) {
    return ["no merge or sync can be undone", "", ...limit];
  }

  const rows = merges.map(({ from, into, mergedAt, tables }) => {
    const total = (kind: "deleted" | "inserted" | "updated"): number => tables.reduce((sum, plan) => sum + plan[kind], 0);
    const all = { deleted: total("deleted"), inserted: total("inserted"), table: "", updated: total("updated") };

    // One that only settled conflicts for the side that had the rows already.
    return [formatAge(mergedAt, now), escaped(from), escaped(into), changesOf(all, paint) || "none"];
  });

  return [
    ...flat(columnsBlock(["WHEN", "FROM", "INTO", "ROWS"], rows, paint)),
    "",
    "To undo one: `branchkit undo <branch>`, also with the name of its database.",
    ...limit,
  ];
}

const newOnes = ({ stayed }: Pick<MergeResult, "stayed">): StayedRow[] => stayed.filter(({ isNew }) => isNew);

/** How many of the new rows come over, for after the title; empty when all of them do. */
export function cameOver({ stayed, tables }: Pick<MergeResult, "stayed" | "tables">): string {
  const left = newOnes({ stayed }).length;
  const came = tables.reduce((sum, { inserted }) => sum + inserted, 0);

  return left === 0 ? "" : `: ${count(came)} of ${count(came + left)} new ${came + left === 1 ? "row" : "rows"} came over`;
}

/** Whether there is nothing to do. Settling a conflict can change no row, and still says what the next merges do. */
export const isNothing = ({ conflicts, tables }: MergeResult): boolean => conflicts.length + tables.length === 0;

/** Whether it lists rows of `from` that did not come over, or a reference to one that kept its old value. */
export const staysBehind = ({ heldBack, stayed }: Pick<MergeResult, "heldBack" | "stayed">): boolean => stayed.length + heldBack.length > 0;

/** The line for that. `isLost`: the base was replaced since the branch was merged into it. */
export function nothingLine(result: MergeResult, { isLost, verb }: { isLost: boolean; verb: "merge" | "sync" }): string {
  const { from, into } = result;

  if (isLost) {
    return `nothing new to ${verb}: ${from} was merged into ${into} before that was replaced`;
  }

  const some = cameOver(result);

  return some === ""
    ? `nothing to ${verb}: ${into} has what changed in ${from}${staysBehind(result) ? ", except for what stays behind" : ""}`
    : `nothing ${DONE[verb]} from ${from} into ${into}${some}`;
}

/**
 * What it means that rows of a branch stayed behind, and what to do; null when none did. `sharesIds`: new branches take their ids
 * from the base already.
 */
export function aboutStayed({ from, into, stayed }: Pick<MergeResult, "from" | "into" | "stayed">, sharesIds: boolean): string | null {
  if (stayed.length === 0) {
    return null;
  }

  const only = `what stays behind is only in ${from}, and goes when that is dropped or reset`;

  const share = sharesIds
    ? ""
    : `. Or have new branches take their ids from ${into}, so that no two rows get the same one (experimental): \`branchkit config set shared-ids on\``;

  return stayed.some(({ reason }) => reason === TAKEN)
    ? `${only}. To have a new row in ${into} too, add it there again: it gets another id. Next time, run \`branchkit sync\` on the branch before adding rows there: they then get ids that ${into} did not give out yet${share}`
    : only;
}

/** `title`, then everything in `result`. `fromBranch`: the changes are the branch's, not the base's. */
export function mergeLines(title: string, result: MergeResult, fromBranch: boolean, color: boolean): string[] {
  const paint = painter(color);
  const { conflicts, from, heldBack, into, plan, stayed, tables, warnings } = result;
  const open = conflicts.filter(({ taken }) => taken === null);
  const settled = conflicts.filter(({ taken }) => taken !== null);
  const [added, changed] = [newOnes(result), stayed.filter(({ isNew }) => !isNew)];

  const parts = [
    changedTables(tables, paint),
    listed(settled, `${plural(settled.length, "conflict")} settled:`, ({ taken }) => `the ${taken as string} wins`),
    open.length === 0
      ? []
      : [
          paint("yellow", `${plural(open.length, "conflict")}. ${fromBranch ? "Merge" : "Sync"} again and say which side wins:`),
          ...open
            .slice(0, MAX_CONFLICTS)
            .flatMap((conflict) => ["", ...conflictLines(conflict, fromBranch, paint).map((line) => `  ${line}`)]),
          "",
          ...more(open.length - MAX_CONFLICTS),
          `  ${paint("dim", `For a whole table: --take ${quoted(`${open[0].table}=base`)}. For everything: --take base, or --take branch`)}`,
        ],
    listed(
      added,
      `${rowsStay(added.length, "new")} in ${from}${added.some(({ reason }) => reason === TAKEN) ? `: an id never changes, and ${into} gave out the number already` : ""}`,
      ({ reason }) => escaped(reason)
    ),
    listed(changed, `${rowsStay(changed.length, "changed")} in ${from} only`, ({ reason }) => escaped(reason)),
    listed(
      heldBack,
      `${plural(heldBack.length, "row")} in ${into} still ${heldBack.length === 1 ? "points where it" : "point where they"} did: the new row stays behind`,
      ({ columns }) => escaped(columns.join(", "))
    ),
    warnings.map((warning) => paint("yellow", `warning: ${escaped(warning)}`)),
    plan === null || conflicts.length + tables.length === 0
      ? []
      : [
          paint(
            "dim",
            `With --plan ${plan}, a ${fromBranch ? "merge" : "sync"} does only this: it stops when something in it changed since`
          ),
        ],
  ];

  return [title, ...parts.flatMap((lines) => (lines.length > 0 ? ["", ...lines] : []))];
}
