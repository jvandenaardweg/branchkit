/**
 * What the CLI shows while something takes time. Everywhere the same: a spinner, what it does or how far it
 * is, and for how long, e.g. `⠼ table 12 of 64: orders  ·  38s`.
 */
import type { Io } from "../io";
import { cut, painter } from "./text-width";

const SPINNER = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];

/** How often a line that moves is drawn. */
export const FRAME_MS = 100;

function formatElapsed(ms: number): string {
  const seconds = Math.floor(ms / 1000);

  return seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m ${String(seconds % 60).padStart(2, "0")}s`;
}

/** `what` is empty when the line above says what is going on, and how far it is isn't known. */
export function loadingLine(what: string, startedAt: number, now: number): string {
  const spinner = SPINNER[Math.floor(now / FRAME_MS) % SPINNER.length];
  const elapsed = formatElapsed(now - startedAt);

  return `${spinner} ${what === "" ? elapsed : `${what}  ·  ${elapsed}`}`;
}

/** `work`, with a line that moves while it goes on and is gone after it. */
export async function moving<T>(io: Io, what: string, work: () => Promise<T>): Promise<T> {
  io.loading?.(() => what);

  try {
    return await work();
  } finally {
    io.loading?.(null);
  }
}

/** Print what is going on, with a moving line under it until `work` is over. */
export function whileLoading<T>(io: Io, what: string, work: () => Promise<T>): Promise<T> {
  io.err(what);

  return moving(io, "", work);
}

/** The moving line of a terminal. Anything else printed there goes through `print`, which takes the line away first. */
export function movingLine(
  terminal: { columns: number; write(text: string): unknown },
  color: boolean
): {
  print(write: () => void): void;
  show: NonNullable<Io["loading"]>;
} {
  let ticker: ReturnType<typeof setInterval> | undefined;

  const print = (write: () => void): void => {
    if (ticker !== undefined) {
      terminal.write("\r\u001B[K");
    }

    write();
  };

  return {
    print,
    show(what) {
      print(() => clearInterval(ticker));
      const startedAt = Date.now();

      ticker =
        what === null
          ? undefined
          : setInterval(() => {
              const text = cut(loadingLine(what(), startedAt, Date.now()), terminal.columns - 1);

              terminal.write(`\r${painter(color)("cyan", text)}\u001B[K`);
            }, FRAME_MS);
    },
  };
}
