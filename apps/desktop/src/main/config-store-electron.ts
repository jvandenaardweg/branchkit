import { randomUUID } from "node:crypto";

import { safeStorage } from "electron";
import Store from "electron-store";

import { DEFAULT_REFRESH_INTERVAL_MS } from "../shared/api";
import { ConfigStore, type ProjectsPersistence, type SecretBox, type StoredProject } from "./config-store";

interface Schema {
  /** Automatic background download + install-on-quit; on by default. */
  autoUpdateEnabled: boolean;
  /** Last project the user viewed; drives the tray + the single topology poll. */
  lastActiveProjectId: string | null;
  projects: StoredProject[];
  /** App-wide topology refresh interval in ms (foreground poll cadence); 8s by default. */
  refreshIntervalMs: number;
}

/** The production ConfigStore: electron-store on disk + safeStorage (OS keychain) secrets. */
export function createConfigStore(): ConfigStore {
  const store = new Store<Schema>({
    name: "projects",
    defaults: { projects: [], lastActiveProjectId: null, autoUpdateEnabled: true, refreshIntervalMs: DEFAULT_REFRESH_INTERVAL_MS },
  });

  const persistence: ProjectsPersistence = {
    read: () => store.get("projects"),
    write: (projects) => store.set("projects", projects),
    readLastActiveProjectId: () => store.get("lastActiveProjectId"),
    writeLastActiveProjectId: (id) => store.set("lastActiveProjectId", id),
    readAutoUpdateEnabled: () => store.get("autoUpdateEnabled"),
    writeAutoUpdateEnabled: (enabled) => store.set("autoUpdateEnabled", enabled),
    readRefreshIntervalMs: () => store.get("refreshIntervalMs"),
    writeRefreshIntervalMs: (ms) => store.set("refreshIntervalMs", ms),
  };

  const secrets: SecretBox = {
    available: () => safeStorage.isEncryptionAvailable(),
    encrypt: (plain) => safeStorage.encryptString(plain).toString("base64"),
    decrypt: (cipher) => safeStorage.decryptString(Buffer.from(cipher, "base64")),
  };

  return new ConfigStore(persistence, secrets, () => randomUUID());
}
