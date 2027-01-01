/**
 * How a command talks to its user: what it is given, and the ways to print, to ask and to say how far it is.
 */
import { resolve } from "node:path";

import type { OnEvent } from "@branchkit/core/pg-ports";

import type { RepoPlace } from "./context";
import { applyEvent, howFar, startActivity } from "./output/activity";
import { busy } from "./output/loading";
import { resultText } from "./output/result-text";
import { painter } from "./output/text-width";

export interface Io {
  /** Whether `out` is a terminal that wants colour. */
  color: boolean;
  /** The terminal's width; undefined when `out` is not a terminal. */
  columns?: number;
  /** Ask to pick one of `choices`, the cursor starting on `initial`; null when the user backed out. Only on a terminal. */
  choose?<T>(
    title: string,
    notes: string[],
    choices: Array<{ label: string; note?: string; value: T }>,
    initial?: number
  ): Promise<T | null>;
  /**
   * Ask a yes/no question ("Continue?" unless given, and "" when `prompt` is one itself); refuses (throws) when there is no terminal to ask on, and then names the
   * flags that say yes (`--yes` unless given). `enterIsYes`: only for what is easy to take back.
   */
  confirm(prompt: string, question?: string, flags?: string, enterIsYes?: boolean): Promise<boolean>;
  err(line: string): void;
  /** Whether both ends are a terminal a full-screen view can take over; bare `branchkit` prints the plain tree otherwise. */
  interactive?: boolean;
  out(line: string): void;
  /** Keep a moving line under what was printed last, with what this returns, until null takes it away. Only when all output goes to a terminal. */
  loading?(what: (() => string) | null): void;
  /** Where nothing can move: print what this returns every ten seconds, with how long it has been, until null ends that. */
  waiting?(what: (() => string) | null): void;
}

export interface Globals {
  allowRemote?: boolean;
  json?: boolean;
  /** The branch that `worktree` was given as. */
  named?: string;
  /** Where `worktree` is, for a command that looked that up already. */
  place?: RepoPlace;
  url?: string;
  worktree?: string;
  yes?: boolean;
}

/** The folder a command is about: `--worktree`, else the one it runs in. */
export const folderOf = ({ worktree }: { worktree?: string }): string => resolve(worktree ?? process.cwd());

/** For work that nobody has to hear about. */
export const silent: OnEvent = () => undefined;

/**
 * Progress on stderr: one line per step, on a terminal with a moving one under it and elsewhere with a line every ten
 * seconds, plus warnings — core's detail log lines stay quiet.
 */
export function progress(io: Io): OnEvent {
  const activity = startActivity("", 0);
  // A bar is for a line that is drawn over.
  const withBar = io.loading !== undefined;

  return (event) => {
    applyEvent(activity, event);

    if (event.type === "step:start") {
      io.err(`→ ${event.data}`);
      busy(io, () => howFar(activity, withBar));
    } else if (event.type === "step:done") {
      busy(io, null);
    } else if (event.type === "error" || event.data === activity.toolError || /^(?:warning|note):/.test(event.data)) {
      io.err(event.data);
    }
  };
}

/** Gate a destructive command: `--yes`, or an explicit yes on a terminal. `flags`: what to pass for a yes to just this. */
export async function confirmed(globals: Globals, io: Io, prompt: string, flags?: string): Promise<boolean> {
  if (globals.yes || (await io.confirm(prompt, undefined, flags))) {
    return true;
  }

  io.err("aborted");

  return false;
}

export function print(globals: Globals, io: Io, result: object, human: string): void {
  io.out(globals.json ? JSON.stringify(result) : resultText(human, painter(io.color)));
}
