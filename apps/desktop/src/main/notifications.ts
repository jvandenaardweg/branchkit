/**
 * Native macOS notifications for long/consequential operations and DB outages.
 *
 * The which-notification decision is a pure function (`notificationFor`) so it can be
 * unit-tested without Electron. Notifications only actually appear in a code-signed
 * build — unsigned dev builds emit a `failed` event instead — so every call is guarded
 * by `Notification.isSupported()` and is otherwise a no-op.
 */
import { Notification } from "electron";
import type { ActionKind } from "../shared/domain";

export interface NotificationSpec {
  body: string;
  title: string;
}

/**
 * Which native notification (if any) a finished action should fire, keyed off the
 * top-level action kind + its exit code. Promote's internal backup is part of the
 * single promote run, so only the top-level kind is considered — there is no
 * duplicate "backup ready" notification.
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
    case "sweepOrphans":
      return exit === 0
        ? { title: "Orphans swept", body: "Orphaned worktree databases were dropped." }
        : { title: "Sweep failed", body: "The orphan sweep did not complete." };
    default:
      // create / ensure / drop / dropBackup succeed fast (surfaced in-app) → silent on success,
      // but a FAILURE must not be invisible — a tray-initiated op has no activity log to fall
      // back on. (Auto-provision success notifications are the backstop service's own copy.)
      return exit === 1 ? { title: `${kind} failed`, body: `The ${kind} action did not complete.` } : null;
  }
}

/** Fire a native notification (no-op for null specs and unsigned dev builds). */
export function showNotification(spec: NotificationSpec | null): void {
  if (!spec || !Notification.isSupported()) {
    return;
  }
  new Notification(spec).show();
}

export function notifyDbDown(projectName: string): void {
  if (!Notification.isSupported()) {
    return;
  }
  new Notification({ title: "Postgres unreachable", body: `${projectName}: is the database running?` }).show();
}
