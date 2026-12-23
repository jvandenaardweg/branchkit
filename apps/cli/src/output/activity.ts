/**
 * A running action, summed up from the events it reports: its steps, how far the current one is, and why it failed.
 */
import type { WorktreeOpEvent } from "@branchkit/core/pg-ports";

import { loadingLine } from "./loading";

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
