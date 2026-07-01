import { isAbsolute } from "node:path";
import { assertNamingSafe } from "@pg-worktrees/core/worktree-ops";
import type { ProjectConfig, ProjectInput, ProjectSummary } from "../shared/domain";

/** On-disk shape: identical to ProjectConfig but with the secret encrypted. */
export interface StoredProject {
  /** base64 of safeStorage.encryptString(baseConnectionString), or null. */
  encryptedConnection: string | null;
  id: string;
  injection: ProjectConfig["injection"];
  migration: ProjectConfig["migration"];
  name: string;
  naming: ProjectConfig["naming"];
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

function toSummary(stored: StoredProject): ProjectSummary {
  return {
    id: stored.id,
    name: stored.name,
    repoDir: stored.repoDir,
    naming: stored.naming,
    migration: stored.migration,
    injection: stored.injection,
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
      baseConnectionString: stored.encryptedConnection ? this.secrets.decrypt(stored.encryptedConnection) : "",
    };
  }

  add(input: ProjectInput): ProjectSummary {
    validate(input);
    const stored: StoredProject = {
      id: this.makeId(),
      name: input.name.trim(),
      repoDir: input.repoDir.trim(),
      naming: input.naming,
      migration: input.migration,
      injection: input.injection,
      encryptedConnection: input.baseConnectionString ? this.encrypt(input.baseConnectionString) : null,
    };
    const projects = this.persistence.read();
    projects.push(stored);
    this.persistence.write(projects);
    return toSummary(stored);
  }

  update(id: string, input: ProjectInput): ProjectSummary {
    validate(input);
    const projects = this.persistence.read();
    const index = projects.findIndex((p) => p.id === id);
    if (index === -1) {
      throw new Error(`project not found: ${id}`);
    }
    const existing = projects[index];
    // A blank/absent connection string on update keeps the stored secret.
    const encryptedConnection = input.baseConnectionString ? this.encrypt(input.baseConnectionString) : existing.encryptedConnection;
    const updated: StoredProject = {
      id,
      name: input.name.trim(),
      repoDir: input.repoDir.trim(),
      naming: input.naming,
      migration: input.migration,
      injection: input.injection,
      encryptedConnection,
    };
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

  private encrypt(plain: string): string {
    if (!this.secrets.available()) {
      throw new Error("secure storage is unavailable — cannot persist the connection secret");
    }
    return this.secrets.encrypt(plain);
  }
}
