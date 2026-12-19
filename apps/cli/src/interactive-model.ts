/**
 * The interactive tree's pure half: which actions a selected database offers, what a
 * destructive one asks before it runs, and how a frame is laid out. No I/O — the
 * terminal loop and the operations themselves live in ./interactive.
 */
import { styleText } from "node:util";

import type { WorktreeOpEvent } from "@branchkit/core/pg-ports";
import { migrationPillLabel } from "@branchkit/core/promote-presentation";

import type { ToolsIssue } from "./pg-tools";
import { formatAge, formatSize, snapshotSync, type TreeDb } from "./tree";

export type ActionId =
  | "backup"
  | "checkpoint"
  | "copy"
  | "drop"
  | "env"
  | "fork"
  | "install-tools"
  | "new"
  | "pin"
  | "refresh"
  | "reset"
  | "restore";

export interface Action {
  id: ActionId;
  key: string;
  label: string;
  /** Set while a running action holds a database this one would touch. */
  locked?: boolean;
}

/** Where the invoking worktree stands, which decides whether it can still get a database. */
export interface Scope {
  /** The database the invoking worktree works on; null on a detached HEAD. */
  currentDb: string | null;
  isPrimaryCheckout: boolean;
}

/** True when this worktree is a linked worktree whose database does not exist yet. */
export function canProvisionHere(dbs: TreeDb[], scope: Scope): boolean {
  return !scope.isPrimaryCheckout && scope.currentDb !== null && !dbs.some((db) => db.name === scope.currentDb);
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
  /** The env-file check for a branch row with a worktree; null otherwise. */
  env: EnvState | null;
  home: string;
  now: number;
  /** The row's connection string, shown in full (local dev databases); ignored for rows without one. */
  url: string;
}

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
  const tilde = (path: string): string =>
    path === input.home || path.startsWith(`${input.home}/`) ? `~${path.slice(input.home.length)}` : path;
  const age = db.at === null ? null : formatAge(db.at, input.now);
  const migrations = db.migrations && migrationPillLabel(db.migrations);
  const fields: Record<(typeof DETAIL_LABELS)[number], string | false | null | undefined> = {
    Checkpoints:
      db.role === "branch" &&
      (dbs
        .filter((other) => other.role === "checkpoint" && other.from === db.name)
        .map((other) => other.checkpoint)
        .join(", ") ||
        "none"),
    "Env file":
      input.env &&
      {
        elsewhere: `${input.env.file}  ✗ points at another database (e fixes it)`,
        here: `${input.env.file}  ✓ points here`,
        unset: `${input.env.file}  ✗ no ${input.env.key} yet (e writes it)`,
      }[input.env.state],
    Migrations: migrations && `${migrations.glyph} ${migrations.text}`,
    Origin: {
      backup: `copy of base${age ? ` · taken ${age}` : ""}`,
      base: "your dev database: the source of every clone",
      branch: `${db.from ? `cloned from ${db.from}` : "unknown"}${age ? ` · ${age}` : ""}`,
      checkpoint: `saved from ${db.parent === db.from ? db.from : `${db.from} (dropped)`}${age ? ` · ${age}` : ""}`,
      snapshot: ["copy of base, cloned by new", age && `refreshed ${age}`, snapshotSync(db)?.summary].filter(Boolean).join(" · "),
    }[db.role],
    Size: db.sizeBytes === null ? "not found" : formatSize(db.sizeBytes),
    URL: hasUrl(db) && input.url,
    Worktree: db.orphan ? "none: its worktree is gone (orphan)" : db.path && `${tilde(db.path)}${db.branch ? `  (${db.branch})` : ""}`,
  };
  const role = db.orphan ? "orphan branch" : db.role;
  return [
    { label: "", value: `${db.checkpoint ? `checkpoint "${db.checkpoint}"` : db.name}  ·  ${role}${db.pinned ? "  ·  pinned" : ""}` },
    ...DETAIL_LABELS.map((label) => ({ label, value: fields[label] || NO_VALUE })),
  ];
}

/** A checkpoint whose database was dropped hangs elsewhere and has nothing to roll back. */
const isLostCheckpoint = (db: TreeDb): boolean => db.role === "checkpoint" && db.parent !== db.from;

/** The actions the selected row offers, in footer order. `n` (this worktree's database) is offered on every row. */
export function actionsFor(db: TreeDb | undefined, dbs: TreeDb[], scope: Scope): Action[] {
  const here = canProvisionHere(dbs, scope);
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
        { id: "copy", key: "c", label: "copy URL" },
        live && { id: "env", key: "e", label: "write to env file" },
        { id: "checkpoint", key: "s", label: "save checkpoint" },
        here && db.name !== scope.currentDb && { id: "fork", key: "f", label: "fork into this worktree" },
        live && { id: "reset", key: "r", label: "reset" },
        { id: "pin", key: "p", label: db.pinned ? "unpin" : "pin" },
        { id: "drop", key: "d", label: "drop" }
      );
      break;
    }
    default:
      break;
  }
  if (here) {
    actions.push({ id: "new", key: "n", label: "new database here" });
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
  const checkpointsOf = (name: string): string[] =>
    dbs.filter((other) => other.role === "checkpoint" && other.from === name).map((other) => other.name);
  const here = scope.currentDb ?? "";
  switch (action) {
    case "backup":
      return [naming.baseDbName];
    case "refresh":
      return [naming.baseDbName, naming.snapshotDbName];
    case "restore":
      return db.role === "backup" ? [db.name, naming.baseDbName, naming.snapshotDbName] : [db.name, db.from ?? ""];
    case "reset":
      return [db.name, naming.snapshotDbName];
    case "new":
      return [here, naming.snapshotDbName];
    case "fork":
      return [db.name, here];
    case "drop":
      return [db.name, ...checkpointsOf(db.name)];
    case "checkpoint":
    case "pin":
      return [db.name];
    default:
      return [];
  }
}

/** The question a destructive action asks before it runs; null for the ones that need none. */
export function confirmationFor(action: ActionId, db: TreeDb, dbs: TreeDb[], baseDbName: string): string | null {
  switch (action) {
    case "drop": {
      if (db.role === "checkpoint") {
        return `Drop checkpoint "${db.checkpoint}" of ${db.from}?`;
      }
      if (db.role === "backup") {
        return `Drop backup ${db.name}? Its data is lost.`;
      }
      const checkpoints = dbs.filter((other) => other.role === "checkpoint" && other.from === db.name).length;
      const also = checkpoints === 0 ? "" : ` and its ${checkpoints === 1 ? "checkpoint" : `${checkpoints} checkpoints`}`;
      return `Drop ${db.name}${also}? Its data is lost.`;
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
  progress: { bytes: number; text: string; totalBytes: number | null } | null;
  startedAt: number;
  steps: Array<{ done: boolean; id: string; label: string }>;
  title: string;
  /** The latest `pg_dump: error: …`/`pg_restore: error: …` line: why a copy failed, which its exit code alone never says. */
  toolError: string | null;
  /** The latest warning core reported. */
  warning: string | null;
}

export function startActivity(title: string, now: number): Activity {
  return { progress: null, startedAt: now, steps: [], title, toolError: null, warning: null };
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
    default:
      if (event.data.startsWith("warning:")) {
        activity.warning = event.data;
        return true;
      }
      if (/^pg_(dump|restore): error: /.test(event.data)) {
        activity.toolError = event.data;
      }
      return false;
  }
}

const SPINNER = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];

export const spinnerFrame = (now: number): string => SPINNER[Math.floor(now / 100) % SPINNER.length];

const BAR_WIDTH = 20;

/** `████████░░░░░░░░░░░░`, never full before the copy is done (the total is an estimate). */
export function progressBar(bytes: number, totalBytes: number): string {
  const filled = Math.min(BAR_WIDTH - 1, Math.floor((bytes / totalBytes) * BAR_WIDTH));
  return `${"█".repeat(filled)}${"░".repeat(BAR_WIDTH - filled)}`;
}

function formatElapsed(ms: number): string {
  const seconds = Math.floor(ms / 1000);
  return seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m ${String(seconds % 60).padStart(2, "0")}s`;
}

/** At most this many running actions get a busy line each; the rest are counted on the last. */
export const MAX_BUSY_LINES = 4;

/** One running action's current step and progress, e.g. `⠼ running: refresh … 7% · 3s`. */
function busyLine(activity: Activity, now: number): string {
  const step = activity.steps.findLast((candidate) => !candidate.done)?.label ?? activity.title;
  const { progress } = activity;
  const copied = progress ? `  ${progress.totalBytes ? `${progressBar(progress.bytes, progress.totalBytes)} ` : ""}${progress.text}` : "";
  const warning = activity.warning ? `  ${activity.warning}` : "";
  return `${spinnerFrame(now)} running: ${step}${copied}  ·  ${formatElapsed(now - activity.startedAt)}${warning}`;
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
  return action === "refresh" || action === "backup";
}

/** The status line for installed pg tools that can't serve the server, with the install key when there is a fix. */
export function toolsIssueText(issue: ToolsIssue): string {
  const found = issue.installed.length > 0 ? `only ${issue.installed.join(", ")} installed` : "none installed";
  const fix = issue.install ? `press i to install them with Homebrew` : "install them, or set BRANCHKIT_PG_DIR";
  return `Postgres ${issue.serverMajor} client tools missing (${found}) — refresh and backup can't run. ${fix[0].toUpperCase()}${fix.slice(1)}.`;
}

/** A failed action's status line: the error, plus the pg tool's own reason when it gave one. */
export function failureText(error: unknown, activity: Activity): string {
  const message = error instanceof Error ? error.message : String(error);
  const reason = activity.toolError && /exited with code/.test(message) ? ` — ${activity.toolError}` : "";
  // pg_restore 17+ writes `SET transaction_timeout`, which older servers reject: only
  // client tools of the server's own major (or one matching it more closely) avoid it.
  const hint = /transaction_timeout/.test(activity.toolError ?? "")
    ? " (pg tools newer than the server: install client tools of its major, e.g. Homebrew postgresql@<major>)"
    : "";
  return `error: ${message}${reason}${hint}`;
}

/** What the footer shows under the tree. */
export type Prompt =
  | { kind: "confirm"; question: string }
  | { kind: "input"; label: string; value: string }
  | { kind: "status"; text: string; tone: "error" | "info" | "ok" };

export interface Frame {
  actions: Action[];
  color: boolean;
  /** A line per action running in the background (see busyLines); empty when none is. */
  busy: string[];
  /** The row of the worktree you are in (marked ⌂); -1 when it has none. */
  here: number;
  /** The column titles above the rows. */
  columns: string;
  /** The selected row's detail panel, from detailLines — also while actions run: their progress has the busy line. */
  details: Array<{ label: string; value: string }>;
  header: string;
  prompt: Prompt | null;
  /** Each row already drawn by tableView, to the width less the four-column gutter. */
  rows: string[];
  selected: number;
  /** The first row shown; the caller keeps it, so the view scrolls only when it has to. */
  top: number;
  /** The terminal's width, for the panel's rules. */
  width: number;
}

const MOVE_HELP: Array<[string, string]> = [
  ["↑↓", "select"],
  ["q", "quit"],
];

/** Lines of a frame for a terminal `height` rows tall; returns the scroll offset that keeps the selection in view. */
export function layoutFrame(frame: Frame, height: number): { lines: string[]; top: number } {
  const paint = (style: Parameters<typeof styleText>[0], text: string): string =>
    frame.color && text !== "" ? styleText(style, text, { validateStream: false }) : text;
  // header, blank, columns, …rows…, rule, …panel…, rule, actions, move, blank, …status…
  // The status spot holds a line per running action, then the prompt or last outcome: it
  // grows upward while actions run in parallel and shrinks back when they finish.
  const status = [...frame.busy.map((line) => paint("cyan", line)), ...(frame.prompt ? [promptLine(frame.prompt, paint)] : [])];
  if (status.length === 0) {
    status.push("");
  }
  const room = Math.max(1, height - 8 - status.length - DETAIL_HEIGHT);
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
  const more = frame.rows.length > room ? paint("dim", `  (${frame.selected + 1}/${frame.rows.length})`) : "";
  // A key reads as a keycap (reverse video), its label as plain text; without colour, `[c]`.
  const keycap = (key: string, locked = false): string => (frame.color ? paint(locked ? "dim" : "inverse", ` ${key} `) : `[${key}]`);
  const actions = frame.actions
    .map((action) => `${keycap(action.key, action.locked)} ${action.locked ? paint("dim", action.label) : action.label}`)
    .join("  ");
  const move = MOVE_HELP.map(([key, label]) => `${keycap(key)} ${label}`).join("  ");
  const rule = paint("dim", "─".repeat(Math.max(1, frame.width)));
  const labelWidth = Math.max(0, ...frame.details.map((detail) => detail.label.length));
  const panel = [
    ...frame.details.map(({ label, value }) =>
      label === ""
        ? ` ${paint("bold", value)}`
        : ` ${paint("dim", label.padEnd(labelWidth))}  ${value === NO_VALUE ? paint("dim", value) : value}`
    ),
    ...Array.from({ length: Math.max(0, DETAIL_HEIGHT - frame.details.length) }, () => ""),
  ];
  return {
    lines: [
      frame.header + more,
      "",
      `    ${frame.columns}`,
      ...visible,
      rule,
      ...panel,
      rule,
      ` ${paint("dim", "ACTIONS")}  ${actions === "" ? paint("dim", "none here") : actions}`,
      ` ${paint("dim", "MOVE   ")}  ${move}`,
      "",
      ...status,
    ],
    top,
  };
}

function promptLine(prompt: Prompt | null, paint: (style: Parameters<typeof styleText>[0], text: string) => string): string {
  switch (prompt?.kind) {
    case "confirm":
      return `${paint("yellow", prompt.question)} ${paint("bold", "[y/N]")}`;
    case "input":
      return `${prompt.label}: ${prompt.value}${paint("inverse", " ")}  ${paint("dim", "enter save  ctrl+u clear  esc cancel")}`;
    case "status":
      return paint(prompt.tone === "error" ? "red" : prompt.tone === "ok" ? "green" : "dim", prompt.text);
    default:
      return "";
  }
}
