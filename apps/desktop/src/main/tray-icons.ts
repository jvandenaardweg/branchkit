import { join } from "node:path";

import type { StatusTone } from "@pg-worktrees/core/promote-presentation";
import { app, type NativeImage, nativeImage } from "electron";

/** Directory holding the tray icon assets (packaged vs dev), mirroring pgBinDir(). */
function trayResDir(): string {
  return app.isPackaged ? join(process.resourcesPath, "tray") : join(app.getAppPath(), "resources", "tray");
}

/**
 * The menu-bar icon: the app's "stack" glyph with a corner status dot tinted by `tone`.
 * Because the dot is coloured the image is NOT a template image, so we pick a glyph baked
 * for the current menu-bar appearance (`isDark`). `createFromPath` loads the sibling `@2x`
 * asset on Retina.
 */
export function trayStatusIcon(tone: StatusTone, isDark: boolean): NativeImage {
  const theme = isDark ? "dark" : "light";
  return nativeImage.createFromPath(join(trayResDir(), `stack-${tone}-${theme}.png`));
}
