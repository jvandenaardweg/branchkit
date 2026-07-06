import type { ActionKind } from "./domain";

/**
 * The one copy for "an action finished" messaging, shared by the main process's
 * native notifications and the renderer's in-window toasts so the two surfaces
 * never tell different stories.
 */
export interface NotificationSpec {
  body: string;
  title: string;
}

/**
 * Which completion message (if any) a finished action should surface, keyed off the
 * top-level action kind + its exit code. Promote's internal backup is part of the
 * single promote run, so only the top-level kind is considered — there is no
 * duplicate "backup ready" message.
 */
export function notificationFor(kind: ActionKind, exit: 0 | 1): NotificationSpec | null {
  switch (kind) {
    case "promote":
      return exit === 0
        ? { title: "Promote complete", body: "The worktree database is now the base." }
        : { title: "Promote failed", body: "The base may be partially replaced — check the backups." };
    case "restoreBackup":
      return exit === 0
        ? { title: "Restore complete", body: "The base and snapshot were restored from the backup." }
        : { title: "Restore failed", body: "The base may be partially replaced — check the backups." };
    case "refresh":
      return exit === 0 ? { title: "Snapshot refreshed", body: "The snapshot now matches the base database." } : null;
    case "backup":
      return exit === 0 ? { title: "Backup ready", body: "A timestamped backup of the base database was created." } : null;
    case "repairCollation":
      // Explicit on BOTH outcomes: the default case is silent on success, but a
      // repair that finished (or didn't) is exactly what the user is waiting on.
      return exit === 0
        ? { title: "Collation repaired", body: "The base database was reindexed and its collation version refreshed." }
        : { title: "Collation repair failed", body: "The base database's collation version was not repaired." };
    case "sweepOrphans":
      return exit === 0
        ? { title: "Orphans swept", body: "Orphaned worktree databases were dropped." }
        : { title: "Sweep failed", body: "The orphan sweep did not complete." };
    case "migrateBase":
      return exit === 0
        ? { title: "Migrations applied", body: "The base database was migrated and the snapshot refreshed." }
        : { title: "Migration failed", body: "The base database migration did not complete." };
    default:
      // create / ensure / drop / dropBackup succeed fast (surfaced in-app) → silent on success,
      // but a FAILURE must not be invisible — a tray-initiated op has no activity log to fall
      // back on. (Auto-provision success notifications are the backstop service's own copy.)
      return exit === 1 ? { title: `${kind} failed`, body: `The ${kind} action did not complete.` } : null;
  }
}
