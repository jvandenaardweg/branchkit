/**
 * `branchkit init`'s pure half: what each screen of the setup says. No I/O — the key
 * loop is in ./screen, the probing in ./server and the saving in ./setup.
 */
import { stripVTControlCharacters } from "node:util";

import { formatSize } from "@branchkit/core/format-size";

import type { ConnectionCandidate } from "../../context";
import { type Field, fieldText } from "../../field";
import { questionText, yesNoLines } from "../../output/question";
import { escaped, keyLine, plural, wrap } from "../../output/text";
import { padEnd, painter, textWidth } from "../../output/text-width";
import type { ToolsIssue } from "../../pg-tools";
import { SETTINGS_FILENAME } from "../../settings";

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
    /** Where it is named, as shown: an env file, or a variable in one. */
    from?: string;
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
  /** What the project's own file says: the env file, the variable, and the folder of the migrations. */
  fromProject: { envFile: boolean; envKey: boolean; migrations: string | null };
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

/** `value` with all its texts {@link escaped}: names and paths in it come from the project's files. */
function printable<T>(value: T): T {
  if (typeof value === "string") {
    return escaped(value) as T;
  }

  if (Array.isArray(value)) {
    return value.map(printable) as T;
  }

  return value !== null && typeof value === "object"
    ? (Object.fromEntries(Object.entries(value).map(([key, item]) => [key, printable(item)])) as T)
    : value;
}

/** The label/value rows of the summary, plus what Enter does with it. */
export function summaryLines(given: Summary, color: boolean, width: number): string[] {
  const summary = printable(given);
  const paint = painter(color);
  const { base } = summary;
  const rows: Array<[label: string, value: string, note: string]> = [];

  const problem = (text: string): Array<[string, string, string]> =>
    wrap(text, width - 20).map((line) => ["", paint("red", line), ""] as [string, string, string]);

  if (base === null) {
    rows.push(["Base database", paint("red", "not found"), ""]);
  } else {
    const size = base.sizeBytes === null ? "" : `, ${formatSize(base.sizeBytes)}`;

    rows.push([
      "Base database",
      paint("bold", base.name),
      `${base.server}${size}, ${base.from === undefined ? SOURCE_LABELS[base.source] : `from ${base.from}`}`,
    ]);

    if (base.problem !== null) {
      rows.push(...problem(`✗ ${base.problem}`));
    } else if (base.serverMajor !== null) {
      const tools = summary.toolsIssue
        ? paint("yellow", `! needs pg_dump ${summary.toolsIssue.serverMajor}, fixed in the next step`)
        : `${paint("green", "✓")} matching pg_dump found`;

      rows.push(["Server", `PostgreSQL ${base.serverMajor}`, tools]);
    }
  }

  const { fromProject } = summary;
  const from = `from ${SETTINGS_FILENAME}`;
  const folder = [summary.migrations?.path ?? fromProject.migrations, fromProject.migrations && from].filter(Boolean).join(", ");

  rows.push(["Migrations", summary.migrations?.tool ?? "none found", folder]);
  const chosen = fromProject.envFile ? from : "in each worktree";
  const place = summary.envFileAuto ? "detected in each worktree" : chosen;

  rows.push(["Env file", summary.envFile, [place, summary.envFileNote].filter(Boolean).join(", ")]);

  if (summary.envFileProblem !== null) {
    rows.push(...problem(`✗ ${summary.envFileProblem}`));
  }

  rows.push(["Variable", summary.envKey, fromProject.envKey ? from : ""]);

  if (summary.alsoRedirected) {
    const { files, keys } = summary.alsoRedirected;

    rows.push(["", `+ ${keys.join(", ")}`, `also lead to the base, in ${files.join(", ")}`]);
  }

  const valueWidth = Math.max(...rows.filter((row) => row[2] !== "").map((row) => textWidth(row[1])), 0);
  const keys = (...pairs: Array<[string, string]>): string => keyLine(color, ...pairs);
  const usable = base !== null && base.problem === null;

  const askedText = (): string => {
    if (base === null) {
      return `${questionText("Which database do branches start from?", paint)}  ${keys(["Enter", "choose"], ["q", summary.leave])}`;
    }

    if (!usable) {
      return `${paint("yellow", "!")} The base database can't be used yet.  ${keys(["Enter", "try again"], ["e", "change"], ["q", summary.leave])}`;
    }

    if (summary.envFileProblem !== null) {
      return `${paint("yellow", "!")} The env file needs another choice.  ${keys(["Enter", "choose"], ["e", "change something"], ["q", summary.leave])}`;
    }

    return `${questionText(`${summary.currentIn === undefined ? "Use" : "Keep"} this setup?`, paint)}  ${keys(["Enter", "yes"], ["e", "change something"], ["q", summary.leave])}`;
  };

  const question = askedText();

  const intro = [
    "Branchkit gives any git branch or worktree its own copy of your dev database.",
    "It gets its copy when you run `branchkit new` there. This setup only prepares a snapshot to copy from.",
  ].flatMap((text, index) => wrap(text, Math.max(20, width - 3)).map((line) => `  ${index === 0 ? line : paint("dim", line)}`));

  const found = summary.currentIn === undefined ? "this is what I found" : `current setup, saved in ${summary.currentIn}`;
  const heading = summary.firstTime ? "first-time setup" : found;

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
/** The columns for the answer to a yes or no. */
const TYPED_ROOM = 5;

export function choiceLines<T>(title: string, notes: string[], given: Array<Choice<T>>, selected: number, color: boolean): string[] {
  const paint = painter(color);
  const choices = given.map(({ label, note }) => ({ label: escaped(label), note: note && escaped(note) }));
  const top = Math.max(0, Math.min(selected - Math.floor(CHOICES_SHOWN / 2), choices.length - CHOICES_SHOWN));
  const width = Math.max(...choices.filter((choice) => choice.note).map((choice) => textWidth(choice.label)), 0);

  return [
    "",
    questionText(escaped(title), paint),
    ...notes.map((note) => paint("dim", escaped(note))),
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

/** A yes or no, answered as after a command: with `y` or `n`, and Enter. */
export function confirmLines(title: string, notes: string[], typed: Field, enterIsYes: boolean, color: boolean, width: number): string[] {
  const paint = painter(color);
  const lines = yesNoLines(escaped(title), width - TYPED_ROOM - 1, paint, enterIsYes);

  return [
    "",
    ...notes.map((note) => paint("dim", escaped(note))),
    "",
    ...lines.slice(0, -1),
    `${lines[lines.length - 1]} ${fieldText(typed.value, typed.cursor, TYPED_ROOM, paint)}`,
  ];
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
    questionText(title, paint),
    `  ${fieldText(value, cursor, Math.max(1, width - 4) + 1, paint)}`,
    ...(problem === null ? [] : wrap(`✗ ${escaped(problem)}`, width - 2).map((line) => `  ${paint("red", line)}`)),
    "",
    keyLine(color, ["Enter", "use it"], ["ctrl+u", "clear"], ["Esc", "back"]),
  ];
}

/** The last line of the setup. `target`: what `new` would give a database here; null where the work stays on the base. */
export const nextStep = (target: string | null): string =>
  target === null
    ? "Next: start a branch (`git checkout -b <branch>`) or a worktree, then run `branchkit new` there to give it its own database"
    : `Next: run \`branchkit new\` to give ${target} its own database`;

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
