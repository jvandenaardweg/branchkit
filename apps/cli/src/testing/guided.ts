/** The guided setup as someone at a terminal goes through it: the keys they press, and the frames they get to see. */
import { clearGitCaches } from "@branchkit/node/git";

import { type InitOptions, type InitOutcome, runInit } from "../commands/init/init";
import type { Key, Terminal } from "../terminal";

export const key = (...names: string[]): Key[] => names.map((name) => ({ name, sequence: name.length === 1 ? name : undefined }));
export const type = (text: string): Key[] => [...text].map((sequence) => ({ name: sequence, sequence }));
/** Empties the line that is typed in. */
export const clear: Key = { ctrl: true, name: "u" };

export interface Guided {
  err: string[];
  frames: string[];
  out: string[];
  outcome: InitOutcome;
  saved: boolean;
}

/** Answer the guided setup with `keys`, and with ctrl+c when they run out. A function between them is what happens before the next one. */
export async function guided(
  keys: Array<Key | (() => unknown)>,
  globals: { allowRemote?: boolean; url?: string; worktree: string },
  opts: InitOptions = {}
): Promise<Guided> {
  const [err, frames, out]: [string[], string[], string[]] = [[], [], []];

  const terminal: Terminal = {
    color: false,
    columns: () => 140,
    copy: () => Promise.resolve("tool"),
    enter: () => undefined,
    leave: () => undefined,
    readKey: async () => {
      let next = keys.shift();

      for (; typeof next === "function"; next = keys.shift()) {
        await next();
      }

      return next ?? { ctrl: true, name: "c" };
    },
    rows: () => 40,
    write: (text) => frames.push(text),
  };

  const io = {
    color: false,
    confirm: () => Promise.resolve(false),
    err: (line: string) => err.push(line),
    interactive: true,
    out: (line: string) => out.push(line),
  };

  clearGitCaches();
  const outcome = await runInit({ json: false, yes: false, ...globals }, io, opts, terminal);

  return { err, frames, out, outcome, saved: outcome === "saved" };
}
