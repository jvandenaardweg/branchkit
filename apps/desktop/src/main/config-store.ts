import { projectInputSchema } from "@pg-worktrees/core/project-schema";
import { dbNameFromConnectionString } from "@pg-worktrees/core/worktree-naming";

import { normalizeRefreshIntervalMs } from "../shared/api";
import {
  DEFAULT_PROVISIONING,
  type NamingSettings,
  type ProjectConfig,
  type ProjectInput,
  type ProjectSummary,
  type ProvisioningSettings,
} from "../shared/domain";

/** On-disk shape: identical to ProjectConfig but with the secret encrypted. */
export interface StoredProject {
  /** base64 of safeStorage.encryptString(baseConnectionString), or null. */
  encryptedConnection: string | null;
  id: string;
  injection: ProjectConfig["injection"];
  migration: ProjectConfig["migration"];
  name: string;
  naming: ProjectConfig["naming"];
  /** Absent on projects stored before provisioning settings existed. */
  provisioning?: ProvisioningSettings;
  repoDir: string;
}

/** Reversible secret encryption (safeStorage in prod, a fake in tests). */
export interface SecretBox {
  available(): boolean;
  decrypt(cipher: string): string;
  encrypt(plain: string): string;
}

/** Persistence for the project list (electron-store in prod, in-memory in tests). */
export interface ProjectsPersistence {
  read(): StoredProject[];
  /** Whether updates download + install-on-quit automatically (defaults to true when unset). */
  readAutoUpdateEnabled?(): boolean;
  /** The last project the user viewed; drives the tray + the single topology poll. */
  readLastActiveProjectId?(): string | null;
  /** The app-wide topology refresh interval in ms (foreground poll cadence). */
  readRefreshIntervalMs?(): number;
  write(projects: StoredProject[]): void;
  writeAutoUpdateEnabled?(enabled: boolean): void;
  writeLastActiveProjectId?(id: string | null): void;
  writeRefreshIntervalMs?(ms: number): void;
}

/** Generates ids; injectable so tests are deterministic. */
export type IdFactory = () => string;

function buildStored(input: ProjectInput, naming: NamingSettings, encryptedConnection: string | null, id: string): StoredProject {
  return {
    id,
    name: input.name.trim(),
    repoDir: input.repoDir.trim(),
    naming,
    migration: input.migration,
    injection: input.injection,
    provisioning: input.provisioning,
    encryptedConnection,
  };
}

function toSummary(stored: StoredProject): ProjectSummary {
  return {
    id: stored.id,
    name: stored.name,
    repoDir: stored.repoDir,
    naming: stored.naming,
    migration: stored.migration,
    injection: stored.injection,
    provisioning: stored.provisioning ?? DEFAULT_PROVISIONING,
    hasConnection: Boolean(stored.encryptedConnection),
  };
}

/**
 * Guard a project input against the shared schema — the same rules the renderer's
 * react-hook-form resolver enforces, so the app can never predict a verdict the store
 * disagrees with. `add`/`update` run `resolveNaming` first, so the schema sees the
 * derived base DB name. Taking the first issue preserves the historical
 * single-message-to-the-renderer behavior.
 */
function validate(input: ProjectInput): void {
  const result = projectInputSchema.safeParse(input);
  if (!result.success) {
    throw new Error(result.error.issues[0].message);
  }
}

export class ConfigStore {
  private readonly persistence: ProjectsPersistence;
  private readonly secrets: SecretBox;
  private readonly makeId: IdFactory;

  constructor(persistence: ProjectsPersistence, secrets: SecretBox, makeId: IdFactory) {
    this.persistence = persistence;
    this.secrets = secrets;
    this.makeId = makeId;
  }

  list(): ProjectSummary[] {
    return this.persistence.read().map(toSummary);
  }

  /** Full config including the decrypted secret — main-process only. */
  get(id: string): ProjectConfig | null {
    const stored = this.persistence.read().find((p) => p.id === id);
    if (!stored) {
      return null;
    }
    return {
      id: stored.id,
      name: stored.name,
      repoDir: stored.repoDir,
      naming: stored.naming,
      migration: stored.migration,
      injection: stored.injection,
      provisioning: stored.provisioning ?? DEFAULT_PROVISIONING,
      baseConnectionString: stored.encryptedConnection ? this.secrets.decrypt(stored.encryptedConnection) : "",
    };
  }

  add(input: ProjectInput): ProjectSummary {
    const naming = this.resolveNaming(input);
    validate({ ...input, naming });
    const stored = buildStored(input, naming, input.baseConnectionString ? this.encrypt(input.baseConnectionString) : null, this.makeId());
    const projects = this.persistence.read();
    projects.push(stored);
    this.persistence.write(projects);
    return toSummary(stored);
  }

  update(id: string, input: ProjectInput): ProjectSummary {
    const projects = this.persistence.read();
    const index = projects.findIndex((p) => p.id === id);
    if (index === -1) {
      throw new Error(`project not found: ${id}`);
    }
    const existing = projects[index];
    const naming = this.resolveNaming(input, existing);
    validate({ ...input, naming });
    // A blank/absent connection string on update keeps the stored secret.
    const encryptedConnection = input.baseConnectionString ? this.encrypt(input.baseConnectionString) : existing.encryptedConnection;
    const updated = buildStored(input, naming, encryptedConnection, id);
    projects[index] = updated;
    this.persistence.write(projects);
    return toSummary(updated);
  }

  remove(id: string): void {
    const projects = this.persistence.read().filter((p) => p.id !== id);
    this.persistence.write(projects);
  }

  /** The last-viewed project id (restored across launches); null when unset/unsupported. */
  getLastActiveProjectId(): string | null {
    return this.persistence.readLastActiveProjectId?.() ?? null;
  }

  setLastActiveProjectId(id: string | null): void {
    this.persistence.writeLastActiveProjectId?.(id);
  }

  /** Automatic background download + install-on-quit; defaults to on when the store can't read it. */
  getAutoUpdateEnabled(): boolean {
    return this.persistence.readAutoUpdateEnabled?.() ?? true;
  }

  setAutoUpdateEnabled(enabled: boolean): void {
    this.persistence.writeAutoUpdateEnabled?.(enabled);
  }

  /** App-wide topology refresh cadence in ms; normalized to an allowed option (default 8s). */
  getRefreshIntervalMs(): number {
    return normalizeRefreshIntervalMs(this.persistence.readRefreshIntervalMs?.());
  }

  setRefreshIntervalMs(ms: number): void {
    this.persistence.writeRefreshIntervalMs?.(normalizeRefreshIntervalMs(ms));
  }

  /**
   * The base DB name is never taken from the form — it is always the database in
   * the connection string (the new one, or the stored secret when the update
   * leaves the connection blank). Falls back to the input naming when there is no
   * connection to derive from (validate() rejects a connection without a db name).
   */
  private resolveNaming(input: ProjectInput, existing?: StoredProject): NamingSettings {
    const connection =
      input.baseConnectionString || (existing?.encryptedConnection ? this.secrets.decrypt(existing.encryptedConnection) : "");
    const derived = connection ? dbNameFromConnectionString(connection) : null;
    return derived ? { ...input.naming, baseDbName: derived } : input.naming;
  }

  private encrypt(plain: string): string {
    if (!this.secrets.available()) {
      throw new Error("secure storage is unavailable — cannot persist the connection secret");
    }
    return this.secrets.encrypt(plain);
  }
}
