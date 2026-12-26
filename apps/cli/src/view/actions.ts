/**
 * Which actions the interactive view offers on a row, what they touch, and what it asks first.
 */
import { checkpointsOf, isCheckpoint, type TreeDb } from "../project-tree";

export type ActionId =
  | "backup"
  | "checkpoint"
  | "copy"
  | "diff"
  | "drop"
  | "env"
  | "fork"
  | "install-tools"
  | "new"
  | "pin"
  | "promote"
  | "refresh"
  | "reset"
  | "restore"
  | "use-base";

export interface Action {
  id: ActionId;
  key: string;
  label: string;
  /** Set while a running action holds a database this one would touch. */
  locked?: boolean;
}

/** Where the invoking worktree stands, which decides whether it can still get a database. */
export interface Scope {
  /** The branch of the primary checkout, when that works on the base and `new` can give it a database; null anywhere else. */
  branchWithoutDb: string | null;
  /** The database the invoking worktree works on; null on a detached HEAD. */
  currentDb: string | null;
}

/** True when this checkout can get a database of its own that does not exist yet. */
export function canProvisionHere(dbs: TreeDb[], scope: Scope): boolean {
  return scope.branchWithoutDb !== null || (scope.currentDb !== null && !dbs.some((db) => db.name === scope.currentDb));
}

/** A checkpoint whose database was dropped hangs elsewhere and has nothing to roll back. */
const isLostCheckpoint = (db: TreeDb): boolean => db.role === "checkpoint" && db.parent !== db.from;

/** The actions the selected row offers, in footer order. `n` (this worktree's database) is offered on every row but another worktree's. */
export function actionsFor(db: TreeDb, dbs: TreeDb[], scope: Scope): Action[] {
  const here = canProvisionHere(dbs, scope);
  const into = scope.branchWithoutDb === null ? "into this worktree" : `for ${scope.branchWithoutDb}`;
  const actions: Array<Action | false> = [];
  switch (db.role) {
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
        { id: "diff", key: "enter", label: "compare with base" },
        { id: "copy", key: "c", label: "copy URL" },
        live && { id: "env", key: "e", label: "write to env file" },
        { id: "checkpoint", key: "s", label: "save checkpoint" },
        here && db.name !== scope.currentDb && { id: "fork", key: "f", label: `fork ${into}` },
        live && { id: "reset", key: "r", label: "reset" },
        // Only with a worktree: its migrations are judged against the main checkout's.
        live && { id: "promote", key: "b", label: "promote to base" },
        { id: "pin", key: "p", label: db.pinned ? "unprotect" : "protect" },
        { id: "drop", key: "d", label: "drop" }
      );
      break;
    }
    case "worktree":
      // `n` is about the row's worktree here, whichever one this view was opened in.
      actions.push(
        db.usesBase === true && { id: "copy", key: "c", label: "copy URL" },
        db.usesBase === true && { id: "env", key: "e", label: "write to env file" },
        { id: "new", key: "n", label: "give it its own database" },
        !db.usesBase && { id: "use-base", key: "u", label: "use the shared base" }
      );
      break;
    // no default
  }
  if (here && db.role !== "worktree") {
    actions.push({ id: "new", key: "n", label: scope.branchWithoutDb === null ? "new database here" : `new database ${into}` });
  }
  return actions.filter((action): action is Action => action !== false);
}

/**
 * The databases an action reads or rewrites. Actions run in the background, and one
 * whose set meets a running action's waits (is locked) — so a restore leaves
 * navigation, copying and every unrelated database free. Copy and the env file touch
 * no database and are never locked.
 */
export function touchedBy(
  action: ActionId,
  db: TreeDb,
  dbs: TreeDb[],
  scope: Scope,
  naming: { baseDbName: string; snapshotDbName: string }
): string[] {
  const here = scope.currentDb === null ? [] : [scope.currentDb];
  // While this worktree has no database it is a row of its own, which a clone into it takes away.
  const hereRow = dbs.filter((other) => other.role === "worktree" && other.current).map((other) => other.name);
  switch (action) {
    case "backup":
      return [naming.baseDbName];
    case "refresh":
      return [naming.baseDbName, naming.snapshotDbName];
    case "restore":
      return isCheckpoint(db) ? [db.name, db.from] : [db.name, naming.baseDbName, naming.snapshotDbName];
    case "diff":
      return [db.name, naming.baseDbName];
    case "promote":
      return [db.name, naming.baseDbName, naming.snapshotDbName];
    case "reset":
      return [db.name, naming.snapshotDbName];
    case "new":
      // A worktree's row is held by its own name: the database it gets does not exist yet.
      return [...(db.role === "worktree" ? [db.name] : [...here, ...hereRow]), naming.snapshotDbName];
    case "use-base":
      return [db.name];
    case "fork":
      return [db.name, ...here, ...hereRow];
    case "drop":
      return [db.name, ...checkpointsOf(dbs, db.name).map((other) => other.name)];
    case "checkpoint":
    case "pin":
      return [db.name];
    default:
      return [];
  }
}

/** The question a destructive action asks before it runs; null for the ones that need none, and for a promote, which has a page of its own. */
export function confirmationFor(action: ActionId, db: TreeDb, dbs: TreeDb[], baseDbName: string): string | null {
  switch (action) {
    case "drop": {
      if (isCheckpoint(db)) {
        return `Drop checkpoint "${db.checkpoint}" of ${db.from}?`;
      }
      if (db.role === "backup") {
        return `Drop backup ${db.name}? Its data is lost.`;
      }
      const checkpoints = checkpointsOf(dbs, db.name).length;
      const also = checkpoints === 0 ? "" : ` and its ${checkpoints === 1 ? "checkpoint" : `${checkpoints} checkpoints`}`;
      const doubt = db.doubt ? ` It may still be in use: ${db.doubt.message}.` : "";
      return `Drop ${db.name}${also}?${doubt} Its data is lost.`;
    }
    case "reset":
      return `Replace ${db.name} with a fresh clone of the snapshot? Its data is lost.`;
    case "restore":
      return isCheckpoint(db)
        ? `Roll ${db.from} back to checkpoint "${db.checkpoint}"? Everything written since is lost.`
        : `Restore ${db.name} over ${baseDbName}? The current base is backed up first.`;
    default:
      return null;
  }
}

/** The checkpoint name prompt's editable default: the local time, e.g. `2026-12-15-1618`. */
export function defaultCheckpointName(date: Date): string {
  const pad = (n: number): string => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}-${pad(date.getHours())}${pad(date.getMinutes())}`;
}

/** Actions that always copy with pg_dump/pg_restore (others only when they must rebuild the snapshot). */
export function needsPgTools(action: ActionId): boolean {
  return action === "refresh" || action === "backup" || action === "promote";
}
