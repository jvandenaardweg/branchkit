/**
 * Shared domain types — the contract between the main process, the preload bridge,
 * and the renderer. No runtime imports here so it is safe to include from every
 * layer (including the browser renderer).
 */

// ---------------------------------------------------------------------------
// Project configuration
// ---------------------------------------------------------------------------

export interface NamingSettings {
  baseDbName: string;
  snapshotDbName: string;
  devDbPrefix: string;
  backupInfix: string;
}

export type MigrationType = "prisma" | "none";

export interface MigrationSettings {
  type: MigrationType;
  /** Migrations dir relative to a worktree root (prisma only). */
  migrationsPath?: string;
}

export type InjectionMode = "display" | "file";

export interface InjectionSettings {
  mode: InjectionMode;
  /** File to patch, relative to a worktree root (file mode). e.g. ".env". */
  targetFile?: string;
  /** Key to set in that file (file mode). e.g. "DATABASE_URL". */
  key?: string;
}

/** Full per-project config, including the secret connection string (main process only). */
export interface ProjectConfig {
  id: string;
  name: string;
  /** Absolute path to the managed git repo (all git ops run with -C repoDir). */
  repoDir: string;
  /** Secret. Persisted encrypted via safeStorage; maps to DATABASE_URL. */
  baseConnectionString: string;
  naming: NamingSettings;
  migration: MigrationSettings;
  injection: InjectionSettings;
}

/** Everything about a project except the secret — safe to send to the renderer. */
export type ProjectSummary = Omit<ProjectConfig, "baseConnectionString"> & {
  /** Whether a connection secret is stored (never the value itself). */
  hasConnection: boolean;
};

/** Payload to create/update a project (secret optional on update to keep existing). */
export interface ProjectInput {
  name: string;
  repoDir: string;
  baseConnectionString?: string;
  naming: NamingSettings;
  migration: MigrationSettings;
  injection: InjectionSettings;
}

export interface TestConnectionResult {
  ok: boolean;
  /** Present when ok=false. */
  error?: string;
  /** Server version string when reachable. */
  serverVersion?: string;
  /** Whether the role can CREATE DATABASE. */
  canCreateDatabase?: boolean;
  /** Whether the role is superuser (implies terminate + create privileges). */
  isSuperuser?: boolean;
}

// ---------------------------------------------------------------------------
// Topology (ported from apps/worktree-ui/lib/types.ts)
// ---------------------------------------------------------------------------

// Migration/provenance/drift types are owned by @pg-worktrees/core so the read side
// (this contract) can never drift from the write side (setDbComment / the migration
// assessment). Imported for local use below and re-exported so every layer keeps a
// single import surface. These are type-only — no runtime dependency reaches the
// renderer bundle.
import type { MigrationState } from "@pg-worktrees/core/worktree-migrations";
import type { MigrationStatus, SnapshotDrift } from "@pg-worktrees/core/promote-presentation";
import type { DbMeta } from "@pg-worktrees/core/worktree-ops";

export type { DbMeta, MigrationState, MigrationStatus, SnapshotDrift };

export interface BaseLikeNode {
  connectionString: string;
  connections: number;
  drift: SnapshotDrift | null;
  exists: boolean;
  meta: DbMeta;
  name: string;
  sizeLabel: string;
}

export interface BackupNode {
  connectionString: string;
  connections: number;
  createdAt: string | null;
  name: string;
  sizeLabel: string;
}

export interface WorktreeNode {
  ahead: number | null;
  behind: number | null;
  branch: string | null;
  connectionString: string | null;
  connections: number;
  dbExists: boolean;
  dbName: string;
  dirtyCount: number;
  isCurrent: boolean;
  lastCommitAt: number | null;
  lastCommitRelative: string | null;
  lastCommitSubject: string | null;
  meta: DbMeta;
  migrations: MigrationStatus;
  path: string;
  sizeLabel: string;
  slugCollisionBranches: string[];
}

export interface TopologyGraph {
  backups: BackupNode[];
  base: BaseLikeNode | null;
  generatedAt: string;
  snapshot: BaseLikeNode | null;
  worktrees: WorktreeNode[];
  /** Whether Postgres was reachable; false surfaces a friendly banner. */
  reachable: boolean;
  /** Reason the topology could not be built (reachable=false). */
  error?: string;
}

// ---------------------------------------------------------------------------
// Actions
// ---------------------------------------------------------------------------

export type ActionKind = "backup" | "create" | "drop" | "dropBackup" | "promote" | "refresh";

export interface ActionRequest {
  kind: ActionKind;
  /** Absolute worktree path; required for create/drop/promote. */
  worktreePath?: string;
  /** Backup database name; required for dropBackup. */
  dbName?: string;
}

export type ActionEventType = "error" | "exit" | "log" | "start";

export interface ActionEvent {
  type: ActionEventType;
  data: string;
}

/** Result of injecting a per-worktree connection string after a create. */
export interface InjectionResult {
  connectionString: string;
  /** File that was written (file mode), if any. */
  wroteFile?: string;
}
