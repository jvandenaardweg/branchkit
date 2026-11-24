import { BrowserWindow } from "electron";

/** Send one push message to every live renderer window (destroyed windows are skipped). */
export function broadcastToWindows(channel: string, ...args: unknown[]): void {
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) {
      win.webContents.send(channel, ...args);
    }
  }
}
