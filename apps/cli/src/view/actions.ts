/**
 * Which actions the interactive view offers on a row, what they touch, and what it asks first.
 */
import { baseOf, checkpointsOf, isCheckpoint, type ListedRow, type TreeDb } from "../project-tree";

export type ActionId =
  | "backup"
  | "checkpoint"
  | "copy"
  | "describe"
  | "diff"
  | "drop"
  | "env"
  | "fork"
  | "merge"
  | "new"
  | "pin"
  | "promote"
  | "reset"
  | "restore"
  | "sync"
  | "use-base";

export interface Action {
  /** What it does, for next to its name. */
  about: string;
  id: ActionId;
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

/**
 * What can be done with a row, in the order of the list that enter opens. It is called what the command is that does the same, where
 * there is one, and means the same on every row.
 */
export function actionsFor(db: ListedRow, dbs: TreeDb[], scope: Scope): Action[] {
  const base = baseOf(dbs).name;
  const here = canProvisionHere(dbs, scope);
  const its = scope.branchWithoutDb ?? "this worktree";
  const copy: Action = { about: "its connection string, to the clipboard", id: "copy", label: "copy url" };
  const env: Action = { about: "have the env file of its worktree lead to it", id: "env", label: "write env file" };

  switch (db.role) {
    case "base":
      return [
        ...(here ? [{ about: `a database for ${its}, copied from this one`, id: "new" as const, label: "new" }] : []),
        copy,
        { about: "keep a copy of it as it is now", id: "backup", label: "back up" },
      ];
    case "backup":
      return [
        { about: `put it back as ${base}`, id: "restore", label: "restore" },
        { about: "drop it", id: "drop", label: "rm" },
      ];
    case "checkpoint":
      return [
        ...(isLostCheckpoint(db) ? [] : [{ about: `put ${db.from} back to how it was then`, id: "restore" as const, label: "restore" }]),
        { about: "drop it", id: "drop", label: "rm" },
      ];
    case "worktree":
      return [
        { about: "give it a database of its own", id: "new", label: "new" },
        ...(db.usesBase ? [copy, env] : [{ about: `keep it on the shared ${base}`, id: "use-base" as const, label: "use-base" }]),
      ];
    default: {
      // With a worktree or the primary checkout on it: what is done goes by the files there.
      const live = db.path !== null && !db.orphan;

      const actions: Array<Action | false> = [
        { about: `what it and ${base} have that the other has not`, id: "diff", label: "diff" },
        { about: `bring what changed in ${base} into it`, id: "sync", label: "sync" },
        { about: `bring what changed in it into ${base}`, id: "merge", label: "merge" },
        { about: "keep it as it is now, to go back to", id: "checkpoint", label: "checkpoint" },
        live && { about: `start again with a fresh copy of ${base}`, id: "reset", label: "reset" },
        live && { about: `put a copy of it in the place of ${base}`, id: "promote", label: "promote" },
        here && db.name !== scope.currentDb && { about: `a database for ${its}, copied from this one`, id: "fork", label: "new from this" },
        { about: "say what it is for, to know it again", id: "describe", label: "describe" },
        copy,
        live && env,
        db.pinned
          ? { about: "let it be dropped and replaced again", id: "pin", label: "unprotect" }
          : { about: "keep it from being dropped or replaced", id: "pin", label: "protect" },
        { about: "drop it, with its checkpoints", id: "drop", label: "rm" },
      ];

      return actions.filter((action) => action !== false);
    }
  }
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
    case "restore":
      return isCheckpoint(db) ? [db.name, db.from] : [db.name, naming.baseDbName, naming.snapshotDbName];
    case "diff":
    case "merge":
    case "sync":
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
    case "describe":
    case "pin":
      return [db.name];
    default:
      return [];
  }
}

/** The question a destructive action asks before it runs; null for the ones that need none, and for those that have a page of their own ({@link hasPlan}). */
export function confirmationFor(action: ActionId, db: TreeDb, dbs: TreeDb[], baseDbName: string): string | null {
  const inUse = (use: string | null | undefined): string => (use ? ` It may still be in use: ${use}.` : "");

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

      return `Drop ${db.name}${also}?${inUse(db.doubt?.message ?? db.otherUse)} Its data is lost.`;
    }
    case "reset":
      return `Replace ${db.name} with a fresh clone of the snapshot?${inUse(db.otherUse)} Its data is lost.`;
    case "restore":
      return isCheckpoint(db)
        ? `Roll ${db.from} back to checkpoint "${db.checkpoint}"? Everything written since is lost.`
        : `Restore ${db.name} over ${baseDbName}? The current base is backed up first.`;
    default:
      return null;
  }
}

/** The actions that first show what they would do, on a page of their own. */
export type Planned = "merge" | "promote" | "sync";
export const hasPlan = (action: ActionId): action is Planned => ["merge", "promote", "sync"].includes(action);

/** The checkpoint name prompt's editable default: the local time, e.g. `2026-12-15-1618`. */
export function defaultCheckpointName(date: Date): string {
  const pad = (n: number): string => String(n).padStart(2, "0");

  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}-${pad(date.getHours())}${pad(date.getMinutes())}`;
}

/** Actions that always copy with pg_dump/pg_restore (others only when they must rebuild the snapshot). */
export function needsPgTools(action: ActionId): boolean {
  return action === "backup" || action === "promote";
}
