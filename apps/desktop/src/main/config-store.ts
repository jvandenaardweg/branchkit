import { isAbsolute } from "node:path";
import { dbNameFromConnectionString } from "@pg-worktrees/core/worktree-naming";
import { assertNamingSafe } from "@pg-worktrees/core/worktree-ops";
import type { NamingSettings, ProjectConfig, ProjectInput, ProjectSummary, ProvisioningSettings } from "../shared/domain";

/** Defaults for projects stored before provisioning settings existed (read-time, no migration). */
export const DEFAULT_PROVISIONING: ProvisioningSettings = {
  autoDrop: false,
  autoEnsure: false,
  notifyOnSuccess: true,
  shadowDb: false,
};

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
  /** The last project the user viewed; drives the tray + the single topology poll. */
  readLastActiveProjectId?(): string | null;
  write(projects: StoredProject[]): void;
  writeLastActiveProjectId?(id: string | null): void;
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

function validate(input: ProjectInput): void {
  if (!input.name.trim()) {
    throw new Error("project name is required");
  }
  if (!input.repoDir.trim()) {
    throw new Error("repository directory is required");
  }
  assertNamingSafe(input.naming);
  if (input.baseConnectionString) {
    try {
      // Must be a valid postgres URL; the connector parses it the same way.
      const url = new URL(input.baseConnectionString);
      if (!url.protocol.startsWith("postgres")) {
        throw new Error("connection string must start with postgres://");
      }
    } catch {
      throw new Error("connection string is not a valid postgres:// URL");
    }
    if (!dbNameFromConnectionString(input.baseConnectionString)) {
      throw new Error("connection string must include a database name — it is used as the base database");
    }
  }
  if (input.migration.type === "prisma" && input.migration.migrationsPath !== undefined && !input.migration.migrationsPath.trim()) {
    throw new Error("migrationsPath cannot be blank");
  }
  if (input.injection.mode === "file") {
    if (!input.injection.targetFile?.trim() || !input.injection.key?.trim()) {
      throw new Error("file injection requires both a target file and a key");
    }
    const target = input.injection.targetFile.trim();
    if (isAbsolute(target) || target.split(/[/\\]/).includes("..")) {
      throw new Error("injection target file must be a relative path inside the worktree (no absolute paths or '..')");
    }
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
