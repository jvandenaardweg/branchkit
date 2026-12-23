/**
 * The interactive tree's pure half: which actions a selected database offers, what a
 * destructive one asks before it runs, and how a frame is laid out. No I/O — the
 * terminal loop and the operations themselves live in ./interactive.
 */
import type { WorktreeOpEvent } from "@branchkit/core/pg-ports";
import { migrationPillLabel } from "@branchkit/core/promote-presentation";

import { clip, fieldText, keycap, wrap } from "./init-view";
import type { Key } from "./interactive";
import { loadingLine } from "./loading";
import type { ToolsIssue } from "./pg-tools";
import { cut, type Paint, painter, textWidth } from "./text-width";
import { formatAge, formatSize, headerLine, rowLabel, shorten, snapshotSync, tilde, type TreeDb } from "./tree";

export type ActionId =
  | "backup"
  | "checkpoint"
  | "copy"
  | "diff"
  | "drop"
  | "env"
  | "fork"
  | "install-tools"
  | "new"
  | "pin"
  | "promote"
  | "refresh"
  | "reset"
  | "restore"
  | "use-base";

export interface Action {
  id: ActionId;
  key: string;
  label: string;
  /** Set while a running action holds a database this one would touch. */
  locked?: boolean;
}

/** Where the invoking worktree stands, which decides whether it can still get a database. */
export interface Scope {
  /** The branch of the primary checkout, when that works on the base and `new` can give it a database; null anywhere else. */
  branchWithoutDb: string | null;
  /** The database the invoking worktree works on; null on a detached HEAD. */
  currentDb: string | null;
}

/** True when this checkout can get a database of its own that does not exist yet. */
export function canProvisionHere(dbs: TreeDb[], scope: Scope): boolean {
  return scope.branchWithoutDb !== null || (scope.currentDb !== null && !dbs.some((db) => db.name === scope.currentDb));
}

/** Rows whose connection string is offered: base and branch databases. The others are copies nobody should connect to. */
export const hasUrl = (db: TreeDb | undefined): db is TreeDb => db?.role === "base" || db?.role === "branch";

/** Whether a worktree's env file carries this database's URL. */
export interface EnvState {
  /** The file `e` writes, relative to the worktree. */
  file: string;
  /** The variable it looks for, e.g. DATABASE_URL. */
  key: string;
  state: "elsewhere" | "here" | "unset";
}

export interface DetailInput {
  /** The env-file check for a row with a worktree and a database it works on; null otherwise. */
  env: EnvState | null;
  home: string;
  now: number;
  /** The connection string of the database the row works on, shown in full (local dev databases); ignored for rows without one. */
  url: string;
}

export const checkpointsOf = (dbs: TreeDb[], name: string): TreeDb[] => dbs.filter((db) => db.role === "checkpoint" && db.from === name);

/** The panel's labels: every row shows all of them, in this order, so nothing moves as the selection does. */
export const DETAIL_LABELS = ["URL", "Worktree", "Env file", "Origin", "Size", "Migrations", "Checkpoints"] as const;

/** Rows the detail panel always takes (a title, then one line per label), so the tree above it never jumps. */
export const DETAIL_HEIGHT = 1 + DETAIL_LABELS.length;

/** What a field shows when the selected row has nothing for it. */
export const NO_VALUE = "—";

/** The detail panel for the selected row: a title, then every label of DETAIL_LABELS with its value or NO_VALUE. */
export function detailLines(db: TreeDb | undefined, dbs: TreeDb[], input: DetailInput): Array<{ label: string; value: string }> {
  if (db === undefined) {
    return [];
  }
  const age = db.at === null ? null : formatAge(db.at, input.now);
  const migrations = db.migrations && migrationPillLabel(db.migrations);
  const baseName = dbs.find((other) => other.role === "base")?.name ?? "";
  const pointsAt = db.role === "worktree" ? "points to the base" : "points here";
  const fields: Record<(typeof DETAIL_LABELS)[number], string | false | null | undefined> = {
    Checkpoints:
      db.role === "branch" &&
      (checkpointsOf(dbs, db.name)
        .map((other) => other.checkpoint)
        .join(", ") ||
        "none"),
    "Env file":
      input.env &&
      {
        elsewhere: `${input.env.file}  ✗ points at another database (e fixes it)`,
        here: `${input.env.file}  ✓ ${pointsAt}`,
        unset: `${input.env.file}  ✗ no ${input.env.key} yet (e writes it)`,
      }[input.env.state],
    Migrations: migrations && `${migrations.glyph} ${migrations.text}`,
    Origin: {
      backup: `copy of base${age ? ` · taken ${age}` : ""}`,
      base: "your dev database: the source of every clone",
      branch: `${db.from ? `cloned from ${db.from}` : "unknown"}${age ? ` · ${age}` : ""}`,
      checkpoint: `saved from ${db.parent === db.from ? db.from : `${db.from} (dropped)`}${age ? ` · ${age}` : ""}`,
      snapshot: ["copy of base, cloned by new", age && `refreshed ${age}`, snapshotSync(db)?.summary].filter(Boolean).join(" · "),
      worktree: db.usesBase
        ? `works on ${baseName}, shared with the main checkout`
        : "not chosen yet: n for its own database, u for the base",
    }[db.role],
    Size: db.role !== "worktree" && (db.sizeBytes === null ? "not found" : formatSize(db.sizeBytes)),
    URL: (db.usesBase || hasUrl(db)) && input.url,
    Worktree: db.orphan
      ? "none: its worktree is gone (orphan)"
      : db.doubt
        ? `none here: ${db.doubt.message}`
        : db.path === null
          ? db.role === "branch" && db.branch && `none: ${db.branch} is not checked out`
          : `${tilde(db.path, input.home)}${db.branch ? `  (${db.branch})` : ""}`,
  };
  const role =
    db.role === "worktree"
      ? db.usesBase
        ? "worktree on the shared base"
        : "worktree without a database"
      : db.orphan
        ? "orphan branch"
        : db.role;
  return [
    { label: "", value: `${db.checkpoint ? `checkpoint "${db.checkpoint}"` : rowLabel(db)}  ·  ${role}${db.pinned ? "  ·  pinned" : ""}` },
    ...DETAIL_LABELS.map((label) => ({ label, value: fields[label] || NO_VALUE })),
  ];
}

/** A checkpoint whose database was dropped hangs elsewhere and has nothing to roll back. */
const isLostCheckpoint = (db: TreeDb): boolean => db.role === "checkpoint" && db.parent !== db.from;

/** The actions the selected row offers, in footer order. `n` (this worktree's database) is offered on every row but another worktree's. */
export function actionsFor(db: TreeDb | undefined, dbs: TreeDb[], scope: Scope): Action[] {
  const here = canProvisionHere(dbs, scope);
  const into = scope.branchWithoutDb === null ? "into this worktree" : `for ${scope.branchWithoutDb}`;
  const actions: Array<Action | false> = [];
  switch (db?.role) {
    case "base":
      actions.push({ id: "copy", key: "c", label: "copy URL" }, { id: "backup", key: "b", label: "back up" });
      break;
    case "snapshot":
      // An internal cache of base: refreshed, never dropped by hand.
      actions.push({ id: "refresh", key: "r", label: "refresh from base" });
      break;
    case "backup":
      actions.push({ id: "restore", key: "r", label: "restore over base" }, { id: "drop", key: "d", label: "drop" });
      break;
    case "checkpoint":
      actions.push(!isLostCheckpoint(db) && { id: "restore", key: "r", label: "roll back to this" }, {
        id: "drop",
        key: "d",
        label: "drop",
      });
      break;
    case "branch": {
      const live = db.path !== null && !db.orphan;
      actions.push(
        { id: "diff", key: "enter", label: "compare with base" },
        { id: "copy", key: "c", label: "copy URL" },
        live && { id: "env", key: "e", label: "write to env file" },
        { id: "checkpoint", key: "s", label: "save checkpoint" },
        here && db.name !== scope.currentDb && { id: "fork", key: "f", label: `fork ${into}` },
        live && { id: "reset", key: "r", label: "reset" },
        // Only with a worktree: its migrations are judged against the main checkout's.
        live && { id: "promote", key: "b", label: "promote to base" },
        { id: "pin", key: "p", label: db.pinned ? "unpin" : "pin" },
        { id: "drop", key: "d", label: "drop" }
      );
      break;
    }
    case "worktree":
      // `n` is about the row's worktree here, whichever one this view was opened in.
      actions.push(
        db.usesBase === true && { id: "copy", key: "c", label: "copy URL" },
        db.usesBase === true && { id: "env", key: "e", label: "write to env file" },
        { id: "new", key: "n", label: "give it its own database" },
        !db.usesBase && { id: "use-base", key: "u", label: "use the shared base" }
      );
      break;
    default:
      break;
  }
  if (here && db?.role !== "worktree") {
    actions.push({ id: "new", key: "n", label: scope.branchWithoutDb === null ? "new database here" : `new database ${into}` });
  }
  return actions.filter((action): action is Action => action !== false);
}

/**
 * The databases an action reads or rewrites. Actions run in the background, and one
 * whose set meets a running action's waits (is locked) — so a restore leaves
 * navigation, copying and every unrelated database free. Copy and the env file touch
 * no database and are never locked.
 */
export function touchedBy(
  action: ActionId,
  db: TreeDb,
  dbs: TreeDb[],
  scope: Scope,
  naming: { baseDbName: string; snapshotDbName: string }
): string[] {
  const here = scope.currentDb ?? "";
  // While this worktree has no database it is a row of its own, which a clone into it takes away.
  const hereRow = dbs.filter((other) => other.role === "worktree" && other.current).map((other) => other.name);
  switch (action) {
    case "backup":
      return [naming.baseDbName];
    case "refresh":
      return [naming.baseDbName, naming.snapshotDbName];
    case "restore":
      return db.role === "backup" ? [db.name, naming.baseDbName, naming.snapshotDbName] : [db.name, db.from ?? ""];
    case "diff":
      return [db.name, naming.baseDbName];
    case "promote":
      return [db.name, naming.baseDbName, naming.snapshotDbName];
    case "reset":
      return [db.name, naming.snapshotDbName];
    case "new":
      // A worktree's row is held by its own name: the database it gets does not exist yet.
      return [...(db.role === "worktree" ? [db.name] : [here, ...hereRow]), naming.snapshotDbName];
    case "use-base":
      return [db.name];
    case "fork":
      return [db.name, here, ...hereRow];
    case "drop":
      return [db.name, ...checkpointsOf(dbs, db.name).map((other) => other.name)];
    case "checkpoint":
    case "pin":
      return [db.name];
    default:
      return [];
  }
}

/** The question a destructive action asks before it runs; null for the ones that need none, and for a promote, which has a page of its own. */
export function confirmationFor(action: ActionId, db: TreeDb, dbs: TreeDb[], baseDbName: string): string | null {
  switch (action) {
    case "drop": {
      if (db.role === "checkpoint") {
        return `Drop checkpoint "${db.checkpoint}" of ${db.from}?`;
      }
      if (db.role === "backup") {
        return `Drop backup ${db.name}? Its data is lost.`;
      }
      const checkpoints = checkpointsOf(dbs, db.name).length;
      const also = checkpoints === 0 ? "" : ` and its ${checkpoints === 1 ? "checkpoint" : `${checkpoints} checkpoints`}`;
      const doubt = db.doubt ? ` It may still be in use: ${db.doubt.message}.` : "";
      return `Drop ${db.name}${also}?${doubt} Its data is lost.`;
    }
    case "reset":
      return `Replace ${db.name} with a fresh clone of the snapshot? Its data is lost.`;
    case "restore":
      return db.role === "backup"
        ? `Restore ${db.name} over ${baseDbName}? The current base is backed up first.`
        : `Roll ${db.from} back to checkpoint "${db.checkpoint}"? Everything written since is lost.`;
    default:
      return null;
  }
}

/**
 * A running action, summed up in the busy line under the shortcuts (one fixed place for progress): its steps
 * (core's step:start/step:done events, the same ones the desktop app's activity log
 * draws) and the byte progress of a dump/restore — so a refresh or backup that takes
 * minutes visibly moves.
 */
export interface Activity {
  /** What core said about a failure beyond the error it threw: which backup to restore. */
  failure: string | null;
  progress: { bytes: number; text: string; totalBytes: number | null } | null;
  startedAt: number;
  steps: Array<{ done: boolean; id: string; label: string }>;
  title: string;
  /** The latest `pg_dump: error: …`/`pg_restore: error: …` line: why a copy failed, which its exit code alone never says. */
  toolError: string | null;
  /** The latest warning or note there was. */
  warning: string | null;
}

export function startActivity(title: string, now: number): Activity {
  return { failure: null, progress: null, startedAt: now, steps: [], title, toolError: null, warning: null };
}

/** Fold one core event into the activity; returns whether anything visible changed. */
export function applyEvent(activity: Activity, event: WorktreeOpEvent): boolean {
  switch (event.type) {
    case "step:start":
      activity.steps.push({ done: false, id: event.step ?? event.data, label: event.data });
      activity.progress = null;
      return true;
    case "step:done": {
      const step = activity.steps.findLast((candidate) => candidate.id === (event.step ?? event.data) && !candidate.done);
      if (step) {
        step.done = true;
      }
      activity.progress = null;
      return true;
    }
    case "progress":
      activity.progress = { bytes: event.bytes ?? 0, text: event.data, totalBytes: event.totalBytes ?? null };
      return true;
    case "error":
      activity.failure = event.data;
      return false;
    default:
      if (/^(?:warning|note):/.test(event.data)) {
        activity.warning = event.data;
        return true;
      }
      if (/^pg_(dump|restore): error: /.test(event.data)) {
        activity.toolError = event.data;
      }
      return false;
  }
}

const BAR_WIDTH = 20;

/** `████████░░░░░░░░░░░░`, never full before the copy is done (the total is an estimate). */
export function progressBar(bytes: number, totalBytes: number): string {
  const filled = Math.min(BAR_WIDTH - 1, Math.floor((bytes / totalBytes) * BAR_WIDTH));
  return `${"█".repeat(filled)}${"░".repeat(BAR_WIDTH - filled)}`;
}

/** At most this many running actions get a busy line each; the rest are counted on the last. */
export const MAX_BUSY_LINES = 4;

/** How far the current step of an action is, as far as that is known: `████░░ 12 MB / ~40 MB (30%)`, `table 12 of 64: orders`. */
export function howFar({ progress }: Activity): string {
  return progress === null ? "" : `${progress.totalBytes ? `${progressBar(progress.bytes, progress.totalBytes)} ` : ""}${progress.text}`;
}

/** One running action's current step and progress, e.g. `⠼ refresh … 7%  ·  3s`. */
function busyLine(activity: Activity, now: number): string {
  const step = activity.steps.findLast((candidate) => !candidate.done)?.label ?? activity.title;
  const far = howFar(activity);
  const warning = activity.warning ? `  ${activity.warning}` : "";
  return `${loadingLine(far === "" ? step : `${step}  ${far}`, activity.startedAt, now)}${warning}`;
}

/** The busy lines: one per running action, oldest first, so parallel actions each show their own progress. */
export function busyLines(activities: Activity[], now: number): string[] {
  const shown = activities.length > MAX_BUSY_LINES ? activities.slice(0, MAX_BUSY_LINES - 1) : activities;
  const lines = shown.map((activity) => busyLine(activity, now));
  if (shown.length < activities.length) {
    lines.push(`  (+${activities.length - shown.length} more running)`);
  }
  return lines;
}

/** The checkpoint name prompt's editable default: the local time, e.g. `2026-12-15-1618`. */
export function defaultCheckpointName(date: Date): string {
  const pad = (n: number): string => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}-${pad(date.getHours())}${pad(date.getMinutes())}`;
}

/** Actions that always copy with pg_dump/pg_restore (others only when they must rebuild the snapshot). */
export function needsPgTools(action: ActionId): boolean {
  return action === "refresh" || action === "backup" || action === "promote";
}

/** The status line for installed pg tools that can't serve the server, with the install key when there is a fix. */
export function toolsIssueText(issue: ToolsIssue): string {
  const found = issue.installed.length > 0 ? `only ${issue.installed.join(", ")} installed` : "none installed";
  const fix = issue.install ? `press i to install them with Homebrew` : "install them, or set BRANCHKIT_PG_DIR";
  return `Postgres ${issue.serverMajor} client tools missing (${found}) — refresh, backup and promote can't run. ${fix[0].toUpperCase()}${fix.slice(1)}.`;
}

/** A failed action's status line: the error, plus the pg tool's own reason and core's way back when they gave one. */
export function failureText(error: unknown, activity: Activity = startActivity("", 0)): string {
  const message = error instanceof Error ? error.message : String(error);
  const reason = activity.toolError && /exited with code/.test(message) ? ` — ${activity.toolError}` : "";
  // pg_restore 17+ writes `SET transaction_timeout`, which older servers reject: only
  // client tools of the server's own major (or one matching it more closely) avoid it.
  const hint = /transaction_timeout/.test(activity.toolError ?? "")
    ? " (pg tools newer than the server: install client tools of its major, e.g. Homebrew postgresql@<major>)"
    : "";
  const recovery = activity.failure === null ? "" : ` — ${activity.failure}`;
  return `error: ${message}${reason}${hint}${recovery}`;
}

/** What a text prompt holds: its value, and where in it the next character goes. */
export interface Field {
  cursor: number;
  value: string;
}

/** A text prompt after one keypress: typing and deleting at the cursor, moving it, ctrl+u to clear. */
export function editField({ cursor, value }: Field, key: Key): Field {
  if (key.ctrl && key.name === "u") {
    return { cursor: 0, value: "" };
  }
  if (key.name === "left" || key.name === "right") {
    return { cursor: Math.max(0, Math.min(value.length, cursor + (key.name === "left" ? -1 : 1))), value };
  }
  if (key.name === "home" || (key.ctrl && key.name === "a")) {
    return { cursor: 0, value };
  }
  if (key.name === "end" || (key.ctrl && key.name === "e")) {
    return { cursor: value.length, value };
  }
  if (key.name === "backspace") {
    return cursor === 0 ? { cursor, value } : { cursor: cursor - 1, value: value.slice(0, cursor - 1) + value.slice(cursor) };
  }
  if (key.name === "delete") {
    return { cursor, value: value.slice(0, cursor) + value.slice(cursor + 1) };
  }
  return !key.ctrl && key.sequence && key.sequence.length === 1 && key.sequence >= " "
    ? { cursor: cursor + 1, value: value.slice(0, cursor) + key.sequence + value.slice(cursor) }
    : { cursor, value };
}

/** What the footer shows under the tree. */
export type Prompt =
  | { kind: "confirm"; question: string }
  | { cursor?: number; kind: "input"; label: string; value: string }
  | { kind: "status"; text: string; tone: "error" | "info" | "loading" | "ok" };

/** What the view says where the branch databases will be, while there are none; empty once there is one. */
export function emptyHint(dbs: TreeDb[], { branchWithoutDb }: Pick<Scope, "branchWithoutDb">): string[] {
  if (dbs.some((db) => db.role === "branch")) {
    return [];
  }
  if (branchWithoutDb !== null) {
    return ["No branch databases yet.", `Press n to give ${branchWithoutDb} its own, or run \`branchkit new\`.`];
  }
  return dbs.some((db) => db.role === "worktree")
    ? ["No branch databases yet.", "Select a worktree and press n, or run `branchkit new` in it."]
    : [
        "No branch databases yet.",
        "Any branch but the main one can have its own: run `branchkit new` on it.",
        `This checkout keeps using ${dbs.find((db) => db.role === "base")?.name ?? "the base"}.`,
      ];
}

/** `lines`, with an ellipsis for what `room` has no lines for. */
const cutTo = (lines: string[], room: number): string[] => (lines.length > room ? [...lines.slice(0, room - 1), "…"] : lines);

/** A page in place of the tree: `body`, cut to the height, over a `footer` that always stays in view. */
function pageLines(body: string[], footer: string[], width: number, height: number): string[] {
  const lines = [...cutTo(body, Math.max(1, height - footer.length - 1)), "", ...footer];
  return lines.slice(-height).map((line) => clip(` ${line}`, lineWidth(width)));
}

/** What the page `b` opens shows. */
export interface PromoteView {
  body: string[];
  /** Above the prompt: what is lost, the warnings, or why a promote is refused. */
  notes: string[];
  /** The question, or a hint while the databases are compared and when a promote is refused. */
  prompt: Prompt;
}

/** The page `b` opens: what a promote changes and loses, and whether to do it. */
export function promoteLines(view: PromoteView, color: boolean, width: number, height: number): string[] {
  const paint = painter(color);
  const room = Math.max(20, lineWidth(width) - 2);
  const prompt = promptLines(view.prompt, paint, room);
  const notes = view.notes.flatMap((line) => wrap(line, room));
  // The notes leave room for the prompt, a line of the body and the blank under it.
  const footer = [...cutTo(notes, Math.max(1, height - prompt.length - 2)), ...prompt];
  // The lines of the comparison are columns: cut, not folded.
  return pageLines(view.body, footer, width, height);
}

/** The page `v` opens: what the new version brings, and whether to install it now. */
export function updateLines(
  release: { notes: string[]; version: string },
  current: string,
  color: boolean,
  width: number,
  height: number
): string[] {
  const paint = painter(color);
  const room = Math.max(20, lineWidth(width) - 2);
  const title = paint("bold", `Branchkit ${release.version}`) + paint("dim", `  (you have ${current})`);
  const question = `${paint("yellow", "Install it now?")} ${paint("bold", "[y/N]")}`;
  return pageLines([title, "", ...release.notes.flatMap((line) => wrap(line, room))], [question], width, height);
}

export interface Frame {
  /** Lines the shortcuts always take: the most any row needs at this width, so the panel never moves with the selection. */
  actionRows?: number;
  actions: Action[];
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
  prompt: Prompt | null;
  /** Each row already drawn by tableView, to the width less the four-column gutter. */
  rows: string[];
  selected: number;
  /** The first row shown; the caller keeps it, so the view scrolls only when it has to. */
  top: number;
  /** A newer Branchkit to offer among the view's own keys. */
  update?: string | null;
  /** The terminal's width, for the panel's rules. */
  width: number;
}

const MOVE_HELP = [
  { key: "↑↓", label: "select" },
  { key: "ctrl+r", label: "reload" },
  { key: "?", label: "help" },
  { key: "q", label: "quit" },
];

/** The view's help, in place of the tree until a key is pressed. */
export function helpLines(color: boolean, width: number): string[] {
  const paint = painter(color);
  const keys: Array<[string, string]> = [
    ["↑↓  j k", "select a row"],
    ["PgUp PgDn", "move a page"],
    ["Home End", "the first and the last row"],
    ["ctrl+r", "reload: read the databases again"],
    ["v", "install a newer Branchkit, when there is one"],
    ["?", "this help"],
    ["q", "quit (ctrl+c also while an action runs)"],
  ];
  const notes = [
    "The keys next to ACTIONS act on the selected row. An action that loses data asks first: y confirms, any other key cancels.",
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

/** Under this many tree rows, the detail panel gives its room back and keeps only its title. */
const MIN_TREE_ROWS = 3;

const ACTIONS_LABEL = " ACTIONS  ";

/** The widest a drawn line may be: one short of the terminal, whose last column a line-clearing code can wipe. */
export const lineWidth = (width: number): number => Math.max(1, width - 1);

/** A row's shortcuts in the lines they take on a terminal `width` wide; always at least one line. */
export function foldActions<T extends { key: string; label: string }>(actions: T[], width: number): T[][] {
  const rows: T[][] = [[]];
  let used = ACTIONS_LABEL.length;
  for (const action of actions) {
    // `[k] label`, and two spaces before it when it is not the first on its line.
    const length = action.key.length + 3 + action.label.length;
    let row = rows[rows.length - 1];
    if (row.length > 0 && used + 2 + length > lineWidth(width)) {
      row = [];
      rows.push(row);
      used = ACTIONS_LABEL.length;
    }
    used += (row.length > 0 ? 2 : 0) + length;
    row.push(action);
  }
  return rows;
}

/** The header within `width`: first set closer, then whole facts go from the end, so nothing reads as a typo. */
function fitHeader(facts: string[], width: number, paint: Parameters<typeof headerLine>[1]): string {
  if (textWidth(facts.join("  ·  ")) <= width) {
    return headerLine(facts, paint);
  }
  let count = facts.length;
  while (count > 1 && textWidth(facts.slice(0, count).join(" · ")) > width) {
    count -= 1;
  }
  return count > 1 || textWidth(facts[0] ?? "") <= width
    ? headerLine(facts.slice(0, count), paint, " · ")
    : paint("bold", cut(facts[0] ?? "", width));
}

/**
 * Lines of a frame for a terminal `height` rows tall; returns the scroll offset that keeps the selection in view.
 * No line is wider than the terminal: a wrapped one would push the header off the top. The shortcuts, the
 * progress and the prompt fold onto further lines instead (all of each has to stay readable), the rest is cut.
 */
export function layoutFrame(frame: Frame, height: number): { lines: string[]; top: number } {
  const paint = painter(frame.color);
  const width = lineWidth(frame.width);
  const fold = (text: string): string[] => (textWidth(text) <= width ? [text] : wrap(text, width));
  const actionRows = foldActions(frame.actions, frame.width);
  const actions = Array.from({ length: Math.max(actionRows.length, frame.actionRows ?? 0) }, (_, index) => {
    const row = (actionRows[index] ?? []).map(
      (action) => `${keycap(action.key, frame.color, action.locked)} ${action.locked ? paint("dim", action.label) : action.label}`
    );
    const label = index === 0 ? ` ${paint("dim", "ACTIONS")}  ` : " ".repeat(ACTIONS_LABEL.length);
    return index === 0 && row.length === 0 ? `${label}${paint("dim", "none here")}` : row.length === 0 ? "" : `${label}${row.join("  ")}`;
  });
  // The view's own keys keep to one line: on a narrow terminal the ones the help page also lists go, never `q quit`.
  // The update goes last: it is offered again after every command.
  let moves = frame.update ? [...MOVE_HELP, { key: "v", label: `update to ${frame.update}` }] : MOVE_HELP;
  for (const dropped of ["ctrl+r", "↑↓", "v"]) {
    if (foldActions(moves, frame.width).length > 1) {
      moves = moves.filter((entry) => entry.key !== dropped);
    }
  }
  const move = moves.map(({ key, label }) => `${keycap(key, frame.color)} ${label}`).join("  ");
  // header, blank, columns, …rows…, rule, …panel…, rule, …actions…, move, blank, …status…
  // The status spot holds a line per running action, then the prompt or last outcome: it
  // grows upward while actions run in parallel and shrinks back when they finish.
  const status = [
    ...frame.busy.flatMap((line) => fold(line).map((part) => paint("cyan", part))),
    ...(frame.prompt ? promptLines(frame.prompt, paint, width) : []),
  ];
  if (status.length === 0) {
    status.push("");
  }
  const fixed = 7 + actions.length + status.length;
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
    ...actions,
    ` ${paint("dim", "MOVE   ")}  ${move}`,
    "",
    ...status,
  ];
  return { lines: lines.map((line) => clip(line, width)), top };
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
      const room = Math.max(1, width - textWidth(prompt.label) - 3);
      const typed = `${prompt.label}: ${fieldText(prompt.value, prompt.cursor ?? prompt.value.length, room + 1, paint)}`;
      const fits = textWidth(prompt.label) + 2 + Math.min(textWidth(prompt.value), room) + 3 + INPUT_HELP.length <= width;
      return fits ? [`${typed}  ${paint("dim", INPUT_HELP)}`] : [typed, paint("dim", INPUT_HELP)];
    }
    default: {
      return (textWidth(prompt.text) <= width ? [prompt.text] : wrap(prompt.text, width)).map((line) => paint(TONE[prompt.tone], line));
    }
  }
}
