/**
 * Bare `branchkit` on a terminal: the `tree` overview as a full-screen view you move
 * through and act on — copy a database's connection string, write it into its
 * worktree's env file, fork, checkpoint, reset, restore, pin and drop. Every action is
 * the same @branchkit/core operation the plain verbs run; this module only routes
 * keys to them and redraws. Layout and the action table are pure, in ./interactive-model.
 */
import { homedir } from "node:os";
import { emitKeypressEvents } from "node:readline";

import { DEFAULT_INJECTION, injectConnection } from "@branchkit/core/env-injection";
import type { OnEvent } from "@branchkit/core/pg-ports";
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

import { copyToClipboard } from "./clipboard";
import { type Globals, type Io, type LoadedTree, loadTree, provisionAt } from "./commands";
import { buildContext, type CliContext } from "./context";
import { type Action, actionsFor, canProvisionHere, confirmationFor, layoutFrame, type Prompt } from "./interactive-model";
import { type TreeDb, treeView } from "./tree";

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
  /** Keys pressed while an action ran — dropped, so a stray key never starts another action. */
  drain(): Key[];
  /** Take over the screen: alternate buffer, hidden cursor, raw keys. */
  enter(): void;
  /** Give the screen back exactly as it was. */
  leave(): void;
  readKey(): Promise<Key>;
  rows(): number;
  write(text: string): void;
}

export function processTerminal(io: Io): Terminal {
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
    stdout.write("\u001B[?25h\u001B[?1049l");
  };
  return {
    color: io.color,
    columns: () => stdout.columns || 80,
    copy: (text) => copyToClipboard(text, (sequence) => stdout.write(sequence)),
    drain: () => queue.splice(0),
    enter() {
      emitKeypressEvents(stdin);
      stdin.setRawMode(true);
      stdin.on("keypress", onKeypress);
      stdout.on("resize", onResize);
      process.once("exit", restore);
      stdin.resume();
      stdout.write("\u001B[?1049h\u001B[?25l");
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

const tilde = (path: string, home: string): string => (path === home || path.startsWith(`${home}/`) ? `~${path.slice(home.length)}` : path);

const isQuit = (key: Key): boolean => key.name === "q" || key.name === "escape" || (key.ctrl === true && key.name === "c");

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
  const envNote = (file: string | null): string => (file ? ` — DATABASE_URL written to ${tilde(file, home)}` : "");
  switch (action.id) {
    case "copy": {
      const how = await terminal.copy(context.connectionStringForDb(db.name));
      return `copied the connection string of ${db.name}${how === "terminal" ? " (through the terminal)" : ""}`;
    }
    case "env": {
      const outcome = await injectConnection(DEFAULT_INJECTION, db.path ?? "", context.connectionStringForDb(db.name));
      return outcome.wroteFile ? `wrote DATABASE_URL to ${tilde(outcome.wroteFile, home)}` : "nothing written";
    }
    case "new":
    case "fork": {
      const dbName = tree.currentDb ?? "";
      if (action.id === "fork") {
        await forkWorktreeDb(ctx, db.name, dbName);
      }
      const result = await provisionAt(context, dbName, context.worktreePath, false);
      return `${result.name} ready${envNote(result.envFile)}`;
    }
    case "checkpoint": {
      const saved = await saveCheckpoint(ctx, db.name, input);
      return `saved ${saved}`;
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

/** The interactive loop over an open context; returns when the user quits. Exported for tests. */
export async function interact(context: CliContext, terminal: Terminal, setProgress: (sink: OnEvent) => void): Promise<void> {
  let tree = await loadTree(context);
  let rows: TreeDb[] = [];
  let selected = 0;
  let selectedName: string | null = tree.currentDb;
  let top = 0;
  const scope = { currentDb: tree.currentDb, isPrimaryCheckout: context.isPrimaryCheckout };
  let prompt: Prompt | null = canProvisionHere(tree.databases, scope)
    ? { kind: "status", text: "This worktree has no database yet — press n to create it, or f on a branch to fork it.", tone: "info" }
    : null;

  const draw = (): void => {
    const view = treeView(tree.databases, {
      color: terminal.color,
      columns: terminal.columns() - 2,
      home: homedir(),
      naming: context.naming,
      now: Date.now(),
      project: tree.project,
      server: tree.server,
    });
    rows = view.rows.map((row) => row.db);
    const named = rows.findIndex((db) => db.name === selectedName);
    selected = named === -1 ? Math.min(selected, rows.length - 1) : named;
    selectedName = rows[selected]?.name ?? null;
    const layout = layoutFrame(
      {
        actions: actionsFor(rows[selected], tree.databases, scope),
        color: terminal.color,
        header: view.header,
        prompt,
        rows: view.rows.map((row) => row.text),
        selected,
        top,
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

  const askText = async (label: string): Promise<string | null> => {
    let value = "";
    for (;;) {
      prompt = { kind: "input", label, value };
      draw();
      const key = await terminal.readKey();
      if (key.name === "return" || key.name === "enter") {
        return value.trim() === "" ? null : value.trim();
      }
      if (key.name === "escape" || (key.ctrl && key.name === "c")) {
        return null;
      }
      if (key.name === "backspace") {
        value = value.slice(0, -1);
      } else if (!key.ctrl && key.sequence && key.sequence.length === 1 && key.sequence >= " ") {
        value += key.sequence;
      }
    }
  };

  const run = async (action: Action, db: TreeDb): Promise<void> => {
    const question = confirmationFor(action.id, db, tree.databases, context.naming.baseDbName);
    if (question !== null && !(await ask(question))) {
      prompt = { kind: "status", text: "cancelled", tone: "info" };
      return;
    }
    let input = "";
    if (action.id === "checkpoint") {
      const name = await askText(`Checkpoint name for ${db.name}`);
      if (name === null) {
        prompt = { kind: "status", text: "cancelled", tone: "info" };
        return;
      }
      input = name;
    }
    prompt = { kind: "status", text: `${action.label}…`, tone: "info" };
    draw();
    setProgress((event) => {
      if (event.type === "step:start" || event.data.startsWith("warning:")) {
        prompt = { kind: "status", text: event.type === "step:start" ? `→ ${event.data}` : event.data, tone: "info" };
        draw();
      }
    });
    try {
      const done = await execute(action, db, context, tree, terminal, input);
      prompt = { kind: "status", text: done, tone: "ok" };
      if (action.id !== "copy" && action.id !== "env") {
        tree = await loadTree(context);
      }
      if (action.id === "new" || action.id === "fork") {
        selectedName = tree.currentDb;
      }
    } catch (error) {
      prompt = { kind: "status", text: `error: ${error instanceof Error ? error.message : String(error)}`, tone: "error" };
    } finally {
      setProgress(() => {});
      terminal.drain();
    }
  };

  const move = (to: number): void => {
    selected = Math.max(0, Math.min(rows.length - 1, to));
    selectedName = rows[selected]?.name ?? null;
  };

  for (;;) {
    draw();
    const key = await terminal.readKey();
    if (isQuit(key)) {
      return;
    }
    const page = Math.max(1, terminal.rows() - 6);
    if (key.name === "up" || key.name === "k") {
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
      const action = actionsFor(db, tree.databases, scope).find((candidate) => !key.ctrl && candidate.key === key.name);
      if (action && db) {
        await run(action, db);
      }
    }
  }
}

/** Bare `branchkit` on a terminal. */
export async function runInteractive(globals: Globals, io: Io, terminal: Terminal = processTerminal(io)): Promise<void> {
  let sink: OnEvent = () => {};
  const context = await buildContext(globals, (event) => sink(event));
  terminal.enter();
  try {
    await interact(context, terminal, (next) => {
      sink = next;
    });
  } finally {
    terminal.leave();
    await context.dispose();
  }
}
