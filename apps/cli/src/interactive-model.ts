/**
 * The interactive tree's pure half: which actions a selected database offers, what a
 * destructive one asks before it runs, and how a frame is laid out. No I/O — the
 * terminal loop and the operations themselves live in ./interactive.
 */
import { styleText } from "node:util";

import type { TreeDb } from "./tree";

export type ActionId = "backup" | "checkpoint" | "copy" | "drop" | "env" | "fork" | "new" | "pin" | "refresh" | "reset" | "restore";

export interface Action {
  id: ActionId;
  key: string;
  label: string;
}

/** Where the invoking worktree stands, which decides whether it can still get a database. */
export interface Scope {
  /** The database the invoking worktree works on; null on a detached HEAD. */
  currentDb: string | null;
  isPrimaryCheckout: boolean;
}

/** True when this worktree is a linked worktree whose database does not exist yet. */
export function canProvisionHere(dbs: TreeDb[], scope: Scope): boolean {
  return !scope.isPrimaryCheckout && scope.currentDb !== null && !dbs.some((db) => db.name === scope.currentDb);
}

/** A checkpoint whose database was dropped hangs elsewhere and has nothing to roll back. */
const isLostCheckpoint = (db: TreeDb): boolean => db.role === "checkpoint" && db.parent !== db.from;

/** The actions the selected row offers, in footer order. `n` (this worktree's database) is offered on every row. */
export function actionsFor(db: TreeDb | undefined, dbs: TreeDb[], scope: Scope): Action[] {
  const here = canProvisionHere(dbs, scope);
  const actions: Array<Action | false> = [];
  switch (db?.role) {
    case "base":
      actions.push({ id: "copy", key: "c", label: "copy URL" }, { id: "backup", key: "b", label: "back up" });
      break;
    case "snapshot":
      // An internal cache of base: refreshed, never dropped by hand.
      actions.push({ id: "refresh", key: "r", label: "refresh from base" });
      break;
    case "backup":
      actions.push({ id: "restore", key: "r", label: "restore over base" }, { id: "drop", key: "d", label: "drop" });
      break;
    case "checkpoint":
      actions.push(!isLostCheckpoint(db) && { id: "restore", key: "r", label: "roll back to this" }, {
        id: "drop",
        key: "d",
        label: "drop",
      });
      break;
    case "branch": {
      const live = db.path !== null && !db.orphan;
      actions.push(
        { id: "copy", key: "c", label: "copy URL" },
        live && { id: "env", key: "e", label: "write to env file" },
        { id: "checkpoint", key: "s", label: "save checkpoint" },
        here && db.name !== scope.currentDb && { id: "fork", key: "f", label: "fork into this worktree" },
        live && { id: "reset", key: "r", label: "reset" },
        { id: "pin", key: "p", label: db.pinned ? "unpin" : "pin" },
        { id: "drop", key: "d", label: "drop" }
      );
      break;
    }
    default:
      break;
  }
  if (here) {
    actions.push({ id: "new", key: "n", label: "new database here" });
  }
  return actions.filter((action): action is Action => action !== false);
}

/** The question a destructive action asks before it runs; null for the ones that need none. */
export function confirmationFor(action: ActionId, db: TreeDb, dbs: TreeDb[], baseDbName: string): string | null {
  switch (action) {
    case "drop": {
      if (db.role === "checkpoint") {
        return `Drop checkpoint "${db.checkpoint}" of ${db.from}?`;
      }
      if (db.role === "backup") {
        return `Drop backup ${db.name}? Its data is lost.`;
      }
      const checkpoints = dbs.filter((other) => other.role === "checkpoint" && other.from === db.name).length;
      const also = checkpoints === 0 ? "" : ` and its ${checkpoints === 1 ? "checkpoint" : `${checkpoints} checkpoints`}`;
      return `Drop ${db.name}${also}? Its data is lost.`;
    }
    case "reset":
      return `Replace ${db.name} with a fresh clone of the snapshot? Its data is lost.`;
    case "restore":
      return db.role === "backup"
        ? `Restore ${db.name} over ${baseDbName}? The current base is backed up first.`
        : `Roll ${db.from} back to checkpoint "${db.checkpoint}"? Everything written since is lost.`;
    default:
      return null;
  }
}

/** What the footer shows under the tree. */
export type Prompt =
  | { kind: "confirm"; question: string }
  | { kind: "input"; label: string; value: string }
  | { kind: "status"; text: string; tone: "error" | "info" | "ok" };

export interface Frame {
  actions: Action[];
  color: boolean;
  header: string;
  prompt: Prompt | null;
  /** Each row already drawn by treeView, to the width less the two-column gutter. */
  rows: string[];
  selected: number;
  /** The first row shown; the caller keeps it, so the view scrolls only when it has to. */
  top: number;
}

const KEYS_HELP = "↑↓ move  q quit";

/** Lines of a frame for a terminal `height` rows tall; returns the scroll offset that keeps the selection in view. */
export function layoutFrame(frame: Frame, height: number): { lines: string[]; top: number } {
  const paint = (style: Parameters<typeof styleText>[0], text: string): string =>
    frame.color && text !== "" ? styleText(style, text, { validateStream: false }) : text;
  // header, blank, …rows…, blank, actions, prompt
  const room = Math.max(1, height - 5);
  let top = Math.min(frame.top, Math.max(0, frame.rows.length - room));
  if (frame.selected < top) {
    top = frame.selected;
  } else if (frame.selected >= top + room) {
    top = frame.selected - room + 1;
  }
  const visible = frame.rows.slice(top, top + room).map((row, index) => {
    const selected = top + index === frame.selected;
    return `${selected ? paint("cyan", "❯ ") : "  "}${row}`;
  });
  const more = frame.rows.length > room ? paint("dim", `  (${frame.selected + 1}/${frame.rows.length})`) : "";
  const actions = frame.actions.map((action) => `${paint("bold", action.key)} ${action.label}`).join("  ");
  return {
    lines: [
      frame.header + more,
      "",
      ...visible,
      "",
      `${actions}${actions === "" ? "" : "   "}${paint("dim", KEYS_HELP)}`,
      promptLine(frame.prompt, paint),
    ],
    top,
  };
}

function promptLine(prompt: Prompt | null, paint: (style: Parameters<typeof styleText>[0], text: string) => string): string {
  switch (prompt?.kind) {
    case "confirm":
      return `${paint("yellow", prompt.question)} ${paint("bold", "[y/N]")}`;
    case "input":
      return `${prompt.label}: ${prompt.value}${paint("inverse", " ")}  ${paint("dim", "enter save  esc cancel")}`;
    case "status":
      return paint(prompt.tone === "error" ? "red" : prompt.tone === "ok" ? "green" : "dim", prompt.text);
    default:
      return "";
  }
}
