/**
 * Pure launch-at-login logic — no `electron` import so it is unit-testable in plain
 * node (the same split as tray-model.ts / tray.ts). The electron glue lives in
 * login-items.ts.
 */
import type { LoginItemState } from "../shared/api";

interface StartHiddenInput {
  argv: string[];
  env: Record<string, string | undefined>;
  wasOpenedAtLogin: boolean;
}

/**
 * Should this launch skip creating the window (tray-only start)? True for login
 * launches, and for the `--hidden` flag / BRANCHKIT_START_HIDDEN=1 overrides, which exist
 * so the hidden path is testable without logging out (dev: env var; packaged: flag).
 */
export function shouldStartHidden({ argv, env, wasOpenedAtLogin }: StartHiddenInput): boolean {
  // BRANCHKIT_SMOKE runs assert against a visible window — never start those hidden.
  if (env.BRANCHKIT_SMOKE === "1") {
    return false;
  }

  return wasOpenedAtLogin || argv.includes("--hidden") || env.BRANCHKIT_START_HIDDEN === "1";
}

/**
 * Dev (unpackaged) builds, failed OS reads, and platforms without a login-item API
 * all land here — the toggle is disabled, with reason-specific copy in the UI.
 */
export function unsupportedLoginItem(reason: "dev" | "os" | "platform"): LoginItemState {
  return { status: "unsupported", reason };
}

/**
 * Map Electron's `getLoginItemSettings()` result onto the renderer-facing state.
 * Electron reports `openAtLogin: false` while the item is pending approval, so
 * "pending-approval" is its own status ("checked, waiting for approval" in the UI).
 */
export function toLoginItemState(settings: { openAtLogin: boolean; status?: string }): LoginItemState {
  if (settings.status === "requires-approval") {
    return { status: "pending-approval" };
  }

  return { status: settings.openAtLogin ? "on" : "off" };
}
