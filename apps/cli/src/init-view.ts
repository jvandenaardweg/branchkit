/**
 * `branchkit init`'s pure half: what each screen of the setup says. No I/O — the key
 * loop, the probing and the saving live in ./init.
 */
import { stripVTControlCharacters } from "node:util";

import type { ConnectionCandidate } from "./context";
import type { ToolsIssue } from "./pg-tools";
import { graphemes, padEnd, type Paint, painter, takeStart, textWidth } from "./text-width";
import { formatSize, plural } from "./tree";

export { type Paint, painter };

/** A key reads as a keycap (reverse video), its label as plain text; without colour, `[c]`. Both are as wide. */
export const keycap = (key: string, color: boolean, locked = false): string =>
  color ? painter(color)(locked ? "dim" : "inverse", ` ${key} `) : `[${key}]`;

/** The keys a screen takes, each as a keycap and what it does. */
export const keyLine = (color: boolean, ...pairs: Array<[key: string, label: string]>): string =>
  pairs.map(([key, label]) => `${keycap(key, color)} ${label}`).join("   ");

export const SOURCE_LABELS: Record<ConnectionCandidate["source"] | "picked", string> = {
  dotenv: "from your env file",
  env: "from $DATABASE_URL",
  flag: "from --url",
  picked: "chosen here",
  saved: "from your saved setup",
};

export interface Summary {
  /** Other settings that lead to the base and are redirected along with the variable; null when there are none. */
  alsoRedirected: { files: string[]; keys: string[] } | null;
  /** Null when no connection string was found anywhere. */
  base: {
    name: string;
    /** Why it can't be used, or null when it was reached and checked. */
    problem: string | null;
    server: string;
    serverMajor: number | null;
    sizeBytes: number | null;
    source: keyof typeof SOURCE_LABELS;
  } | null;
  envFile: string;
  /** True when each worktree's own env file is detected; `envFile` is then what this checkout gives. */
  envFileAuto: boolean;
  envFileNote: string | null;
  envFileProblem: string | null;
  envKey: string;
  /** Set while the summary shows the saved setup as it is: the settings file. */
  currentIn?: string;
  /** True when no setup is saved for this repo yet: the summary then starts by saying what Branchkit does. */
  firstTime: boolean;
  /** What `q` is called: "cancel", or "skip" when bare `branchkit` started the setup. */
  leave: string;
  /** Once accepted and saved: the settings file, shown in place of the question. */
  savedIn?: string;
  /** e.g. `shop_dev_<branch>`; null without a usable base. */
  branchPattern: string | null;
  /** The detected migrations folder, or null when there is none. */
  migrations: { path: string; tool: string } | null;
  project: string;
  toolsIssue: ToolsIssue | null;
}

/** The label/value rows of the summary, plus what Enter does with it. */
export function summaryLines(summary: Summary, color: boolean, width: number): string[] {
  const paint = painter(color);
  const { base } = summary;
  const rows: Array<[label: string, value: string, note: string]> = [];
  const problem = (text: string): Array<[string, string, string]> =>
    wrap(text, width - 20).map((line) => ["", paint("red", line), ""] as [string, string, string]);
  if (base === null) {
    rows.push(["Base database", paint("red", "not found"), ""]);
  } else {
    const size = base.sizeBytes === null ? "" : `, ${formatSize(base.sizeBytes)}`;
    rows.push(["Base database", paint("bold", base.name), `${base.server}${size}, ${SOURCE_LABELS[base.source]}`]);
    if (base.problem !== null) {
      rows.push(...problem(`✗ ${base.problem}`));
    } else if (base.serverMajor !== null) {
      const tools = summary.toolsIssue
        ? paint("yellow", `! needs pg_dump ${summary.toolsIssue.serverMajor}, fixed in the next step`)
        : `${paint("green", "✓")} matching pg_dump found`;
      rows.push(["Server", `PostgreSQL ${base.serverMajor}`, tools]);
    }
  }
  rows.push(["Migrations", summary.migrations?.tool ?? "none found", summary.migrations?.path ?? ""]);
  rows.push([
    "Env file",
    summary.envFile,
    [summary.envFileAuto ? "detected in each worktree" : "in each worktree", summary.envFileNote].filter(Boolean).join(", "),
  ]);
  if (summary.envFileProblem !== null) {
    rows.push(...problem(`✗ ${summary.envFileProblem}`));
  }
  rows.push(["Variable", summary.envKey, ""]);
  if (summary.alsoRedirected) {
    const { files, keys } = summary.alsoRedirected;
    rows.push(["", `+ ${keys.join(", ")}`, `also lead to the base, in ${files.join(", ")}`]);
  }
  const valueWidth = Math.max(...rows.filter((row) => row[2] !== "").map((row) => textWidth(row[1])), 0);
  const keys = (...pairs: Array<[string, string]>): string => keyLine(color, ...pairs);
  const usable = base !== null && base.problem === null;
  const question = usable
    ? summary.envFileProblem === null
      ? `${paint("green", "?")} ${summary.currentIn === undefined ? "Use" : "Keep"} this setup?  ${keys(["Enter", "yes"], ["e", "change something"], ["q", summary.leave])}`
      : `${paint("yellow", "!")} The env file needs another choice.  ${keys(["Enter", "choose"], ["e", "change something"], ["q", summary.leave])}`
    : base === null
      ? `${paint("yellow", "!")} Which database do branches start from?  ${keys(["Enter", "choose"], ["q", summary.leave])}`
      : `${paint("yellow", "!")} The base database can't be used yet.  ${keys(["Enter", "try again"], ["e", "change"], ["q", summary.leave])}`;
  const intro = [
    "Branchkit gives each git worktree its own copy of your dev database.",
    "A worktree gets its copy when you run `branchkit new` in it. This setup only prepares a snapshot to copy from.",
  ].flatMap((text, index) => wrap(text, Math.max(20, width - 3)).map((line) => `  ${index === 0 ? line : paint("dim", line)}`));
  const heading = summary.firstTime
    ? "first-time setup"
    : summary.currentIn === undefined
      ? "this is what I found"
      : `current setup, saved in ${summary.currentIn}`;
  return [
    "",
    `${paint("bold", summary.project)}  ${paint("dim", heading)}`,
    "",
    ...(summary.firstTime ? [...intro, ""] : []),
    ...rows
      .flatMap((row): Array<[string, string, string]> => {
        // A note too long for the terminal continues on a line of its own, under the notes: when that makes it fit.
        const cut = row[2].lastIndexOf(", ");
        const [head, rest] = [row[2].slice(0, cut), row[2].slice(cut + 2)];
        const room = width - 21 - Math.max(valueWidth, textWidth(row[1]));
        // A painted note is left whole: cutting it would cut its colour codes apart.
        const whole = textWidth(row[2]) <= room || cut === -1 || stripVTControlCharacters(row[2]) !== row[2];
        return whole || Math.max(textWidth(head), textWidth(rest)) > room
          ? [row]
          : [
              [row[0], row[1], head],
              ["", "", rest],
            ];
      })
      .map(([label, value, note]) =>
        `  ${label.padEnd(16)}${value}${note === "" ? "" : `${" ".repeat(Math.max(0, valueWidth - textWidth(value)))}   ${paint("dim", note)}`}`.trimEnd()
      ),
    "",
    ...(summary.branchPattern ? [`  Branch databases will be named  ${paint("magenta", summary.branchPattern)}`, ""] : []),
    ...(summary.savedIn === undefined
      ? [question]
      : [
          `${paint("green", "✓")} ${paint("dim", `${summary.currentIn === undefined ? "Use" : "Keep"} this setup?`)}  yes`,
          `${paint("green", "✓")} Saved to ${summary.savedIn}`,
        ]),
  ];
}

export interface Choice<T> {
  label: string;
  note?: string;
  value: T;
}

/** At most this many choices are drawn at once; the rest scroll. */
const CHOICES_SHOWN = 10;

export function choiceLines<T>(title: string, notes: string[], choices: Array<Choice<T>>, selected: number, color: boolean): string[] {
  const paint = painter(color);
  const top = Math.max(0, Math.min(selected - Math.floor(CHOICES_SHOWN / 2), choices.length - CHOICES_SHOWN));
  const width = Math.max(...choices.filter((choice) => choice.note).map((choice) => textWidth(choice.label)), 0);
  return [
    "",
    paint("bold", title),
    ...notes.map((note) => paint("dim", note)),
    "",
    ...choices.slice(top, top + CHOICES_SHOWN).map((choice, index) => {
      const here = top + index === selected;
      const label = choice.note ? padEnd(choice.label, width) : choice.label;
      return `${here ? paint("cyan", "❯") : " "} ${here ? paint("bold", label) : label}${choice.note ? `  ${paint("dim", choice.note)}` : ""}`;
    }),
    ...(choices.length > CHOICES_SHOWN ? [paint("dim", `  (${selected + 1}/${choices.length})`)] : []),
    "",
    keyLine(color, ["↑↓", "choose"], ["Enter", "use it"], ["Esc", "back"]),
  ];
}

/**
 * A text field's value in `room` columns, the one under the cursor inverted (the last cell is the cursor's
 * when it is at the end). A longer value shows the part around the cursor, with … where it goes on.
 */
export function fieldText(value: string, cursor: number, room: number, paint: Paint): string {
  const cells = graphemes(`${value} `);
  const size = Math.max(3, room);
  let offset = 0;
  const at = cells.findIndex((cell) => {
    offset += cell.length;
    return offset > cursor;
  });
  const widthOf = (from: number, to: number): number => textWidth(cells.slice(from, to).join(""));
  // The cursor is never on a cell that an ellipsis replaces: the window keeps one cell on either side of it.
  let start = 0;
  let end = cells.length;
  if (widthOf(start, end) > size) {
    while (start < at && widthOf(start, at + 2) > size) {
      start += 1;
    }
    end = Math.min(cells.length, at + 2);
    while (end < cells.length && widthOf(start, end + 1) <= size) {
      end += 1;
    }
  }
  return cells
    .slice(start, end)
    .map((cell, index, window) => {
      if (start + index === at) {
        return paint("inverse", cell);
      }
      return (index === 0 && start > 0) || (index === window.length - 1 && end < cells.length) ? "…" : cell;
    })
    .join("");
}

export function inputLines(
  title: string,
  value: string,
  problem: string | null,
  color: boolean,
  width: number,
  cursor = value.length
): string[] {
  const paint = painter(color);
  return [
    "",
    `${paint("green", "?")} ${paint("bold", title)}`,
    `  ${fieldText(value, cursor, Math.max(1, width - 4) + 1, paint)}`,
    ...(problem === null ? [] : wrap(`✗ ${problem}`, width - 2).map((line) => `  ${paint("red", line)}`)),
    "",
    keyLine(color, ["Enter", "use it"], ["ctrl+u", "clear"], ["Esc", "back"]),
  ];
}

/** Break `text` at spaces into lines of at most `width` (a longer word gets its own line). */
export function wrap(text: string, width: number): string[] {
  const lines: string[] = [];
  for (const word of text.split(/\s+/)) {
    const line = lines.at(-1);
    if (line !== undefined && textWidth(line) + 1 + textWidth(word) <= width) {
      lines[lines.length - 1] = `${line} ${word}`;
    } else {
      lines.push(word);
    }
  }
  return lines;
}

/** Cut a drawn line to `width` columns, keeping its colour codes: a wrapped line would break the redraw. */
export function clip(line: string, width: number): string {
  let room = width;
  // The colour codes are the odd parts.
  // eslint-disable-next-line no-control-regex
  const parts = line.split(/(\u001B\[[0-9;]*m)/);
  return parts
    .map((part, index) => {
      if (index % 2 === 1) {
        return part;
      }
      const shown = takeStart(part, room);
      // Once something is cut, nothing after it may fill the column a wide character left free.
      room = shown === part ? room - textWidth(part) : 0;
      return shown;
    })
    .join("");
}

interface LeftBehind {
  backups: number;
  branches: number;
  bytes: number;
  checkpoints: number;
  snapshot: string | null;
  /** Old snapshots, kept because a branch began with their data. */
  startCopies: number;
}

/** A worktree's connection string before and after a switch of env file or variable. */
export interface MovedLine {
  from: { file: string; key: string };
  to: { file: string; key: string };
}

/** How the old and the new place are named for a set of worktrees: with the file while they all share it. */
export function movedText(lines: MovedLine[]): { from: string; to: string } {
  const name = (spots: Array<{ file: string; key: string }>): string =>
    `${spots[0].key} in ${new Set(spots.map((spot) => spot.file)).size === 1 ? spots[0].file : "their env file"}`;
  return { from: name(lines.map((line) => line.from)), to: name(lines.map((line) => line.to)) };
}

/** "shop_snapshot, 2 branch databases and 1 checkpoint (4.4 GB)"; null when there is nothing. */
export function leftBehindText(left: LeftBehind): string | null {
  const count = (n: number, noun: string): string[] => (n === 0 ? [] : [plural(n, noun)]);
  const parts = [
    ...(left.snapshot ? [left.snapshot] : []),
    ...count(left.branches, "branch database"),
    ...count(left.checkpoints, "checkpoint"),
    ...count(left.backups, "backup"),
    ...count(left.startCopies, "kept snapshot"),
  ];
  if (parts.length === 0) {
    return null;
  }
  const list = parts.length === 1 ? parts[0] : `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}`;
  return `${list} (${formatSize(left.bytes)})`;
}
