/**
 * Pure launch-at-login logic — no `electron` import so it is unit-testable in plain
 * node (the same split as tray-model.ts / tray.ts). The electron glue lives in
 * login-items.ts.
 */
import type { LoginItemState } from "../shared/api";

interface StartHiddenInput {
  argv: string[];
  env: Record<string, string | undefined>;
  /** PGWT_SMOKE runs assert against a visible window — never start those hidden. */
  smoke: boolean;
  wasOpenedAtLogin: boolean;
}

/**
 * Should this launch skip creating the window (tray-only start)? True only for login
 * launches — plus the `--hidden` flag / PGWT_START_HIDDEN=1 overrides, which exist so
 * the hidden path is testable without logging out (dev: env var; packaged: flag).
 */
export function shouldStartHidden({ argv, env, smoke, wasOpenedAtLogin }: StartHiddenInput): boolean {
  if (smoke) {
    return false;
  }
  return wasOpenedAtLogin || argv.includes("--hidden") || env.PGWT_START_HIDDEN === "1";
}

/**
 * Map Electron's `getLoginItemSettings()` result onto the renderer-facing state.
 * Electron reports `openAtLogin: false` while the item is pending approval, so the
 * two fields together let the UI render "checked, waiting for approval".
 */
export function toLoginItemState(settings: { openAtLogin: boolean; status?: string }, isPackaged: boolean): LoginItemState {
  return {
    supported: isPackaged,
    openAtLogin: settings.openAtLogin,
    requiresApproval: settings.status === "requires-approval",
  };
}
