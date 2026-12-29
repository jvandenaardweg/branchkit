/**
 * How a frame of the interactive view is laid out: the table, the panel below it, the keys, a question, the help.
 * No I/O: the terminal loop is in ./view.
 */
import type { VersionChanges } from "../changelog";
import { fieldText } from "../field";
import { changeLayout } from "../output/changelog-lines";
import { clip, keyLine, shorten, wrap } from "../output/text";
import { cut, type Paint, painter, textWidth } from "../output/text-width";
import { headerLine } from "../output/tree-lines";
import type { ToolsIssue } from "../pg-tools";
import { baseOf, type TreeDb } from "../project-tree";
import type { Key } from "../terminal";
import type { Action, Scope } from "./actions";
import { DETAIL_HEIGHT, NO_VALUE } from "./details";

/** The status line for installed pg tools that can't serve the server, with the install key when there is a fix. */
export function toolsIssueText(issue: ToolsIssue): string {
  const fix = issue.install ? `press i to install them with Homebrew` : "install them, or set BRANCHKIT_PG_DIR";

  return `Postgres ${issue.serverMajor} client tools missing (${issue.found}) — backup and promote can't run. ${fix[0].toUpperCase()}${fix.slice(1)}.`;
}

/** What the footer shows under the tree. */
export type Prompt =
  | { kind: "confirm"; question: string }
  | { cursor?: number; help?: string; kind: "input"; label: string; value: string }
  | { kind: "status"; text: string; tone: "error" | "info" | "loading" | "ok" };

/** What the view says where the branch databases will be, while there are none; empty once there is one. */
export function emptyHint(dbs: TreeDb[], { branchWithoutDb }: Pick<Scope, "branchWithoutDb">): string[] {
  if (dbs.some((db) => db.role === "branch")) {
    return [];
  }

  if (branchWithoutDb !== null) {
    return ["No branch databases yet.", `Press enter to give ${branchWithoutDb} its own, or run \`branchkit new\`.`];
  }

  return dbs.some((db) => db.role === "worktree")
    ? ["No branch databases yet.", "Select a worktree and press enter, or run `branchkit new` in it."]
    : [
        "No branch databases yet.",
        "Any branch but the main one can have its own: run `branchkit new` on it.",
        `This checkout keeps using ${baseOf(dbs).name}.`,
      ];
}

/** `lines`, with an ellipsis for what `room` has no lines for. */
const cutTo = (lines: string[], room: number): string[] => (lines.length > room ? [...lines.slice(0, room - 1), "…"] : lines);

/** A page in place of the tree: `body`, cut to the height, over a `footer` that always stays in view. */
function pageLines(body: string[], footer: string[], width: number, height: number): string[] {
  const lines = [...cutTo(body, Math.max(1, height - footer.length - 1)), "", ...footer];

  return lines.slice(-height).map((line) => clip(` ${line}`, lineWidth(width)));
}

/** Under a page that has nothing to ask. */
export const ANY_KEY: Prompt = { kind: "status", text: "Press any key to go back.", tone: "info" };

/** What a page shows that first says what an action would do, or why it can't be done. */
export interface PlanView {
  body: string[];
  /** Above the prompt: what is lost, the warnings, or why it is refused. */
  notes: string[];
  /** The question, or a hint while that is looked up and when there is nothing to ask. */
  prompt: Prompt;
}

/** That page: what an action changes and loses, and whether to do it. */
export function planLines(view: PlanView, color: boolean, width: number, height: number): string[] {
  const paint = painter(color);
  const room = Math.max(20, lineWidth(width) - 2);
  const prompt = promptLines(view.prompt, paint, room);
  const notes = view.notes.flatMap((line) => wrap(line, room));
  // The notes leave room for the prompt, a line of the body and the blank under it.
  const footer = [...cutTo(notes, Math.max(1, height - prompt.length - 2)), ...prompt];

  // The lines of the comparison are columns: cut, not folded.
  return pageLines(view.body, footer, width, height);
}

/** The page `v` opens: what the new version brings, from line `top` on, and whether to install it now. */
export function updatePage(
  release: { changes: VersionChanges[]; version: string },
  current: string,
  color: boolean,
  width: number,
  height: number,
  top: number
): { fits: number; lines: string[]; top: number } {
  const paint = painter(color);
  const title = paint("bold", `Branchkit ${release.version}`) + paint("dim", `  (you have ${current})`);
  const question = `${paint("yellow", "Install it now?")} ${paint("bold", "[y/N]")}`;
  const changes = changeLayout(release.changes, color, Math.max(20, lineWidth(width) - 2));
  // The title, the question and a blank line at both take four lines, the keys that scroll one more.
  const isWhole = changes.length <= height - 4;
  const fits = isWhole ? changes.length : Math.max(1, height - 5);
  const from = Math.max(0, Math.min(top, changes.length - fits));
  const place = `lines ${from + 1} to ${from + fits} of ${changes.length}`;
  const footer = isWhole ? [question] : [`${keyLine(color, ["↑↓", "scroll"])}   ${paint("dim", place)}`, question];

  return { fits, lines: pageLines([title, "", ...changes.slice(from, from + fits)], footer, width, height), top: from };
}

/** The line that `key` scrolls a page to that shows `fits` lines from `top` on; null for a key that does something else. */
export function scrolledTo({ name = "" }: Key, { fits, top }: { fits: number; top: number }): number | null {
  const page = Math.max(1, fits - 1);

  const places: Record<string, number | undefined> = {
    down: top + 1,
    end: Number.POSITIVE_INFINITY,
    home: 0,
    j: top + 1,
    k: top - 1,
    pagedown: top + page,
    pageup: top - page,
    space: top + page,
    up: top - 1,
  };

  return places[name] ?? null;
}

export interface Frame {
  color: boolean;
  /** A line per action running in the background (see busyLines); empty when none is. */
  busy: string[];
  /** The row of the worktree you are in (marked ⌂); -1 when it has none. */
  here: number;
  /** The column titles above the rows. */
  columns: string;
  /** Lines under the rows while there is no branch database (see emptyHint): shown when they fit, the first to go when not. */
  empty?: string[];
  /** The selected row's detail panel, from detailLines — also while actions run: their progress has the busy line. */
  details: Array<{ label: string; value: string }>;
  /** The header's facts, unstyled: the project first. */
  header: string[];
  /** Keys that are there now and then, such as the one for a newer Branchkit, by how long they stay on a narrow terminal. */
  offers?: KeyHelp[];
  prompt: Prompt | null;
  /** Each row already drawn by tableView, to the width less the four-column gutter. */
  rows: string[];
  selected: number;
  /** The first row shown; the caller keeps it, so the view scrolls only when it has to. */
  top: number;
  /** The terminal's width, for the panel's rules. */
  width: number;
}

type KeyHelp = readonly [key: string, label: string];

const MOVE_HELP: KeyHelp[] = [
  ["↑↓", "select"],
  ["enter", "what you can do"],
  ["/", "find"],
  ["ctrl+r", "reload"],
  ["?", "help"],
  ["q", "quit"],
];

/** The view's help, in place of the tree until a key is pressed. */
export function helpLines(color: boolean, width: number): string[] {
  const paint = painter(color);

  const keys: KeyHelp[] = [
    ["↑↓  j k", "select a row"],
    ["enter", "what you can do with it"],
    ["PgUp PgDn", "move a page"],
    ["Home End", "the first and the last row"],
    ["/", "find a database by its name or its work"],
    ["ctrl+r", "read the databases again"],
    ["i  v", "install what is offered"],
    ["?", "this help"],
    ["q", "quit (ctrl+c also while an action runs)"],
  ];

  const notes = [
    "What loses data asks first: y confirms, any other key cancels.",
    "While you type a name: Enter saves it, Esc cancels, ctrl+u clears it.",
    "⌂ marks the worktree you are in.",
  ];

  const room = Math.max(20, lineWidth(width) - 2);

  return [
    ` ${paint("bold", "Keys")}`,
    "",
    ...keys.flatMap(([key, label]) =>
      wrap(label, Math.max(8, room - 11)).map((line, index) => ` ${paint("cyan", (index === 0 ? key : "").padEnd(11))}${line}`)
    ),
    ...notes.flatMap((note) => ["", ...wrap(note, room).map((line) => ` ${line}`)]),
    "",
    ` ${paint("dim", "Press any key to go back.")}`,
  ].map((line) => clip(line, lineWidth(width)));
}

/** The page enter opens: what can be done with the row called `title`, with the cursor on the action at `at`. */
export function actionLines(title: string, actions: Action[], at: number, color: boolean, width: number, height: number): string[] {
  const paint = painter(color);
  const labelWidth = Math.max(...actions.map(({ label }) => label.length));

  const rows = actions.map(({ about, label, locked }, index) => {
    const text = `${label.padEnd(labelWidth)}  `;
    const said = locked ? "waits for what is running" : about;

    return `${index === at ? paint("cyan", "❯") : " "} ${locked ? paint("dim", text) : text}${paint("dim", said)}`;
  });

  // The title and the keys take four lines. On a short terminal, the list goes along with the cursor.
  const room = Math.max(1, height - 4);
  const top = Math.max(0, Math.min(at - Math.floor(room / 2), rows.length - room));
  const keys = keyLine(color, ["↑↓", "select"], ["enter", "do it"], ["esc", "back"]);

  return pageLines([paint("bold", title), "", ...rows.slice(top, top + room)], [keys], width, height);
}

/** Under this many tree rows, the detail panel gives its room back and keeps only its title. */
const MIN_TREE_ROWS = 3;

/** The widest a drawn line may be: one short of the terminal, whose last column a line-clearing code can wipe. */
export const lineWidth = (width: number): number => Math.max(1, width - 1);

/** The header within `width`: first set closer, then whole facts go from the end, so nothing reads as a typo. */
function fitHeader(facts: string[], width: number, paint: Parameters<typeof headerLine>[1]): string {
  if (textWidth(facts.join("  ·  ")) <= width) {
    return headerLine(facts, paint);
  }

  let count = facts.length;

  while (count > 1 && textWidth(facts.slice(0, count).join(" · ")) > width) {
    count -= 1;
  }

  return count > 1 || textWidth(facts[0]) <= width ? headerLine(facts.slice(0, count), paint, " · ") : paint("bold", cut(facts[0], width));
}

/**
 * Lines of a frame for a terminal `height` rows tall; returns the scroll offset that keeps the selection in view.
 * No line is wider than the terminal: a wrapped one would push the header off the top. The progress and the
 * prompt fold onto further lines instead (all of each has to stay readable), the rest is cut.
 * Nor are there more lines than the terminal has: the selected row and the question are the last to go.
 */
export function layoutFrame(frame: Frame, height: number): { lines: string[]; top: number } {
  const paint = painter(frame.color);
  const width = lineWidth(frame.width);
  const fold = (text: string): string[] => (textWidth(text) <= width ? [text] : wrap(text, width));
  // The keys keep to one line: on a narrow terminal the ones the help page also lists go, never `q quit`. An offer goes last: it is
  // made again after every command.
  const offers = frame.offers ?? [];
  let moves = [...MOVE_HELP, ...offers];

  for (const dropped of ["ctrl+r", "/", "↑↓", ...offers.map(([key]) => key).toReversed(), "enter"]) {
    if (textWidth(keyLine(false, ...moves)) >= width) {
      moves = moves.filter(([key]) => key !== dropped);
    }
  }

  // header, blank, columns, …rows…, rule, …panel…, rule, keys, blank, …status…
  // The status spot holds a line per running action, then the prompt or last outcome: it
  // grows upward while actions run in parallel and shrinks back when they finish.
  const status = [
    ...frame.busy.flatMap((line) => fold(line).map((part) => paint("cyan", part))),
    ...(frame.prompt ? promptLines(frame.prompt, paint, width) : []),
  ];

  if (status.length === 0) {
    status.push("");
  }

  const fixed = 7 + status.length;
  // On a short terminal the tree comes first: the panel keeps only its title.
  const panelHeight = height - fixed - DETAIL_HEIGHT < MIN_TREE_ROWS ? 1 : DETAIL_HEIGHT;
  const room = Math.max(1, height - fixed - panelHeight);
  let top = Math.min(frame.top, Math.max(0, frame.rows.length - room));

  if (frame.selected < top) {
    top = frame.selected;
  } else if (frame.selected >= top + room) {
    top = frame.selected - room + 1;
  }

  const visible = frame.rows.slice(top, top + room).map((row, index) => {
    const selected = top + index === frame.selected;

    // Two gutter columns that never share a meaning: the cursor, then where you are.
    return `${selected ? paint("cyan", "❯") : " "} ${top + index === frame.here ? paint("green", "⌂") : " "} ${row}`;
  });

  // Under the row gutter, like the names above it.
  const hint = (frame.empty ?? []).flatMap((line) => (textWidth(line) <= width - 4 ? [line] : wrap(line, Math.max(8, width - 4))));
  // Never at the cost of a row, nor of the panel: only into room the tree leaves free.
  const hintFits = hint.length > 0 && panelHeight === DETAIL_HEIGHT && frame.rows.length + 1 + hint.length <= room;
  const empty = hintFits ? ["", ...hint.map((line) => `    ${paint("dim", line)}`)] : [];
  const position = frame.rows.length > room ? `  (${frame.selected + 1}/${frame.rows.length})` : "";
  const rule = paint("dim", "─".repeat(Math.max(1, frame.width)));
  const labelWidth = Math.max(0, ...frame.details.map((detail) => detail.label.length));
  // A long URL or path loses its middle: its start and its end are what tell it apart.
  const valueWidth = Math.max(8, width - labelWidth - 3);

  const panel = [
    ...frame.details.map(({ label, value }) => {
      const shown = shorten(value, valueWidth);

      return label === ""
        ? ` ${paint("bold", value)}`
        : ` ${paint("dim", label.padEnd(labelWidth))}  ${shown === NO_VALUE ? paint("dim", shown) : shown}`;
    }),
    ...Array.from({ length: Math.max(0, DETAIL_HEIGHT - frame.details.length) }, () => ""),
  ].slice(0, panelHeight);

  const lines = [
    // The position is cut last: it is the only sign that rows are out of view.
    fitHeader(frame.header, width - position.length, paint) + paint("dim", position),
    "",
    `    ${frame.columns}`,
    ...visible,
    ...empty,
    rule,
    ...panel,
    rule,
    ` ${keyLine(frame.color, ...moves)}`,
    "",
    ...status,
  ];

  // Too many only when a single row and the panel's title are left. What goes, first to last: the blank lines, the rules,
  // the names of the columns, the title, the header and the view's own keys.
  const below = 3 + visible.length + empty.length;
  const moveAt = lines.length - status.length - 2;
  const spare = [moveAt + 1, 1, below, below + 1 + panel.length, 2, below + 1, 0, moveAt];
  const gone = new Set(spare.slice(0, Math.max(0, lines.length - height)));
  const shown = lines.filter((_, index) => !gone.has(index)).slice(-height);

  return { lines: shown.map((line) => clip(line, width)), top };
}

const INPUT_HELP = "enter save  ctrl+u clear  esc cancel";

const TONE = { error: "red", info: "dim", loading: "cyan", ok: "green" } as const;

/** The prompt, folded to the terminal's width: a question keeps its `[y/N]`, an input the end of what was typed. */
function promptLines(prompt: Prompt, paint: Paint, width: number): string[] {
  switch (prompt.kind) {
    case "confirm": {
      const lines = wrap(`${prompt.question} [y/N]`, width);
      const last = (lines.pop() as string).slice(0, -"[y/N]".length);

      return [...lines.map((line) => paint("yellow", line)), `${paint("yellow", last)}${paint("bold", "[y/N]")}`];
    }
    case "input": {
      const help = prompt.help ?? INPUT_HELP;
      const room = Math.max(1, width - textWidth(prompt.label) - 3);
      const typed = `${prompt.label}: ${fieldText(prompt.value, prompt.cursor ?? prompt.value.length, room + 1, paint)}`;
      const fits = textWidth(prompt.label) + 2 + Math.min(textWidth(prompt.value), room) + 3 + help.length <= width;

      return fits ? [`${typed}  ${paint("dim", help)}`] : [typed, paint("dim", help)];
    }
    default: {
      return (textWidth(prompt.text) <= width ? [prompt.text] : wrap(prompt.text, width)).map((line) => paint(TONE[prompt.tone], line));
    }
  }
}
