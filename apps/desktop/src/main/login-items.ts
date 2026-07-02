/**
 * Thin electron wrapper around launch-at-login. The OS is the single source of truth
 * (nothing persisted in config): reads go through `app.getLoginItemSettings()`, writes
 * through `app.setLoginItemSettings()`. Pure logic lives in login-item-model.ts.
 */
import { app } from "electron";
import type { LoginItemState } from "../shared/api";
import { toLoginItemState } from "./login-item-model";

const UNSUPPORTED: LoginItemState = { supported: false, openAtLogin: false, requiresApproval: false };

export function getLoginItemState(): LoginItemState {
  if (!app.isPackaged) {
    return UNSUPPORTED;
  }
  try {
    return toLoginItemState(app.getLoginItemSettings(), true);
  } catch {
    return UNSUPPORTED;
  }
}

export function setOpenAtLogin(openAtLogin: boolean): LoginItemState {
  // Never register the bare Electron dev binary as a login item.
  if (!app.isPackaged) {
    return UNSUPPORTED;
  }
  try {
    app.setLoginItemSettings({ openAtLogin });
  } catch {
    // fall through to the re-read: the returned state reflects what the OS accepted
  }
  return getLoginItemState();
}

/** False on a failed read so a broken OS query degrades to "show the window", never an invisible app. */
export function wasOpenedAtLoginLaunch(): boolean {
  try {
    return app.getLoginItemSettings().wasOpenedAtLogin === true;
  } catch {
    return false;
  }
}
