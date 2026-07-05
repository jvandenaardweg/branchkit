/**
 * Shared domain types — the contract between the main process, the preload bridge,
 * and the renderer. No runtime imports here so it is safe to include from every
 * layer (including the browser renderer).
 */

// ---------------------------------------------------------------------------
// Project configuration
// ---------------------------------------------------------------------------

export type MigrationType = "prisma" | "none";

export interface MigrationSettings {
  /** Migrations dir relative to a worktree root (prisma only). */
  migrationsPath?: string;
  type: MigrationType;
}

// Injection types are owned by @pg-worktrees/core (the injector runs there, shared
// with the CLI); re-exported like the naming/provenance types below. The source is
// the dependency-free injection-settings module, so this stays renderer-safe.
import type { InjectionMode, InjectionSettings } from "@pg-worktrees/core/injection-settings";

export type { InjectionMode, InjectionSettings };

/** Automatic provisioning behavior for a project's worktree databases. */
export interface ProvisioningSettings {
  /** Drop a clone when its worktree disappears (protected DBs are never dropped). */
  autoDrop: boolean;
  /** Poll backstop: provision new worktrees the app notices without a database. */
  autoEnsure: boolean;
  /** Notify on auto-provision success (failures always notify). */
  notifyOnSuccess: boolean;
  /** Also provision `<db>_shadow` and inject SHADOW_<key>. */
  shadowDb: boolean;
}

/**
 * The ONE definition of provisioning defaults — read-time default for projects
 * stored before the setting existed, new-project prefill (form + setup screen),
 * and the CLI's app-free fallback all import this. Everything off except success
 * notifications; the automatic behaviors are explicit opt-ins.
 */
export const DEFAULT_PROVISIONING: ProvisioningSettings = {
  autoDrop: false,
  autoEnsure: false,
  notifyOnSuccess: true,
  shadowDb: false,
};

/** Full per-project config, including the secret connection string (main process only). */
export interface ProjectConfig {
  /** Secret. Persisted encrypted via safeStorage; maps to DATABASE_URL. */
  baseConnectionString: string;
  id: string;
  injection: InjectionSettings;
  migration: MigrationSettings;
  name: string;
  naming: NamingSettings;
  provisioning: ProvisioningSettings;
  /** Absolute path to the managed git repo (all git ops run with -C repoDir). */
  repoDir: string;
}

/** Everything about a project except the secret — safe to send to the renderer. */
export type ProjectSummary = Omit<ProjectConfig, "baseConnectionString"> & {
  /** Whether a connection secret is stored (never the value itself). */
  hasConnection: boolean;
};

/** Payload to create/update a project (secret optional on update to keep existing). */
export interface ProjectInput {
  baseConnectionString?: string;
  injection: InjectionSettings;
  migration: MigrationSettings;
  name: string;
  naming: NamingSettings;
  provisioning: ProvisioningSettings;
  repoDir: string;
}

/** Native folder pick + main-process repo inspection (first-run setup). */
export interface RepoDirPick {
  /** basename(path) — prefill for the project name. */
  defaultName: string;
  /** Sole locally-hosted postgres:// URL found across the repo's curated env files, if unambiguous; prefills the connection input. */
  detectedConnection?: string;
  isGitRepo: boolean;
  path: string;
  /** Repo-relative path of the Prisma migrations dir found by searching the repo; null → default adapter "none". */
  prismaMigrationsPath: string | null;
}

export interface TestConnectionResult {
  /** Whether the role can CREATE DATABASE. */
  canCreateDatabase?: boolean;
  /** Migration tool detected in the base DB; absent when the probe couldn't run. */
  detectedMigration?: MigrationType;
  /** Present when ok=false. */
  error?: string;
  /** Whether the role is superuser (implies terminate + create privileges). */
  isSuperuser?: boolean;
  ok: boolean;
  /** Server version string when reachable. */
  serverVersion?: string;
  /** Non-blocking compatibility warning (e.g. server newer than the bundled pg tools). */
  warning?: string;
}

// ---------------------------------------------------------------------------
// Topology (ported from apps/worktree-ui/lib/types.ts)
// ---------------------------------------------------------------------------

import type {
  MigrationDiff,
  MigrationDiffCounts,
  MigrationRelation,
  MigrationSqlSummary,
  SqlSeverity,
  SqlStatement,
} from "@pg-worktrees/core/migration-sql";
import type { CollationMismatch, MigrationStatus, SnapshotDrift } from "@pg-worktrees/core/promote-presentation";
// Naming/migration/provenance/drift types are owned by @pg-worktrees/core so the read
// side (this contract) can never drift from the write side (setDbComment / the naming
// helpers / the migration assessment). Imported for local use and re-exported so every
// layer keeps a single import surface. These are type-only — no runtime dependency
// reaches the renderer bundle (the migration-sql module is itself pure/dependency-free).
import type { MigrationState } from "@pg-worktrees/core/worktree-migrations";
import type { NamingConfig as NamingSettings } from "@pg-worktrees/core/worktree-naming";
import type { DbMeta, ManagedDb } from "@pg-worktrees/core/worktree-ops";

export type {
  CollationMismatch,
  DbMeta,
  MigrationDiff,
  MigrationDiffCounts,
  MigrationRelation,
  MigrationSqlSummary,
  MigrationState,
  MigrationStatus,
  NamingSettings,
  SnapshotDrift,
  SqlSeverity,
  SqlStatement,
};

export interface BaseLikeNode {
  /** Recorded vs actual collation library version when they differ; null in sync or on PG < 15. */
  collationMismatch: CollationMismatch | null;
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

/** A worktree-clone database whose worktree no longer exists. */
export interface OrphanNode {
  connectionString: string;
  /** Active connections; the drop UI warns these will be terminated. */
  connections: number;
  /** Provenance comment; `protectedAt` marks the database pinned. */
  meta: DbMeta;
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
  /** Epoch SECONDS of the last commit (git %ct); renderers format relative labels live. */
  lastCommitAt: number | null;
  lastCommitSubject: string | null;
  meta: DbMeta;
  /** Severity counts of the worktree's schema diff; null when untracked or state unknown. */
  migrationDiffCounts: MigrationDiffCounts | null;
  migrations: MigrationStatus;
  path: string;
  sizeLabel: string;
  slugCollisionBranches: string[];
}

export interface TopologyGraph {
  backups: BackupNode[];
  base: BaseLikeNode | null;
  /** Reason the topology could not be built (reachable=false). */
  error?: string;
  /** Dev databases no live worktree claims (empty when unreachable). */
  orphans: OrphanNode[];
  /** Whether Postgres was reachable; false surfaces a friendly banner. */
  reachable: boolean;
  snapshot: BaseLikeNode | null;
  /** Live snapshot-rebuild state, merged in by topology-service; absent from raw buildTopology output. */
  snapshotState?: SnapshotRunState | null;
  worktrees: WorktreeNode[];
}

// ---------------------------------------------------------------------------
// Actions
// ---------------------------------------------------------------------------

/**
 * A snapshot-rebuilding action's live state. Kept in main's in-memory registry and
 * merged into every pushed TopologyGraph so the window and the tray see the same
 * story regardless of which surface started the run. Failed state is lost on restart.
 */
export type SnapshotRunState =
  | {
      kind: SnapshotRebuildKind;
      runId: string;
      /** Promote only: the worktree being promoted, so every surface can animate source → base. */
      sourceWorktreePath?: string;
      status: "rebuilding";
    }
  | { error: string; kind: SnapshotRebuildKind; status: "failed" };

export type SnapshotRebuildKind = "promote" | "refresh" | "restoreBackup";

/**
 * The ONE place that decides which actions drop + recreate the snapshot DB mid-run
 * (and so must be tracked in {@link SnapshotRunState}). Extend HERE when a new op
 * rebuilds the snapshot — action-service and the snapshot detail both key off it.
 */
export function snapshotRebuildKind(kind: ActionKind): SnapshotRebuildKind | null {
  return kind === "promote" || kind === "refresh" || kind === "restoreBackup" ? kind : null;
}

export type ActionKind =
  | "backup"
  | "create"
  | "drop"
  | "dropBackup"
  | "dropOrphan"
  | "ensure"
  | "promote"
  | "purgeProject"
  | "refresh"
  | "repairCollation"
  | "restoreBackup"
  | "sweepOrphans";

export interface ActionRequest {
  /** Backup or orphan database name; required for dropBackup/restoreBackup/dropOrphan. */
  dbName?: string;
  kind: ActionKind;
  /** Absolute worktree path; required for create/ensure/drop/promote. */
  worktreePath?: string;
}

export type ActionEventType = "error" | "exit" | "log" | "start";

export interface ActionEvent {
  data: string;
  type: ActionEventType;
}

/**
 * The authoritative outcome of an action, resolved from the action:run IPC reply.
 * The same failure is also streamed as error/exit events, but those travel on a
 * separate channel and can lose the ordering race against this reply — renderers
 * must read the outcome from here, not from the event stream.
 */
export interface ActionResult {
  code: 0 | 1;
  /** Failure message; present when code is 1. */
  error?: string;
}

/** Result of injecting a per-worktree connection string after a create. */
export interface InjectionResult {
  connectionString: string;
  /** File that was written (file mode), if any. */
  wroteFile?: string;
}

/**
 * One database the purgeProject action would drop, for the delete-project dialog.
 * Advisory only — execution re-enumerates the catalog at run time. Core owns the
 * shape (including the pinned verdict) so the dialog can never disagree with the
 * destructive ops about what "pinned" means.
 */
export type PurgePreviewEntry = ManagedDb;

/**
 * A worktree git reports as prunable — its recorded directory no longer exists — i.e.
 * exactly what "Prune stale" (`git worktree prune`) removes. The preview shown in that
 * action's confirm dialog. Advisory only: prune re-checks prunability at run time.
 */
export interface StaleWorktree {
  /** Branch the missing worktree had checked out; null when it was detached. */
  branch: string | null;
  /** The recorded worktree path whose directory is gone. */
  path: string;
  /** Git's reason, e.g. "gitdir file points to non-existent location" (may be empty). */
  reason: string;
}
