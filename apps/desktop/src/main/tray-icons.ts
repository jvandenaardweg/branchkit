import { join } from "node:path";
import { app, type NativeImage, nativeImage } from "electron";

/** Directory holding the tray icon assets (packaged vs dev), mirroring pgBinDir(). */
function trayResDir(): string {
  return app.isPackaged ? join(process.resourcesPath, "tray") : join(app.getAppPath(), "resources", "tray");
}

/**
 * The normal menu-bar icon: a monochrome template image that macOS auto-tints for the
 * light/dark menu bar. `createFromPath` picks up the sibling `@2x` asset on Retina.
 */
export function trayIconNormal(): NativeImage {
  const img = nativeImage.createFromPath(join(trayResDir(), "trayTemplate.png"));
  img.setTemplateImage(true);
  return img;
}

/**
 * The attention icon: a red, NON-template image (template images can't carry colour),
 * shown only for hard blockers (Postgres unreachable or an unsafe promote).
 */
export function trayIconAlert(): NativeImage {
  return nativeImage.createFromPath(join(trayResDir(), "trayAlert.png"));
}
