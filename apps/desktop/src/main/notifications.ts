/**
 * Native notifications for long/consequential operations and DB outages.
 *
 * The which-notification decision (`notificationFor`) lives in shared/action-outcome
 * so the renderer's in-window toasts surface the same copy. macOS-specific gotcha:
 * notifications only actually appear when the app binary is code-signed — packaged
 * builds always are, and `pnpm dev` re-signs the dev Electron via
 * scripts/sign-dev-electron.mjs. Without a signature (no keychain identity) macOS
 * rejects `.show()` with a `failed` event — `isSupported()` still reports true — so
 * notifications silently never appear. Linux needs no signing (libnotify).
 */
import { Notification } from "electron";

import type { NotificationSpec } from "../shared/action-outcome";

export { type NotificationSpec, notificationFor } from "../shared/action-outcome";

let warnedUnsupported = false;

/**
 * The no-op branch must not be silent: "unsupported" is a realistic state on Linux
 * (no notification daemon), and an unexplained missing notification already cost one
 * investigation on macOS (see the header). Logged once — outages re-notify per poll.
 */
function supported(): boolean {
  if (Notification.isSupported()) {
    return true;
  }

  if (!warnedUnsupported) {
    warnedUnsupported = true;
    console.warn("native notifications are not supported on this system — skipping them");
  }

  return false;
}

/** Fire a native notification (no-op for null specs and unsigned dev builds). */
export function showNotification(spec: NotificationSpec | null): void {
  if (!spec || !supported()) {
    return;
  }

  new Notification(spec).show();
}

export function notifyDbDown(projectName: string): void {
  if (!supported()) {
    return;
  }

  new Notification({ title: "Postgres unreachable", body: `${projectName}: is the database running?` }).show();
}
