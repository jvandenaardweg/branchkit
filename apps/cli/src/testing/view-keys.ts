/** The interactive view as someone at a terminal uses it: the keys they press, and every frame it draws. */
import type { CliContext } from "../context";
import type { Key, Terminal } from "../terminal";
import { interact, type Updates } from "../view/view";

/** Whether a frame has a line of something that is still going on. */
export const isLoading = (frame: string | undefined): boolean => /[⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏] /u.test(frame ?? "");

/** A key, what happens elsewhere before the next one, or the row to go to. */
type Step = Key | ((frames: string[]) => unknown) | { row: string };
/** Pressed while something is still going on: any other key waits until nothing is. */
const EARLY = Symbol("early");
export const early = (keys: Key[]): Key[] => keys.map((pressed) => ({ ...pressed, [EARLY]: true }));

export interface Pressed {
  /** What went to the clipboard. */
  copied: string[];
  frames: string[];
  /** What was still running when the view was left. */
  running: Awaited<ReturnType<typeof interact>>;
}

/** Press `steps` in the view of `context`, and q when they run out. */
export async function press(
  context: CliContext,
  steps: Step[],
  { copy = "tool", opening, rows = 40, updates }: { copy?: "terminal" | "tool"; opening?: string; rows?: number; updates?: Updates } = {}
): Promise<Pressed> {
  const [copied, frames]: [string[], string[]] = [[], []];
  const nothingMoves = async (): Promise<void> => {
    while (isLoading(frames.at(-1))) {
      await new Promise((resolve) => {
        setTimeout(resolve, 10);
      });
    }
  };
  const selectedRow = (): string =>
    frames
      .at(-1)
      ?.split("\r\n")
      .find((line) => line.startsWith("❯")) ?? "";
  /** The key that brings the selection nearer to the row with `text`; null once it is there. */
  let last: string | null = null;
  const towards = (text: string): Key | null => {
    const selected = selectedRow();
    if (selected.includes(text)) {
      last = null;
      return null;
    }
    if (selected === last) {
      throw new Error(`no row with ${text} in:\n${frames.at(-1)}`);
    }
    const key = last === null ? "home" : "down";
    last = last === null ? "" : selected;
    return { name: key };
  };
  const terminal: Terminal = {
    color: false,
    columns: () => 140,
    copy: (text) => {
      copied.push(text);
      return Promise.resolve(copy);
    },
    enter: () => undefined,
    leave: () => undefined,
    readKey: async () => {
      for (;;) {
        const next = steps.shift() ?? { name: "q" };
        if (typeof next === "function") {
          await next(frames);
          continue;
        }
        if (!(EARLY in next)) {
          await nothingMoves();
        }
        if (!("row" in next)) {
          return next;
        }
        const key = towards(next.row);
        if (key !== null) {
          steps.unshift(next);
          return key;
        }
      }
    },
    rows: () => rows,
    write: (text) => frames.push(text),
  };
  return { copied, frames, running: await interact(context, terminal, opening, updates) };
}
