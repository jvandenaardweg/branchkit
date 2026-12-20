/**
 * Bare `branchkit` on a terminal: the `tree` overview as a full-screen view you move
 * through and act on — copy a database's connection string, write it into its
 * worktree's env file, fork, checkpoint, reset, restore, pin and drop. Every action is
 * the same @branchkit/core operation the plain verbs run; this module only routes
 * keys to them and redraws. Layout and the action table are pure, in ./interactive-model.
 */
import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { emitKeypressEvents } from "node:readline";

import { detectInjectionTarget, injectConnection, type InjectionSettings } from "@branchkit/core/env-injection";
import type { OnEvent } from "@branchkit/core/pg-ports";
import { slugifyCheckpointName } from "@branchkit/core/worktree-naming";
import {
  backupBase,
  dropBackupDb,
  dropCheckpoint,
  dropCheckpointsOf,
  dropWorktreeDb,
  forkWorktreeDb,
  refreshSnapshot,
  restoreBackupDb,
  restoreCheckpoint,
  saveCheckpoint,
  setWorktreeDbProtected,
} from "@branchkit/core/worktree-ops";
import { resolveWorktreeDb } from "@branchkit/node/worktree-link";

import { copyToClipboard } from "./clipboard";
import { type Globals, type Io, type LoadedTree, loadTree, provisionAt, redirectWorktree, shareBaseAt } from "./commands";
import { buildContext, type CliContext } from "./context";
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
  layoutFrame,
  needsPgTools,
  type Prompt,
  busyLines,
  startActivity,
  toolsIssueText,
  touchedBy,
} from "./interactive-model";
import type { ToolsIssue } from "./pg-tools";
import { rowLabel, tableView, tilde, type TreeDb } from "./tree";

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
      stdin.resume();
      stdout.write(inline ? "\u001B[?25l" : "\u001B[?1049h\u001B[?25l");
    },
    leave() {
      stdin.off("keypress", onKeypress);
      stdout.off("resize", onResize);
      process.off("exit", restore);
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

/** Whether the env file `e` would write (the one `new` writes) carries `url`. */
export function envState(injection: InjectionSettings, worktreePath: string, url: string): EnvState {
  const detected = detectInjectionTarget(worktreePath).targetFile;
  const targetFile = injection.autoDetect ? detected : (injection.targetFile ?? detected);
  const path = join(worktreePath, targetFile);
  const key = injection.key ?? "DATABASE_URL";
  const line = existsSync(path)
    ? readFileSync(path, "utf8")
        .split(/\r?\n/)
        .map((text) => text.match(new RegExp(`^\\s*(?:export\\s+)?${key}\\s*=\\s*(.*?)\\s*$`)))
        .findLast((match) => match !== null)
    : undefined;
  if (!line) {
    return { file: targetFile, key, state: "unset" };
  }
  return { file: targetFile, key, state: line[1].replace(/^["']|["']$/g, "") === url ? "here" : "elsewhere" };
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
  // A worktree's row is no database: what it copies or writes is the base it shares.
  const worksOn = db.role === "worktree" ? context.naming.baseDbName : db.name;
  switch (action.id) {
    case "copy": {
      const how = await terminal.copy(context.connectionStringForDb(worksOn));
      return `copied the connection string of ${worksOn}${how === "terminal" ? " (through the terminal)" : ""}`;
    }
    case "env": {
      const outcome = await injectConnection(context.injection, db.path ?? "", context.connectionStringForDb(worksOn));
      await redirectWorktree(context, worksOn, db.path ?? "");
      return outcome.wroteFile ? `wrote ${context.injection.key} to ${tilde(outcome.wroteFile, home)}` : "nothing written";
    }
    case "use-base": {
      const { left } = await shareBaseAt(context, db.path ?? "");
      const kept =
        left.length === 0
          ? ""
          : ` — ${left.map((entry) => entry.key).join(", ")} could not be changed: start the app with \`branchkit run\``;
      return `${rowLabel(db)} now uses the shared ${context.naming.baseDbName}${kept}`;
    }
    case "new":
    case "fork": {
      if (db.role === "worktree") {
        const { match } = await resolveWorktreeDb({ connector: ctx.connector, naming: context.naming, worktreePath: db.path ?? "" });
        const result = await provisionAt(context, match.dbName, db.path ?? "", false);
        return `${result.name} ready${envNote(result.envFile)}`;
      }
      const dbName = tree.currentDb ?? "";
      if (action.id === "fork") {
        await forkWorktreeDb(ctx, db.name, dbName);
      }
      const result = await provisionAt(context, dbName, context.worktreePath, false);
      return `${result.name} ready${envNote(result.envFile)}`;
    }
    case "checkpoint": {
      await saveCheckpoint(ctx, db.name, input);
      return `saved checkpoint "${slugifyCheckpointName(input)}" of ${db.name}`;
    }
    case "reset": {
      const result = await provisionAt(context, db.name, db.path ?? "", true);
      return `${result.name} reset${envNote(result.envFile)}`;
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
        // The database first: its pin guard must refuse before any checkpoint is lost.
        await dropWorktreeDb(ctx, db.name);
        await dropCheckpointsOf(ctx, db.name);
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

/** An action running in the background. */
interface Job {
  activity: Activity;
  touched: Set<string>;
}

/** The interactive loop over an open context; returns when the user quits. Exported for tests. */
export async function interact(context: CliContext, terminal: Terminal, opening?: string): Promise<void> {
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
  const scope = { currentDb: tree.currentDb, isPrimaryCheckout: context.isPrimaryCheckout };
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

  let helpOpen = false;

  const draw = (): void => {
    // A running action redraws on its own: the help stays up until a key closes it.
    if (helpOpen) {
      const lines = helpLines(terminal.color, terminal.columns()).slice(0, terminal.rows());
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
          env: hasEnv ? envState(context.injection, db.path ?? "", url) : null,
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
        width: terminal.columns(),
      },
      terminal.rows()
    );
    top = layout.top;
    terminal.write(`\u001B[H${layout.lines.map((line) => `${line}\u001B[K`).join("\r\n")}\u001B[J`);
  };

  const ask = async (question: string): Promise<boolean> => {
    prompt = { kind: "confirm", question };
    draw();
    const key = await terminal.readKey();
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

  /** Run work in the background: the loop keeps taking keys while it works. */
  const background = (title: string, touched: string[], work: (own: CliContext) => Promise<string>, after: () => Promise<void>): void => {
    const job: Job = { activity: startActivity(title, Date.now()), touched: new Set(touched) };
    jobs.push(job);
    // The spinner and the elapsed time move even while a step reports nothing.
    ticker ??= setInterval(draw, 100);
    // Its own event sink, so concurrent jobs never mix up each other's steps.
    const onEvent: OnEvent = (event) => applyEvent(job.activity, event);
    const own: CliContext = { ...context, ctx: { ...context.ctx, onEvent } };
    const finish = async (): Promise<void> => {
      try {
        const done = await work(own);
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
      } finally {
        jobs.splice(jobs.indexOf(job), 1);
        if (jobs.length === 0) {
          clearInterval(ticker);
          ticker = undefined;
        }
        draw();
      }
    };
    void finish();
  };

  const start = (action: Action, db: TreeDb, input: string): void =>
    background(
      `${action.label}: ${rowLabel(db)}`,
      touchedBy(action.id, db, tree.databases, scope, context.naming),
      (own) => execute(action, db, own, tree, terminal, input),
      async () => {
        if (action.id !== "copy" && action.id !== "env") {
          tree = await loadTree(context);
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
      [],
      async (own) => {
        await runInstall(command, own.ctx.onEvent);
        toolsIssue = context.toolsIssue();
        if (toolsIssue) {
          throw new Error(`${command} finished, but ${toolsIssueText(toolsIssue)}`);
        }
        return "installed the Postgres client tools — refresh and backup can run now";
      },
      () => Promise.resolve()
    );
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
    const question = confirmationFor(action.id, db, tree.databases, context.naming.baseDbName);
    if (question !== null && !(await ask(question))) {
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

  try {
    for (;;) {
      draw();
      const key = await terminal.readKey();
      if (isQuit(key)) {
        // Leaving mid-copy would stop pg_dump/pg_restore half way: quitting waits, ctrl+c insists.
        if (jobs.length === 0 || (key.ctrl && key.name === "c")) {
          return;
        }
        prompt = { kind: "status", text: "still running — wait for it to finish, or press ctrl+c to quit anyway", tone: "error" };
        continue;
      }
      const page = Math.max(1, terminal.rows() - 6);
      if (key.sequence === "?") {
        helpOpen = true;
        do {
          draw();
        } while ((await terminal.readKey()).name === "resize");
        helpOpen = false;
      } else if (key.ctrl && key.name === "r") {
        // What other terminals, the desktop app or psql changed since this view last looked.
        try {
          tree = await loadTree(context);
          prompt = { kind: "status", text: "reloaded", tone: "info" };
        } catch (error) {
          prompt = { kind: "status", text: `reload failed: ${error instanceof Error ? error.message : String(error)}`, tone: "error" };
        }
      } else if (key.name === "escape") {
        prompt = null;
      } else if (key.name === "up" || key.name === "k") {
        move(selected - 1);
      } else if (key.name === "down" || key.name === "j") {
        move(selected + 1);
      } else if (key.name === "pageup") {
        move(selected - page);
      } else if (key.name === "pagedown") {
        move(selected + page);
      } else if (key.name === "home") {
        move(0);
      } else if (key.name === "end") {
        move(rows.length - 1);
      } else if (key.name !== "resize") {
        const db = rows[selected];
        const action = actionsAt(db).find((candidate) => !key.ctrl && candidate.key === key.name);
        if (action?.id === "install-tools") {
          await install();
        } else if (action && db) {
          await run(action, db);
        }
      }
    }
  } finally {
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
  terminal.enter();
  try {
    await interact(context, terminal, opening);
  } finally {
    terminal.leave();
    await context.dispose();
  }
}
