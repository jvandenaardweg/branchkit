/**
 * `branchkit init` — the guided setup: work out the base database, env file and
 * variable, show them once, and save them for the repo (./settings). Every guess can
 * be changed before saving, missing pg tools are installed on the spot, and the first
 * snapshot is built so the first `new` is instant. Off a terminal (or with --json or
 * --yes) it takes the same values from flags and detection, and refuses what it can't use.
 */
import { resolve } from "node:path";

import { RefusalError } from "@branchkit/core/errors";
import { dbNameFromConnectionString } from "@branchkit/core/worktree-naming";

import { type Globals, type Io, progress } from "../../io";
import { plural } from "../../output/text";
import { readSettings, settingsPath } from "../../settings";
import { processTerminal, type Terminal } from "../../terminal";
import { movedText, summaryLines } from "./init-view";
import { type AgentSetup, offerAgentSetup, offerIgnore, offerMove } from "./offers";
import { Screen, withProgress } from "./screen";
import { Setup } from "./setup";
import { confirmSummary, fixTools } from "./steps";

/** `skipped`: left with q, nothing saved. `interrupted`: ctrl+c. */
export type InitOutcome = "interrupted" | "saved" | "skipped";

export interface InitOptions {
  /** commander's `--env-path`: the env file to write in each worktree. */
  envPath?: string;
  envKey?: string;
  /** Started by bare `branchkit`, which goes on without a setup when this one is skipped. */
  firstRun?: boolean;
  /** commander's `--no-snapshot`. */
  snapshot?: boolean;
}

/** What the offer to move the old lines came to: how many moved, and how many a yes could not move. */
export interface Moved {
  kept: number;
  moved: number;
  to: string;
}

/**
 * The guided setup; nothing is saved unless the outcome is `saved`.
 */
async function guidedInit(
  setup: Setup,
  opts: InitOptions,
  io: Io,
  terminal: Terminal
): Promise<{ agents: AgentSetup | null; built: boolean; ignoredIn: string | null; moved: Moved | null; outcome: InitOutcome }> {
  const screen = new Screen(terminal);
  let ignoredIn: string | null;
  let moved: Moved | null;
  let agents: AgentSetup;
  let toolsReady: boolean;
  terminal.enter();
  try {
    const outcome = await confirmSummary(setup, terminal, screen, Boolean(opts.firstRun));
    if (outcome !== "saved") {
      screen.keep();
      io.err(setup.hasSaved ? "nothing changed" : "nothing saved — run `branchkit init` to set this repo up");
      return { agents: null, built: false, ignoredIn: null, moved: null, outcome };
    }
    // The summary stays on screen with its answer, and where that went, in place of the question.
    const accepted = {
      ...(await setup.summary()),
      currentIn: setup.currentIn(),
      firstTime: !setup.hasSaved,
      leave: "",
      savedIn: setup.shownPath(),
    };
    setup.save();
    screen.draw(summaryLines(accepted, screen.color, screen.width));
    screen.keep();
    ignoredIn = await offerIgnore(setup, screen);
    moved = await offerMove(setup, screen);
    agents = await offerAgentSetup(setup, screen);
    toolsReady = await fixTools(setup, terminal, screen);
    screen.draw([""]);
  } finally {
    terminal.leave();
  }
  const built = toolsReady && opts.snapshot !== false && !setup.hasSnapshot();
  if (built) {
    await withProgress(terminal, "build the first snapshot", (onEvent) => setup.buildSnapshot(onEvent)).catch(snapshotFailed);
  }
  return { agents, built, ignoredIn, moved, outcome: "saved" };
}

function snapshotFailed(error: unknown): never {
  const reason = error instanceof Error ? error.message : String(error);
  throw new Error(`the setup is saved, but building the first snapshot failed: ${reason} — \`branchkit new\` tries it again`, {
    cause: error,
  });
}

/** `init` — set this repo up: guided on a terminal, from flags and detection otherwise. Tests inject the terminal. */
export async function runInit(globals: Globals, io: Io, opts: InitOptions = {}, injected?: Terminal): Promise<InitOutcome> {
  const setup = await Setup.open(globals, opts);
  let built = false;
  let ignoredIn: string | null = null;
  let agents: AgentSetup | null = null;
  let left: string | null = null;
  let moved: Moved | null = null;
  const guided = Boolean(io.interactive && !globals.json && !globals.yes);
  if (guided) {
    const done = await guidedInit(setup, opts, io, injected ?? processTerminal(io, { inline: true }));
    if (done.outcome !== "saved") {
      return done.outcome;
    }
    ({ agents, built, ignoredIn, moved } = done);
  } else {
    if (setup.draft.base === null) {
      throw new RefusalError("no base database found — pass --url postgres://user:password@localhost:5432/database");
    }
    const problem = setup.draft.base.problem ?? (await setup.envProblem());
    if (problem !== null) {
      throw new RefusalError(problem);
    }
    left = await setup.leftBy(setup.draft.base);
    setup.save();
    // Nobody to ask: the worktrees' files stay as they are, and this says so. A later run has no switch to offer the move for.
    const old = await setup.oldEnvLines();
    if (old.length > 0) {
      const { from, to } = movedText(old);
      io.err(
        `note: ${plural(old.length, "worktree")} still ${old.length === 1 ? "has its" : "have their"} database URL as ${from} — \`branchkit new\` there writes ${to}, and the old line is yours to remove`
      );
    }
    if (opts.snapshot !== false && !setup.hasSnapshot()) {
      const issue = setup.toolsIssue();
      if (issue) {
        io.err(`warning: no snapshot built — ${issue.message}`);
      } else {
        await setup.buildSnapshot(progress(io)).catch(snapshotFailed);
        built = true;
      }
    }
  }
  const result = {
    base: setup.draft.base?.name ?? null,
    envFile: setup.draft.envFile,
    envKey: setup.draft.envKey,
    file: setup.path,
    snapshotBuilt: built,
  };
  const lines = [
    // The guided setup has drawn where it was saved.
    ...(guided ? [] : [`Saved for this repo in ${setup.path}`]),
    ...(built ? [`Built the first snapshot, ${setup.snapshotName()}`] : []),
    ...(left
      ? [
          `Left behind, of ${dbNameFromConnectionString(setup.savedUrl ?? "")}: ${left}. They stay on the server, but Branchkit no longer lists them.`,
        ]
      : []),
    ...(agents?.skill ? [`Installed the agent skill, ${agents.skill}`] : []),
    ...(agents?.allowedIn ? [`Claude Code may run the safe branchkit commands without asking, by rules in ${agents.allowedIn}`] : []),
    ...(agents?.noteIn.length ? [`Added the database note to ${agents.noteIn.join(" and ")} — commit it to share it with your team`] : []),
    ...(ignoredIn ? [`Git now ignores ${setup.envFileShown()}, by a line in ${ignoredIn}`] : []),
    ...(moved && moved.moved > 0 ? [`Moved the database URL of ${plural(moved.moved, "worktree")} to ${moved.to}`] : []),
    ...(moved && moved.kept > 0 ? [`${plural(moved.kept, "worktree")} kept the old line: the new one could not be written there`] : []),
    "Next: run `branchkit new` in a worktree that needs its own database",
  ];
  io.out(globals.json ? JSON.stringify(result) : lines.join("\n"));
  return "saved";
}

/** Whether bare `branchkit` should start with the setup: nothing is saved, and neither --url nor --yes asks it to just go on. */
export async function needsInit(globals: Globals): Promise<boolean> {
  return !(globals.url || globals.yes) && readSettings(await settingsPath(resolve(globals.worktree ?? process.cwd()))) === null;
}
