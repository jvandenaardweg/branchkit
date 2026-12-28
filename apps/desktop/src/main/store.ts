import type { ConfigStore } from "./config-store";
import { createConfigStore } from "./config-store-electron";

/**
 * Process-wide singleton ConfigStore. Both the IPC handlers and the main-process
 * Tray / TopologyService need the SAME instance (one electron-store, one view of
 * the project list + active-project pointer), so the store must live here rather
 * than as a local `const` inside registerIpc().
 */
let instance: ConfigStore | null = null;

export function getConfigStore(): ConfigStore {
  if (!instance) {
    instance = createConfigStore();
  }

  return instance;
}

/** Eagerly build the store once on app start so later getConfigStore() calls are cheap. */
export function initializeConfigStore(): void {
  getConfigStore();
}
