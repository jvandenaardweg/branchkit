/**
 * Thin electron wrapper around launch-at-login. The OS is the single source of truth
 * (nothing persisted in config): reads go through `app.getLoginItemSettings()`, writes
 * through `app.setLoginItemSettings()`. Pure logic lives in login-item-model.ts.
 */
import { app } from "electron";

import type { LoginItemState } from "../shared/api";
import { toLoginItemState, UNSUPPORTED_LOGIN_ITEM } from "./login-item-model";

export function getLoginItemState(): LoginItemState {
  if (!app.isPackaged) {
    return UNSUPPORTED_LOGIN_ITEM;
  }
  try {
    return toLoginItemState(app.getLoginItemSettings());
  } catch (error) {
    console.error("getLoginItemSettings failed:", error);
    return UNSUPPORTED_LOGIN_ITEM;
  }
}

export function setOpenAtLogin(openAtLogin: boolean): LoginItemState {
  // Never register the bare Electron dev binary as a login item.
  if (!app.isPackaged) {
    return UNSUPPORTED_LOGIN_ITEM;
  }
  try {
    app.setLoginItemSettings({ openAtLogin });
  } catch (error) {
    // Fall through to the re-read: the returned state reflects what the OS accepted.
    console.error("setLoginItemSettings failed:", error);
  }
  return getLoginItemState();
}

/** False on a failed read so a broken OS query degrades to "show the window", never an invisible app. */
export function wasOpenedAtLoginLaunch(): boolean {
  try {
    return app.getLoginItemSettings().wasOpenedAtLogin === true;
  } catch (error) {
    console.error("getLoginItemSettings failed:", error);
    return false;
  }
}
