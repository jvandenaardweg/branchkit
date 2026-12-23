/**
 * Bare `branchkit` on a terminal: the `tree` overview as a full-screen view you move
 * through and act on — compare a branch's database with the base, copy a connection string, write it into its
 * worktree's env file, fork, checkpoint, reset, restore, promote, pin and drop. Every action is
 * the same @branchkit/core operation the plain verbs run; this module only routes
 * keys to them and redraws. Layout and the action table are pure, in ./interactive-model.
 */
import { spawn } from "node:child_process";
import { constants, homedir } from "node:os";
import { join } from "node:path";
import { emitKeypressEvents } from "node:readline";

import { tableKey } from "@branchkit/core/data-diff";
import type { InjectionSettings } from "@branchkit/core/env-injection";
import { RefusalError } from "@branchkit/core/errors";
import type { OnEvent } from "@branchkit/core/pg-ports";
import { listDifferingRows, readRow } from "@branchkit/core/table-rows";
import { type NamingConfig, slugifyCheckpointName } from "@branchkit/core/worktree-naming";
import {
  backupBase,
  dropBackupDb,
  dropCheckpoint,
  forkWorktreeDb,
  promoteWorktreeDb,
  refreshSnapshot,
  restoreBackupDb,
  restoreCheckpoint,
  saveCheckpoint,
  setWorktreeDbProtected,
} from "@branchkit/core/worktree-ops";
import { resolveWorktreeDb } from "@branchkit/node/worktree-link";

import { copyToClipboard } from "./clipboard";
import {
  assertEnvWritable,
  dropBranch,
  type Globals,
  type Io,
  type LoadedTree,
  loadTree,
  planPromote,
  promoteRequest,
  provisionAt,
  pointWorktreeAt,
  shareBaseAt,
} from "./commands";
import { buildContext, type CliContext } from "./context";
import { compareWithBase } from "./diff";
import { lostDataLine, overviewLines } from "./diff-lines";
import { diffKey, diffPage, type DiffView, openDiff } from "./diff-view";
import { envSpot, familyOf, readEnvValue, type RedirectResult, spotDatabase } from "./env-refs";
import {
  type Action,
  type Activity,
  actionsFor,
  applyEvent,
  canProvisionHere,
  confirmationFor,
  defaultCheckpointName,
  detailLines,
  editField,
  emptyHint,
  type EnvState,
  type Field,
  failureText,
  foldActions,
  helpLines,
  howFar,
  layoutFrame,
  lineWidth,
  needsPgTools,
  type PromoteView,
  type Prompt,
  promoteLines,
  busyLines,
  startActivity,
  toolsIssueText,
  touchedBy,
  updateLines,
} from "./interactive-model";
import { FRAME_MS, loadingLine, whileLoading } from "./loading";
import type { ToolsIssue } from "./pg-tools";
import { painter } from "./text-width";
import { rowLabel, tableView, tilde, type TreeDb } from "./tree";
import { availableUpdate, fetchLatest, installRelease, plainNotes, type Release } from "./update";
import { VERSION } from "./version";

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
  const onKeypress = (sequence: string | undefined, key: Key | undefined): void => push({ ...key, sequence: key?.sequence ?? sequence });
  const onResize = (): void => push({ name: "resize" });
  // A crash must not leave the shell in raw mode on the alternate screen.
  const restore = (): void => {
    stdout.write(inline ? "\u001B[?25h" : "\u001B[?25h\u001B[?1049l");
  };
  // Nor must a kill, which ends the process without its exit event.
  const onKill = (signal: NodeJS.Signals): void => process.exit(128 + constants.signals[signal]);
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
      process.on("SIGTERM", onKill).on("SIGHUP", onKill);
      stdin.resume();
      stdout.write(inline ? "\u001B[?25l" : "\u001B[?1049h\u001B[?25l");
    },
    leave() {
      stdin.off("keypress", onKeypress);
      stdout.off("resize", onResize);
      process.off("exit", restore);
      process.off("SIGTERM", onKill).off("SIGHUP", onKill);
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

/** Whether the env file `e` would write (the one `new` writes) leads to `database`, whatever way its URL is written. */
export function envState(
  injection: InjectionSettings,
  worktreePath: string,
  database: string,
  url: string,
  naming: NamingConfig
): EnvState {
  const spot = envSpot(worktreePath, injection);
  const value = readEnvValue(join(worktreePath, spot.file), spot.key);
  if (value === null) {
    return { ...spot, state: "unset" };
  }
  // A URL that names its host in a parameter is judged by nothing but being the same.
  const here = value === url || spotDatabase(worktreePath, spot, familyOf(url, naming)) === database;
  return { ...spot, state: here ? "here" : "elsewhere" };
}

// Not Esc: it backs out of a question, and one press too many must not close the view.
const isQuit = (key: Key): boolean => key.name === "q" || (key.ctrl === true && key.name === "c");

export const isEnter = (key: Key): boolean => key.name === "return" || key.name === "enter";
export const isCancel = (key: Key): boolean => key.name === "escape" || (key.ctrl === true && key.name === "c");

/** Run one action against the selected database; returns the line to show when it succeeds. */
async function execute(
  action: Action,
  db: TreeDb,
  context: CliContext,
  tree: LoadedTree,
  terminal: Terminal,
  input: string
): Promise<string> {
  const { ctx } = context;
  const home = homedir();
  const envNote = (file: string | null): string => (file ? ` — ${context.injection.key} written to ${tilde(file, home)}` : "");
  const leftNote = ({ left }: RedirectResult): string =>
    left.length === 0 ? "" : ` — ${left.map((entry) => entry.key).join(", ")} could not be changed: start the app with \`branchkit run\``;
  /** The worktree at `path` can have switched branches since the tree was read: `expected` is then another branch's database. */
  const assertStillOn = async (path: string, expected: string): Promise<void> => {
    const { identity, match } = await resolveWorktreeDb({ connector: ctx.connector, naming: context.naming, worktreePath: path });
    if (match.dbName !== expected || (identity.isPrimary && identity.token === null)) {
      throw new RefusalError(`${tilde(path, home)} is on another branch now — nothing done, ctrl+r reloads the tree`);
    }
  };
  // A worktree's row is no database: what it copies or writes is the base it shares.
  const worksOn = db.role === "worktree" ? context.naming.baseDbName : db.name;
  switch (action.id) {
    case "copy": {
      const how = await terminal.copy(context.connectionStringForDb(worksOn));
      return `copied the connection string of ${worksOn}${how === "terminal" ? " (through the terminal)" : ""}`;
    }
    case "env": {
      if (db.role === "branch") {
        await assertStillOn(db.path ?? "", db.name);
      }
      const result = await pointWorktreeAt(context, worksOn, db.path ?? "");
      return result.envFile ? `wrote ${context.injection.key} to ${tilde(result.envFile, home)}${leftNote(result)}` : "nothing written";
    }
    case "use-base": {
      const kept = leftNote(await shareBaseAt(context, db.path ?? ""));
      return `${rowLabel(db)} now uses the shared ${context.naming.baseDbName}${kept}`;
    }
    case "new":
    case "fork": {
      if (db.role === "worktree") {
        const { match } = await resolveWorktreeDb({ connector: ctx.connector, naming: context.naming, worktreePath: db.path ?? "" });
        const result = await provisionAt(context, match.dbName, db.path ?? "", false);
        return `${result.name} ready${envNote(result.envFile)}${leftNote(result)}`;
      }
      const dbName = tree.currentDb ?? "";
      await assertStillOn(context.worktreePath, dbName);
      if (action.id === "fork") {
        assertEnvWritable(context, context.worktreePath);
        await forkWorktreeDb(ctx, db.name, dbName);
      }
      const result = await provisionAt(context, dbName, context.worktreePath, false);
      return `${result.name} ready${envNote(result.envFile)}${leftNote(result)}`;
    }
    case "checkpoint": {
      await saveCheckpoint(ctx, db.name, input);
      return `saved checkpoint "${slugifyCheckpointName(input)}" of ${db.name}`;
    }
    case "reset": {
      await assertStillOn(db.path ?? "", db.name);
      const result = await provisionAt(context, db.name, db.path ?? "", true);
      return `${result.name} reset${envNote(result.envFile)}${leftNote(result)}`;
    }
    case "promote": {
      await assertStillOn(db.path ?? "", db.name);
      const backup = await promoteWorktreeDb(ctx, await promoteRequest(context, db.name, db.path ?? ""));
      return `promoted ${db.name} into ${context.naming.baseDbName}${backup === null ? "" : ` — the old one is kept as ${backup}`}`;
    }
    case "restore":
      if (db.role === "backup") {
        await restoreBackupDb(ctx, db.name, context.mainWorktreeRoot);
        return `restored ${db.name} over ${context.naming.baseDbName}`;
      }
      await restoreCheckpoint(ctx, db.from ?? "", db.checkpoint ?? "");
      return `rolled ${db.from} back to checkpoint "${db.checkpoint}"`;
    case "refresh":
      await refreshSnapshot(ctx);
      return `refreshed ${db.name} from ${context.naming.baseDbName}`;
    case "backup":
      return `backed up to ${await backupBase(ctx)}`;
    case "pin":
      await setWorktreeDbProtected(ctx.connector, context.naming, db.name, !db.pinned);
      return `${db.pinned ? "unpinned" : "pinned"} ${db.name}`;
    case "drop":
      if (db.role === "backup") {
        await dropBackupDb(ctx, db.name);
      } else if (db.role === "checkpoint") {
        await dropCheckpoint(ctx, db.from ?? "", db.checkpoint ?? "");
      } else {
        await dropBranch(context, db.name);
      }
      return `dropped ${db.checkpoint ? `checkpoint "${db.checkpoint}"` : db.name}`;
    default:
      return "";
  }
}

/** Run `command` (a Homebrew install) through the shell, its latest output line as progress. */
export function runInstall(command: string, onEvent: OnEvent): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn("sh", ["-c", command], { stdio: ["ignore", "pipe", "pipe"] });
    const onData = (chunk: Buffer): void => {
      const line = chunk
        .toString("utf8")
        .split(/\r?\n/)
        .findLast((text) => text.trim() !== "");
      if (line) {
        onEvent({ data: line.trim().slice(0, 80), type: "progress" });
      }
    };
    child.stdout.on("data", onData);
    child.stderr.on("data", onData);
    child.on("error", reject);
    child.on("close", (code) => {
      if (code === 0) {
        resolve();
      } else {
        reject(new Error(`${command} exited with code ${code}`));
      }
    });
  });
}

/** How many rows of each kind the comparison page lists per table. */
const DIFF_ROWS = 500;

/** An action running in the background. */
interface Job {
  activity: Activity;
  /** Settles once the action and what follows it are over; never rejects. */
  done: Promise<void>;
  touched: Set<string>;
  /** Works through pg_dump/pg_restore or Homebrew: long, and leaves nothing half made in the tree when it is cut short. Not a promote: base and snapshot would no longer match. */
  usesTools: boolean;
}

/** How the view finds and installs a newer Branchkit; replaced in tests. */
export interface Updates {
  available(): Promise<Release | null>;
  install(release: Release): Promise<string[]>;
  latest(): Promise<Release>;
}

const UPDATES: Updates = { available: () => availableUpdate(), install: (release) => installRelease(release), latest: () => fetchLatest() };

/** The interactive loop over an open context; returns when the user quits, with the actions still running. Exported for tests. */
export async function interact(context: CliContext, terminal: Terminal, opening?: string, updates: Updates = UPDATES): Promise<Job[]> {
  let tree = await loadTree(context);
  let rows: TreeDb[] = [];
  let selected = 0;
  // A worktree without a database starts on its own row, where n and u are. Right after the setup in the
  // primary checkout, the first worktree still to choose is the next step.
  const next = opening === undefined ? undefined : tree.databases.find((db) => db.role === "worktree" && !db.usesBase);
  let selectedName: string | null = tree.databases.find((db) => db.current && db.role === "worktree")?.name ?? next?.name ?? tree.currentDb;
  let top = 0;
  const jobs: Job[] = [];
  let ticker: ReturnType<typeof setInterval> | undefined;
  // Through the tree, which a reload replaces.
  const scope = {
    get currentDb() {
      return tree.currentDb;
    },
  };
  let closed = false;
  // Checked up front: tools that can't serve this server would only fail at the end of a long copy.
  let toolsIssue: ToolsIssue | null = context.toolsIssue();
  let prompt: Prompt | null = toolsIssue
    ? { kind: "status", text: toolsIssueText(toolsIssue), tone: "error" }
    : opening === undefined
      ? canProvisionHere(tree.databases, scope) && !tree.databases.some((db) => db.current && db.usesBase)
        ? {
            kind: "status",
            text: "This worktree has no database yet — press n to create it, u to use the shared base, or f on a branch to fork it.",
            tone: "info",
          }
        : null
      : { kind: "status", text: opening, tone: "ok" };

  /** The selected row's actions, each locked while a running job holds a database it would touch. */
  const actionsAt = (db: TreeDb | undefined): Action[] => [
    ...actionsFor(db, tree.databases, scope).map((action) => {
      const touched = db ? touchedBy(action.id, db, tree.databases, scope, context.naming) : [];
      return { ...action, locked: touched.some((name) => jobs.some((job) => job.touched.has(name))) };
    }),
    // On every row while the server's client tools are missing: it isn't about the selected database.
    ...(toolsIssue?.install ? [{ id: "install-tools" as const, key: "i", label: `install pg ${toolsIssue.serverMajor} tools` }] : []),
  ];

  /** A page in place of the tree, until a key closes it. */
  let page: (() => string[]) | null = null;
  let update: string | null = null;

  let loads = 0;
  let landed = 0;
  /** Read the tree again. Two reads can overlap: an older one that ends last is dropped. */
  const reload = async (): Promise<void> => {
    loads += 1;
    const load = loads;
    const loaded = await loadTree(context);
    if (load > landed) {
      landed = load;
      tree = loaded;
    }
  };

  const draw = (): void => {
    if (closed) {
      // An action that outlives the view: the screen is the shell's again.
      return;
    }
    // A running action redraws on its own: the page stays up until a key closes it.
    if (page) {
      const lines = page().slice(0, terminal.rows());
      terminal.write(`\u001B[H${lines.map((line) => `${line}\u001B[K`).join("\r\n")}\u001B[J`);
      return;
    }
    const now = Date.now();
    const view = tableView(tree.databases, {
      color: terminal.color,
      // The gutter takes four columns, and the last one stays free (see layoutFrame).
      columns: terminal.columns() - 5,
      home: homedir(),
      naming: context.naming,
      now,
      project: tree.project,
      server: tree.server,
      startCopies: tree.startCopies,
    });
    rows = view.rows.map((row) => row.db);
    const named = rows.findIndex((db) => db.name === selectedName);
    selected = named === -1 ? Math.min(selected, rows.length - 1) : named;
    selectedName = rows[selected]?.name ?? null;
    const db = rows[selected];
    // A worktree's row shows the base it shares, and nothing while it has not chosen.
    const worksOn = db?.role === "worktree" ? (db.usesBase ? context.naming.baseDbName : null) : (db?.name ?? null);
    const url = worksOn === null ? "" : context.connectionStringForDb(worksOn);
    const hasEnv = db !== undefined && db.path !== null && (db.role === "worktree" ? db.usesBase : db.role === "branch" && !db.orphan);
    const layout = layoutFrame(
      {
        // As many lines as the row with the most shortcuts needs, so moving the selection never moves the panel.
        actionRows: Math.max(1, ...rows.map((row) => foldActions(actionsAt(row), terminal.columns()).length)),
        actions: actionsAt(db),
        busy: busyLines(
          jobs.map((candidate) => candidate.activity),
          now
        ),
        color: terminal.color,
        details: detailLines(db, tree.databases, {
          env: hasEnv ? envState(context.injection, db.path ?? "", worksOn ?? "", url, context.naming) : null,
          home: homedir(),
          now,
          url,
        }),
        columns: view.columns,
        empty: emptyHint(tree.databases),
        header: view.facts,
        prompt,
        rows: view.rows.map((row) => row.text),
        here: rows.findIndex((row) => row.current),
        selected,
        top,
        update,
        width: terminal.columns(),
      },
      terminal.rows()
    );
    top = layout.top;
    terminal.write(`\u001B[H${layout.lines.map((line) => `${line}\u001B[K`).join("\r\n")}\u001B[J`);
  };

  const ask = async (question: string): Promise<boolean> => {
    prompt = { kind: "confirm", question };
    let key: Key;
    do {
      draw();
      key = await terminal.readKey();
      // Resizing the terminal is no answer.
    } while (key.name === "resize");
    return key.name === "y";
  };

  const askText = async (label: string, initial = ""): Promise<string | null> => {
    let field: Field = { cursor: initial.length, value: initial };
    for (;;) {
      prompt = { kind: "input", label, ...field };
      draw();
      const key = await terminal.readKey();
      if (isEnter(key)) {
        return field.value.trim() === "" ? null : field.value.trim();
      }
      if (isCancel(key)) {
        return null;
      }
      field = editField(field, key);
    }
  };

  /** A finished job's outcome, unless a question is up: that keeps the footer until it is answered. */
  const report = (outcome: Prompt): void => {
    if (prompt?.kind !== "confirm" && prompt?.kind !== "input") {
      prompt = outcome;
    }
  };

  let loading = 0;
  /**
   * Keep the lines that say what is loading moving until `work` is over: also while that reports nothing. Or
   * until `signal` gives it up, as Postgres can take long to come to an end then.
   */
  const moving = async <T>(work: Promise<T>, signal?: AbortSignal): Promise<T> => {
    loading += 1;
    ticker ??= setInterval(draw, FRAME_MS);
    const givenUp = new Promise<never>((_, reject) => {
      signal?.addEventListener("abort", () => reject(signal.reason));
    });
    try {
      return await Promise.race([work, givenUp]);
    } finally {
      loading -= 1;
      if (loading === 0) {
        clearInterval(ticker);
        ticker = undefined;
      }
    }
  };

  /** The context with an event sink of its own, so concurrent actions never mix up each other's steps. */
  const reportingTo = (activity: Activity): CliContext => ({
    ...context,
    ctx: { ...context.ctx, onEvent: (event) => applyEvent(activity, event) },
  });

  /** Run work in the background: the loop keeps taking keys while it works. */
  const background = (
    title: string,
    holds: { touched: string[]; usesTools: boolean },
    work: (own: CliContext) => Promise<string>,
    after: () => Promise<void>
  ): void => {
    const job: Job = {
      activity: startActivity(title, Date.now()),
      done: Promise.resolve(),
      touched: new Set(holds.touched),
      usesTools: holds.usesTools,
    };
    jobs.push(job);
    const finish = async (): Promise<void> => {
      try {
        const done = await work(reportingTo(job.activity));
        report({ kind: "status", text: done, tone: "ok" });
        await after();
      } catch (error) {
        // The tools check refuses before anything is copied: say so with the fix, not the raw refusal.
        toolsIssue = context.toolsIssue();
        const refusedForTools = toolsIssue !== null && error instanceof Error && error.message === toolsIssue.message;
        report({
          kind: "status",
          text: refusedForTools && toolsIssue ? toolsIssueText(toolsIssue) : failureText(error, job.activity),
          tone: "error",
        });
        // What failed halfway can have changed the databases, such as a backup that is there now.
        await reload().catch(() => undefined);
      } finally {
        jobs.splice(jobs.indexOf(job), 1);
        draw();
      }
    };
    job.done = moving(finish());
  };

  const start = (action: Action, db: TreeDb, input: string): void =>
    background(
      `${action.label}: ${rowLabel(db)}`,
      {
        touched: touchedBy(action.id, db, tree.databases, scope, context.naming),
        usesTools: needsPgTools(action.id) && action.id !== "promote",
      },
      (own) => execute(action, db, own, tree, terminal, input),
      async () => {
        if (action.id !== "copy" && action.id !== "env") {
          await reload();
        }
        if (selectedName !== db.name) {
          // The user has moved on: the next key is for the row they are on.
          return;
        }
        if (db.role === "worktree") {
          // Its row is gone once it has a database: follow it there.
          selectedName = tree.databases.find((other) => other.path === db.path)?.name ?? selectedName;
        } else if (action.id === "new" || action.id === "fork") {
          selectedName = tree.currentDb;
        }
      }
    );

  /** i: install the server's client tools with Homebrew, after a confirm. */
  const install = async (): Promise<void> => {
    const command = toolsIssue?.install;
    if (!command) {
      return;
    }
    if (jobs.some((job) => job.activity.title === command)) {
      prompt = { kind: "status", text: "already installing", tone: "info" };
      return;
    }
    if (!(await ask(`Install the Postgres ${toolsIssue?.serverMajor} client tools now? This runs: ${command}`))) {
      prompt = { kind: "status", text: "cancelled", tone: "info" };
      return;
    }
    prompt = null;
    background(
      command,
      { touched: [], usesTools: true },
      async (own) => {
        await runInstall(command, own.ctx.onEvent);
        toolsIssue = context.toolsIssue();
        if (toolsIssue) {
          throw new Error(`${command} finished, but ${toolsIssueText(toolsIssue)}`);
        }
        return "installed the Postgres client tools — refresh, backup and promote can run now";
      },
      () => Promise.resolve()
    );
  };

  /** Show a page until the next key, and return that key. */
  const showPage = async (lines: () => string[]): Promise<Key> => {
    page = lines;
    let key: Key;
    do {
      draw();
      key = await terminal.readKey();
    } while (key.name === "resize");
    page = null;
    return key;
  };

  /** Say on the status line that `what` goes on until `work` is over. */
  const lookUp = <T>(what: string, work: Promise<T>): Promise<T> => {
    const since = Date.now();
    prompt = {
      kind: "status",
      get text() {
        return loadingLine(what, since, Date.now());
      },
      tone: "loading",
    };
    draw();
    return moving(work);
  };

  /** v: show what a newer Branchkit brings, and install it on a yes. */
  const offerUpdate = async (): Promise<void> => {
    let release: Release;
    try {
      // Asked again: the version offered can be a day old, and so can its checksum.
      release = await lookUp("look up what changed", updates.latest());
    } catch (error) {
      prompt = { kind: "status", text: failureText(error), tone: "error" };
      return;
    }
    const changes = plainNotes(release.notes);
    const key = await showPage(() =>
      updateLines({ notes: changes, version: release.version }, VERSION, terminal.color, terminal.columns(), terminal.rows())
    );
    if (key.name !== "y") {
      prompt = { kind: "status", text: "not updated", tone: "info" };
      return;
    }
    update = null;
    prompt = null;
    background(
      `update to ${release.version}`,
      // It swaps one file at the very end: quitting before that leaves the installed version as it was.
      { touched: [], usesTools: true },
      async () => {
        try {
          const notes = await updates.install(release);
          return [`updated to ${release.version} — quit and start branchkit again to use it`, ...notes].join(" — ");
        } catch (error) {
          update = release.version;
          throw error;
        }
      },
      () => Promise.resolve()
    );
  };

  const hint = (text: string): Prompt => ({ kind: "status", text, tone: "info" });

  /** What a page shows while it compares a branch with the base, and the context that comparison reports to. */
  const comparingPage = (db: TreeDb): { own: CliContext; page: PromoteView } => {
    const activity = startActivity("", Date.now());
    return {
      own: reportingTo(activity),
      page: {
        get body() {
          const line = loadingLine(howFar(activity), activity.startedAt, Date.now());
          return [`→ compare ${db.name} with ${context.naming.baseDbName}`, painter(terminal.color)("cyan", line)];
        },
        notes: [],
        prompt: hint("Press Esc to cancel."),
      },
    };
  };

  /** What a page shows for a branch that could not be `done`. */
  const failedPage = (db: TreeDb, done: string, error: unknown): PromoteView => ({
    body: [`${db.name} was not ${done}`],
    notes: [...failureText(error).split("\n"), ""],
    prompt: hint("Press any key to go back."),
  });

  /** b: show what a promote changes and loses, and ask. Whether the answer was yes. */
  const confirmPromote = async (db: TreeDb): Promise<boolean> => {
    const cancel = new AbortController();
    const { own, page: comparing } = comparingPage(db);
    let view = comparing;
    void moving(planPromote(own, db.name, db.path ?? "", { signal: cancel.signal }), cancel.signal)
      .then(
        ({ diff, notes, question }) => {
          const lost = diff === null ? [] : [lostDataLine(diff, terminal.color)];
          view = {
            body: diff === null ? [] : overviewLines(diff, terminal.color, lineWidth(terminal.columns()) - 1),
            notes: [...lost, ...notes],
            prompt: { kind: "confirm", question },
          };
        },
        (error: unknown) => {
          view = failedPage(db, "promoted", error);
        }
      )
      .then(draw);
    // What is on screen when a key is pressed: a `y` typed while it still compares is no answer.
    const drawn = { view };
    const lines = (): string[] => {
      drawn.view = view;
      return promoteLines(view, terminal.color, terminal.columns(), terminal.rows());
    };
    let key: Key;
    do {
      key = await showPage(lines);
    } while (drawn.view === comparing && !isCancel(key) && !isQuit(key));
    cancel.abort();
    return drawn.view.prompt.kind === "confirm" && key.name === "y";
  };

  /** enter: what a branch's database and the base have that the other has not, to walk through until esc. */
  const browseDiff = async (db: TreeDb): Promise<void> => {
    const { connector } = context.ctx;
    const cancel = new AbortController();
    const { own, page: comparing } = comparingPage(db);
    const state: { message: PromoteView; view: DiffView | null } = { message: comparing, view: null };
    /** Read what the page now shows and has not read yet: the rows of a table that was opened, or the one row. */
    const read = async (view: DiffView): Promise<void> => {
      view.readingSince = Date.now();
      const { row, table } = view;
      const [base, name] = [view.diff.base, view.diff.name];
      if (row !== null && table !== null) {
        const values = await readRow(connector, base, name, table.ref, Object.values(row.pk)).then(
          (found) => found.row ?? "This row is gone from both since they were compared.",
          failureText
        );
        // Unless another row was opened meanwhile.
        if (view.row === row) {
          view.values = values;
        }
      } else if (table?.data !== undefined && !view.rows.has(tableKey(table.ref))) {
        const listed = listDifferingRows(connector, base, name, table.data, { detail: view.detail, limit: DIFF_ROWS });
        view.rows.set(tableKey(table.ref), await listed.catch(failureText));
      }
      draw();
    };
    void moving(compareWithBase(own, db.name, db.orphan ? null : db.path, { limit: DIFF_ROWS, signal: cancel.signal }), cancel.signal)
      .then((compared) => {
        state.view = openDiff(compared, tree.project);
      })
      .catch((error: unknown) => {
        state.message = failedPage(db, "compared", error);
      })
      .then(draw);
    for (;;) {
      const key = await showPage(() => {
        const [color, width, height] = [terminal.color, terminal.columns(), terminal.rows()];
        if (state.view === null) {
          return promoteLines(state.message, color, width, height);
        }
        const { lines, ...drawn } = diffPage(state.view, color, width, height, Date.now());
        // Where the page really is: a scroll past the end stops there.
        Object.assign(state.view, drawn);
        return lines;
      });
      const { view } = state;
      const change = view === null ? (isCancel(key) ? null : {}) : diffKey(view, key);
      if (isQuit(key) || state.message !== comparing || change === null) {
        break;
      }
      if (view !== null) {
        Object.assign(view, change);
        if (change.table || change.row) {
          void moving(read(view));
        }
      }
    }
    cancel.abort();
  };

  const run = async (action: Action, db: TreeDb): Promise<void> => {
    if (action.locked) {
      prompt = { kind: "status", text: `${action.label} waits for the running action on this database to finish`, tone: "info" };
      return;
    }
    if (toolsIssue && needsPgTools(action.id)) {
      prompt = { kind: "status", text: toolsIssueText(toolsIssue), tone: "error" };
      return;
    }
    if (action.id === "diff") {
      prompt = null;
      await browseDiff(db);
      return;
    }
    const question = confirmationFor(action.id, db, tree.databases, context.naming.baseDbName);
    const agreed = action.id === "promote" ? await confirmPromote(db) : question === null || (await ask(question));
    if (!agreed) {
      prompt = { kind: "status", text: "cancelled", tone: "info" };
      return;
    }
    let input = "";
    if (action.id === "checkpoint") {
      const name = await askText(`Checkpoint name for ${db.name}`, defaultCheckpointName(new Date()));
      if (name === null) {
        prompt = { kind: "status", text: "cancelled", tone: "info" };
        return;
      }
      input = name;
    }
    // A job that finished while the question was up may have changed the tree: ask again.
    const fresh = actionsAt(rows[selected]).find((candidate) => candidate.id === action.id);
    if (rows[selected]?.name !== db.name || !fresh || fresh.locked) {
      prompt = { kind: "status", text: "the tree changed meanwhile — nothing done", tone: "info" };
      return;
    }
    prompt = null;
    start(action, db, input);
  };

  const move = (to: number): void => {
    selected = Math.max(0, Math.min(rows.length - 1, to));
    selectedName = rows[selected]?.name ?? null;
  };

  // Not waited for: the view opens at once and the offer appears when the answer is in.
  void updates
    .available()
    .then((release) => {
      update = release?.version ?? null;
      if (update !== null) {
        draw();
      }
    })
    .catch(() => undefined);

  try {
    for (;;) {
      draw();
      const key = await terminal.readKey();
      if (isQuit(key)) {
        // Leaving mid-copy would stop pg_dump/pg_restore half way: quitting waits, ctrl+c insists.
        if (jobs.length === 0 || (key.ctrl && key.name === "c")) {
          return jobs;
        }
        prompt = { kind: "status", text: "still running — wait for it to finish, or press ctrl+c to quit anyway", tone: "error" };
        continue;
      }
      const pageRows = Math.max(1, terminal.rows() - 6);
      if (key.sequence === "?") {
        await showPage(() => helpLines(terminal.color, terminal.columns()));
      } else if (key.name === "v" && !key.ctrl && update !== null) {
        await offerUpdate();
      } else if (key.ctrl && key.name === "r") {
        // What other terminals, the desktop app or psql changed since this view last looked.
        // Not waited for: behind a running clone it takes as long as that does, and keys must keep working.
        void lookUp("reload", reload())
          .then(
            () => report({ kind: "status", text: "reloaded", tone: "info" }),
            (error: unknown) =>
              report({ kind: "status", text: `reload failed: ${error instanceof Error ? error.message : String(error)}`, tone: "error" })
          )
          .then(draw);
      } else if (key.name === "escape") {
        prompt = null;
      } else if (key.name === "up" || key.name === "k") {
        move(selected - 1);
      } else if (key.name === "down" || key.name === "j") {
        move(selected + 1);
      } else if (key.name === "pageup") {
        move(selected - pageRows);
      } else if (key.name === "pagedown") {
        move(selected + pageRows);
      } else if (key.name === "home") {
        move(0);
      } else if (key.name === "end") {
        move(rows.length - 1);
      } else if (key.name !== "resize") {
        const db = rows[selected];
        const pressed = isEnter(key) ? "enter" : key.name;
        const action = actionsAt(db).find((candidate) => !key.ctrl && candidate.key === pressed);
        if (action?.id === "install-tools") {
          await install();
        } else if (action && db) {
          await run(action, db);
        }
      }
    }
  } finally {
    closed = true;
    clearInterval(ticker);
  }
}

/** Bare `branchkit` on a terminal. */
export async function runInteractive(
  globals: Globals,
  io: Io,
  terminal: Terminal = processTerminal(io),
  /** A line the view opens with, in place of its own hint: what the setup before it just did. */
  opening?: string
): Promise<void> {
  // Each action reports through its own sink (see interact); nothing before it is worth showing.
  const context = await buildContext(globals, () => undefined);
  let running: Job[] = [];
  terminal.enter();
  try {
    running = await interact(context, terminal, opening);
  } finally {
    terminal.leave();
    // A clone can't be stopped halfway, and until its last step the new database has no record of where it belongs.
    const clones = running.filter((job) => !job.usesTools);
    if (clones.length > 0) {
      const titles = clones.map((job) => job.activity.title).join(", ");
      await whileLoading(io, `finishing ${titles} (ctrl+c stops waiting)`, () => Promise.all(clones.map((job) => job.done)));
    }
    await context.dispose();
  }
}
