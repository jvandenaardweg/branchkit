/**
 * CLI presentation: color handling, the error → exit-code contract, the
 * destructive-op confirmation prompt, and the event renderer that turns core's
 * WorktreeOpEvent stream into a live checklist (TTY) or plain lines (piped).
 *
 * Everything here writes to stderr — stdout is reserved for command output
 * (Claude Code's WorktreeCreate hook reads the worktree path from stdout, and
 * --json consumers parse it).
 */
import { createInterface } from "node:readline/promises";

import { isRefusalError, RefusalError } from "@branchkit/core/errors";
import type { OnEvent } from "@branchkit/core/pg-ports";
import { createColors } from "picocolors";

/**
 * Exit-code contract: 0 success, 1 operation failed, 2 usage/guard refusal.
 * Refusals — core's guards and the CLI's own (missing --yes off a TTY, absent
 * pg tools) — are typed {@link RefusalError}s; the mapping never depends on
 * message text.
 */
/** An unknown thrown value's message (non-Error throws are stringified). */
export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function exitCodeForError(error: unknown): 1 | 2 {
  return isRefusalError(error) ? 2 : 1;
}

/** Process-boundary IO, injectable so tests capture output and force TTY modes. */
export interface CliIo {
  colorEnabled: boolean;
  isTTY: boolean;
  /** Terminal width in columns, read live (resizes), or undefined when unknown. */
  columns(): number | undefined;
  /** Raw stderr write (renderer needs \r redraws — no implicit newline). */
  writeErr(text: string): void;
  /** One stdout line (command output / JSON). */
  writeOut(line: string): void;
}

export function defaultIo(): CliIo {
  const isTTY = Boolean(process.stderr.isTTY);

  return {
    colorEnabled: isTTY && !process.env.NO_COLOR,
    columns: () => process.stderr.columns,
    isTTY,
    writeErr: (text) => process.stderr.write(text),
    writeOut: (line) => process.stdout.write(`${line}\n`),
  };
}

/**
 * TTY yes/no gate for destructive commands. `yes` (the --yes flag) skips it;
 * a non-interactive stdin without --yes is a refusal (exit 2), so hooks and CI
 * can never hang on a hidden prompt. Returns false when the user declines.
 */
export async function confirmDestructive(prompt: string, yes: boolean): Promise<boolean> {
  if (yes) {
    return true;
  }

  if (!process.stdin.isTTY) {
    throw new RefusalError("refusing to proceed without confirmation in a non-interactive shell — pass --yes", { code: "NEEDS_YES" });
  }

  const rl = createInterface({ input: process.stdin, output: process.stderr });

  try {
    const answer = await rl.question(`${prompt} Continue? [y/N] `);

    return /^y(es)?$/i.test(answer.trim());
  } finally {
    rl.close();
  }
}

const SPINNER_FRAMES = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];
const CLEAR_LINE = "\r\u001B[2K";

export interface EventRenderer {
  /** Mark the run finished: stop the spinner and settle a dangling active step. */
  finish(ok: boolean): void;
  onEvent: OnEvent;
}

/**
 * Render core's event stream. On a TTY the checklist reveals itself: completed
 * steps print as ✓ lines, the active step animates on the last line (spinner +
 * byte progress), detail logs scroll above it dimmed. Piped, every step prints
 * one plain `==> label` line and progress is decimated — no cursor control ever
 * reaches a log file.
 */
export function createEventRenderer(io: CliIo, opts: { spinnerIntervalMs?: number } = {}): EventRenderer {
  const c = createColors(io.colorEnabled);
  let active: string | null = null;
  let progress: string | null = null;
  let frame = 0;
  let timer: ReturnType<typeof setInterval> | null = null;
  let lastDecile = -1;
  let unknownTotalTicks = 0;

  const redraw = (): void => {
    if (active === null) {
      return;
    }

    // Clamp to the terminal width: a soft-wrapped line can't be cleared by
    // \r + erase-line, so every redraw would leave a stacked copy behind.
    // The label truncates first — progress is the live part worth keeping.
    const budget = (io.columns() ?? Number.POSITIVE_INFINITY) - 5; // "◆ " + " " + spinner + last cell
    let label = active;
    let prog = progress ? ` ${progress}` : "";

    if (label.length + prog.length > budget) {
      label = `${label.slice(0, Math.max(0, budget - prog.length - 1))}…`;

      if (label.length + prog.length > budget) {
        prog = ""; // pathologically narrow: the label ellipsis wins
      }
    }

    const spinner = c.cyan(SPINNER_FRAMES[frame % SPINNER_FRAMES.length]);

    io.writeErr(`${CLEAR_LINE}${c.cyan("◆")} ${label} ${spinner}${prog ? c.dim(prog) : ""}`);
  };

  const stopTimer = (): void => {
    if (timer === null) {
      return;
    }

    clearInterval(timer);
    timer = null;
  };

  /** Print a full line without corrupting the active spinner line. */
  const printLine = (line: string): void => {
    if (io.isTTY && active !== null) {
      io.writeErr(`${CLEAR_LINE}${line}\n`);
      redraw();
    } else {
      io.writeErr(`${line}\n`);
    }
  };

  const onEvent: OnEvent = (event) => {
    switch (event.type) {
      case "step:start": {
        if (io.isTTY) {
          active = event.data;
          progress = null;

          if (timer === null) {
            timer = setInterval(() => {
              frame += 1;
              redraw();
            }, opts.spinnerIntervalMs ?? 120);

            // Never hold the process open for a spinner (interval cleared on finish anyway).
            timer.unref();
          }

          redraw();
        } else {
          io.writeErr(`==> ${event.data}\n`);
        }

        lastDecile = -1;
        unknownTotalTicks = 0;

        return;
      }
      case "step:done": {
        if (io.isTTY) {
          io.writeErr(`${CLEAR_LINE}${c.green("✓")} ${event.data}\n`);
          active = null;
          progress = null;
        }

        return;
      }
      case "progress": {
        if (io.isTTY) {
          progress = event.data;
          redraw();

          return;
        }

        // Piped: decimate. With a total, one line per 10%; without, one line
        // every 30 events (~15s at the runner's default 500ms throttle).
        if (event.totalBytes) {
          const decile = Math.floor(((event.bytes ?? 0) / event.totalBytes) * 10);

          if (decile > lastDecile) {
            lastDecile = decile;
            io.writeErr(`${event.data}\n`);
          }
        } else {
          unknownTotalTicks += 1;

          if (unknownTotalTicks % 30 === 1) {
            io.writeErr(`${event.data}\n`);
          }
        }

        return;
      }
      case "error": {
        printLine(c.red(`error: ${event.data}`));

        return;
      }
      default: {
        // start/log/exit: dim detail lines beneath the checklist.
        printLine(c.dim(event.data));
      }
    }
  };

  return {
    finish(ok: boolean): void {
      stopTimer();

      if (!io.isTTY || active === null) {
        return;
      }

      io.writeErr(`${CLEAR_LINE}${ok ? c.green("✓") : c.red("✗")} ${active}\n`);
      active = null;
    },
    onEvent,
  };
}
