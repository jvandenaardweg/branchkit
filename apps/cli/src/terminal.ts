/**
 * The terminal as the interactive view and `init` use it: keys that come in, and a screen that is taken over and given back.
 */
import { constants } from "node:os";
import { emitKeypressEvents } from "node:readline";

import { copyToClipboard } from "./clipboard";
import type { Io } from "./io";

/** What ends the process from outside. */
const KILLS = ["SIGINT", "SIGTERM", "SIGHUP"] as const;

/** One keypress, as node:readline reports it; `resize` is synthesized when the terminal changes size. */
export interface Key {
  ctrl?: boolean;
  name?: string;
  sequence?: string;
}

export interface Terminal {
  color: boolean;
  columns(): number;
  copy(text: string): Promise<"terminal" | "tool">;
  /** Take over the screen: alternate buffer, hidden cursor, raw keys. */
  enter(): void;
  /** Give the screen back exactly as it was. */
  leave(): void;
  readKey(): Promise<Key>;
  rows(): number;
  write(text: string): void;
}

/** `inline`: draw below the prompt and leave it in the scrollback, instead of taking over the screen. */
export function processTerminal(io: Io, { inline = false } = {}): Terminal {
  const { stdin, stdout } = process;
  const queue: Key[] = [];
  const waiters: Array<(key: Key) => void> = [];

  const push = (key: Key): void => {
    const waiter = waiters.shift();

    if (waiter) {
      waiter(key);
    } else {
      queue.push(key);
    }
  };

  const onKeypress = (_: string | undefined, key: Key): void => push(key);
  const onResize = (): void => push({ name: "resize" });

  // A crash must not leave the shell in raw mode on the alternate screen.
  const restore = (): void => {
    stdout.write(inline ? "\u001B[?25h" : "\u001B[?25h\u001B[?1049l");
  };

  /** How many listened for each signal before this did. Those leave the signal to this: see `sayWhenStopped`. */
  const before = new Map<string, number>();

  // Nor must a kill, which ends the process without its exit event. What came to wait for the signal after this decides
  // itself when to end: a promote first finishes.
  const onKill = (signal: NodeJS.Signals): void => {
    if (process.listenerCount(signal) === (before.get(signal) as number) + 1) {
      process.exit(128 + constants.signals[signal]);
    }
  };

  return {
    color: io.color,
    columns: () => stdout.columns || 80,
    copy: (text) => copyToClipboard(text, (sequence) => stdout.write(sequence)),
    enter() {
      emitKeypressEvents(stdin);
      stdin.setRawMode(true);
      stdin.on("keypress", onKeypress);
      stdout.on("resize", onResize);
      process.once("exit", restore);

      for (const signal of KILLS) {
        before.set(signal, process.listenerCount(signal));
        process.on(signal, onKill);
      }

      stdin.resume();
      stdout.write(inline ? "\u001B[?25l" : "\u001B[?1049h\u001B[?25l");
    },
    leave() {
      stdin.off("keypress", onKeypress);
      stdout.off("resize", onResize);
      process.off("exit", restore);

      for (const signal of KILLS) {
        process.off(signal, onKill);
      }

      stdin.setRawMode(false);
      stdin.pause();
      restore();
    },
    readKey: () => {
      const key = queue.shift();

      return key ? Promise.resolve(key) : new Promise((resolve) => waiters.push(resolve));
    },
    rows: () => stdout.rows || 24,
    write: (text) => stdout.write(text),
  };
}

export const isEnter = (key: Key): boolean => key.name === "return" || key.name === "enter";
export const isCancel = (key: Key): boolean => key.name === "escape" || (key.ctrl === true && key.name === "c");
