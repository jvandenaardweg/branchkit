import { randomUUID } from "node:crypto";
import { safeStorage } from "electron";
import Store from "electron-store";
import { ConfigStore, type ProjectsPersistence, type SecretBox, type StoredProject } from "./config-store";

interface Schema {
  projects: StoredProject[];
}

/** The production ConfigStore: electron-store on disk + safeStorage (OS keychain) secrets. */
export function createConfigStore(): ConfigStore {
  const store = new Store<Schema>({ name: "projects", defaults: { projects: [] } });

  const persistence: ProjectsPersistence = {
    read: () => store.get("projects"),
    write: (projects) => store.set("projects", projects),
  };

  const secrets: SecretBox = {
    available: () => safeStorage.isEncryptionAvailable(),
    encrypt: (plain) => safeStorage.encryptString(plain).toString("base64"),
    decrypt: (cipher) => safeStorage.decryptString(Buffer.from(cipher, "base64")),
  };

  return new ConfigStore(persistence, secrets, () => randomUUID());
}
