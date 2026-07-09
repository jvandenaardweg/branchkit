/**
 * Native macOS notifications for long/consequential operations and DB outages.
 *
 * The which-notification decision (`notificationFor`) lives in shared/action-outcome
 * so the renderer's in-window toasts surface the same copy. Notifications only
 * actually appear in a code-signed build — unsigned dev builds emit a `failed` event
 * instead — so every call is guarded by `Notification.isSupported()` and is
 * otherwise a no-op.
 */
import { Notification } from "electron";

import type { NotificationSpec } from "../shared/action-outcome";

export { type NotificationSpec, notificationFor } from "../shared/action-outcome";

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
