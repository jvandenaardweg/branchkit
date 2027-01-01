/**
 * What the CLI shows while something takes time. Everywhere the same: what it does or how far it is, and for how
 * long. On a terminal that is a line that moves, e.g. `⠼ table 12 of 64: orders  ·  38s`, elsewhere one that is
 * printed now and then.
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

/** How long a step goes on before a line says so, and again after that, where nothing can move. */
const WAITING_MS = 10_000;

/** `  table 12 of 64: orders  ·  20s`, under the line of its step. `what` is empty when how far it is isn't known. */
const waitingLine = (what: string, startedAt: number, now: number): string =>
  `  ${what === "" ? "still going" : what}  ·  ${formatElapsed(now - startedAt)}`;

/** What `Io.waiting` is where the lines go through `print`. */
export function waitingLines(print: (line: string) => void): NonNullable<Io["waiting"]> {
  let ticker: ReturnType<typeof setInterval> | undefined;

  return (what) => {
    clearInterval(ticker);
    const startedAt = Date.now();

    ticker = what === null ? undefined : setInterval(() => print(waitingLine(what(), startedAt, Date.now())), WAITING_MS);
  };
}

/** Shows `what` until null ends that: as a line that moves on a terminal, elsewhere as one that is printed now and then. */
export const busy = (io: Io, what: (() => string) | null): void => (io.loading ?? io.waiting)?.(what);

/** `work`, with a line for `what` while it goes on. */
export async function moving<T>(io: Io, what: string, work: () => Promise<T>): Promise<T> {
  busy(io, () => what);

  try {
    return await work();
  } finally {
    busy(io, null);
  }
}

/** Print what is going on, with a line under it for how long, until `work` is over. */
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
