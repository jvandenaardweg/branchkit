/**
 * Shared domain types — the contract between the main process, the preload bridge,
 * and the renderer. Its only runtime code is renderer-safe (the re-exported
 * provisioning default and the pure snapshotRebuildKind helper), so it is safe to
 * include from every layer (including the browser renderer).
 */

// ---------------------------------------------------------------------------
// Project configuration
// ---------------------------------------------------------------------------

// The validation-bearing config types (ProjectInput, MigrationSettings, MigrationType,
// ProvisioningSettings) and the provisioning default are owned by @branchkit/core's
// project schema — the single source of validation truth shared by the renderer's
// react-hook-form resolver and the main process. Re-exported here (types + the one
// value) so every layer keeps a single import surface, like the naming/injection types.
import type {
  AutoFetchIntervalMinutes,
  DrizzleMigrateStrategy,
  MigrationSettings,
  MigrationType,
  PrismaMigrateStrategy,
  ProjectInput,
  ProvisioningSettings,
} from "@branchkit/core/project-schema";

export { DEFAULT_PROVISIONING } from "@branchkit/core/project-schema";
export type {
  AutoFetchIntervalMinutes,
  DrizzleMigrateStrategy,
  MigrationSettings,
  MigrationType,
  PrismaMigrateStrategy,
  ProjectInput,
  ProvisioningSettings,
};

// Injection types are owned by @branchkit/core (the injector runs there, shared
// with the CLI); re-exported like the naming/provenance types below. The source is
// the dependency-free injection-settings module, so this stays renderer-safe.
import type { InjectionFormat, InjectionMode, InjectionSettings } from "@branchkit/core/injection-settings";

export type { InjectionFormat, InjectionMode, InjectionSettings };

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
  /** Opt-in background `git fetch origin` cadence in minutes (0 = off), keeping origin-drift surfaces fresh. */
  autoFetchIntervalMinutes: AutoFetchIntervalMinutes;
  /** Absolute path to the managed git repo (all git ops run with -C repoDir). */
  repoDir: string;
}

/** Everything about a project except the secret — safe to send to the renderer. */
export type ProjectSummary = Omit<ProjectConfig, "baseConnectionString"> & {
  /** Whether a connection secret is stored (never the value itself). */
  hasConnection: boolean;
};

/** Native folder pick + main-process repo inspection (first-run setup). */
export interface RepoDirPick {
  /** basename(path) — prefill for the project name. */
  defaultName: string;
  /** Sole locally-hosted postgres:// URL found across the repo's curated env files, if unambiguous; prefills the connection input. */
  detectedConnection?: string;
  /** Repo-relative path of the Drizzle migrations dir found by searching the repo; null → default adapter "none". */
  drizzleMigrationsPath: string | null;
  isGitRepo: boolean;
  path: string;
  /** Repo-relative path of the Prisma migrations dir found by searching the repo; null → default adapter "none". */
  prismaMigrationsPath: string | null;
}

// Owned by @branchkit/node/pg-client (the connection tester runs there, shared with
// nothing renderer-side at runtime); type-only re-export keeps this file import-safe
// from the sandboxed renderer.
export type { TestConnectionResult } from "@branchkit/node/pg-client";

// ---------------------------------------------------------------------------
// Topology
// ---------------------------------------------------------------------------

// Data-diff types are owned by @branchkit/core/data-diff (the engine runs in main,
// shared with the CLI); type-only, so no runtime from the engine module reaches the
// renderer bundle. The pure dataDiffSummaryLine helper the renderer consumes lives
// in @branchkit/core/promote-presentation, the renderer-safe presentation module.
import type {
  DataDiff,
  DataDiffProgress,
  DataDiffRowPage,
  DataDiffTableRef,
  RowDiff,
  RowDiffBucket,
  TableDataDiff,
  TableDiffMode,
  TableDiffStatus,
  TableRowCounts,
} from "@branchkit/core/data-diff";
import type {
  MigrationDiff,
  MigrationDiffCounts,
  MigrationRelation,
  MigrationSqlSummary,
  SqlSeverity,
  SqlStatement,
} from "@branchkit/core/migration-sql";
import type { CollationMismatch, MigrationStatus, SnapshotDrift } from "@branchkit/core/promote-presentation";
import type { SnapshotDataFreshness } from "@branchkit/core/snapshot-freshness";
// Naming/migration/provenance/drift types are owned by @branchkit/core so the read
// side (this contract) can never drift from the write side (setDbComment / the naming
// helpers / the migration assessment). Imported for local use and re-exported so every
// layer keeps a single import surface. These are type-only — no runtime dependency
// reaches the renderer bundle (the migration-sql module is itself pure/dependency-free).
import type { MainCheckoutDrift, MigrationState } from "@branchkit/core/worktree-migrations";
import type { NamingConfig as NamingSettings } from "@branchkit/core/worktree-naming";
import type { DbMeta, ManagedDb } from "@branchkit/core/worktree-ops";

export type {
  CollationMismatch,
  DataDiff,
  DataDiffProgress,
  DataDiffRowPage,
  DataDiffTableRef,
  DbMeta,
  MainCheckoutDrift,
  MigrationDiff,
  MigrationDiffCounts,
  MigrationRelation,
  MigrationSqlSummary,
  MigrationState,
  MigrationStatus,
  NamingSettings,
  RowDiff,
  RowDiffBucket,
  SnapshotDataFreshness,
  SnapshotDrift,
  SqlSeverity,
  SqlStatement,
  TableDataDiff,
  TableDiffMode,
  TableDiffStatus,
  TableRowCounts,
};

export interface BaseLikeNode {
  /** Recorded vs actual collation library version when they differ; null in sync or on PG < 15. */
  collationMismatch: CollationMismatch | null;
  connectionString: string;
  connections: number;
  /** Snapshot only: whether base has rows written since the snapshot was taken; null for base. */
  dataFreshness: SnapshotDataFreshness | null;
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

/** A worktree-clone database whose worktree or branch is gone for certain. */
export interface OrphanNode {
  connectionString: string;
  /** Active connections; the drop UI warns these will be terminated. */
  connections: number;
  /** Provenance comment; `protectedAt` marks the database pinned. */
  meta: DbMeta;
  name: string;
  sizeLabel: string;
}

/** A worktree-clone database no worktree of this clone uses, but that may still be in use: never swept, dropped only by hand. */
export interface UnclaimedNode extends OrphanNode {
  /** Why nobody can say that it is left over. */
  doubt: string;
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

export interface BaseMigrationStatus {
  /** Whether the adapter has a configured migrate command. */
  canMigrate: boolean;
  /** Path of a worktree with the default branch checked out; null if none exists. */
  defaultBranchWorktreePath: string | null;
  /** Migrations committed on the default branch but not applied in the base DB. */
  pending: string[];
}

/**
 * Outcome of the most recent `git fetch origin` the app ran for a project (background
 * timer or the manual Fetch now action). Kept in main's in-memory registry and merged
 * into every pushed TopologyGraph; lost on restart. A failed attempt never clobbers
 * FETCH_HEAD, so `MainCheckoutStatus.lastFetchedAt` keeps showing the last-good age.
 */
export interface OriginFetchAttempt {
  /** When the attempt finished (epoch ms). */
  at: number;
  /** Git's error message when the attempt failed; null on success. */
  error: string | null;
  ok: boolean;
}

/** The main checkout's migration drift vs origin's default branch (as last fetched). */
export interface MainCheckoutStatus {
  /** Origin's default branch ref, e.g. "origin/main". */
  defaultBranch: string;
  drift: MainCheckoutDrift;
  /** When the repo last fetched (FETCH_HEAD mtime, epoch ms); null when it never has. */
  lastFetchedAt: number | null;
}

export interface TopologyGraph {
  backups: BackupNode[];
  base: BaseLikeNode | null;
  /** Migration status of the base database relative to the default branch. */
  baseMigrationStatus: BaseMigrationStatus | null;
  /** Reason the topology could not be built (reachable=false). */
  error?: string;
  /** Main checkout vs origin drift; null when origin state is unresolvable or untracked. */
  mainCheckoutStatus: MainCheckoutStatus | null;
  /** Databases that are left over for certain (empty when unreachable). */
  orphans: OrphanNode[];
  /** Last app-run fetch attempt, merged in by topology-service; absent from raw buildTopology output. */
  originFetch?: OriginFetchAttempt | null;
  /** Whether Postgres was reachable; false surfaces a friendly banner. */
  reachable: boolean;
  snapshot: BaseLikeNode | null;
  /** Live snapshot-rebuild state, merged in by topology-service; absent from raw buildTopology output. */
  snapshotState?: SnapshotRunState | null;
  /** Databases no worktree here uses, but another clone may, for one (empty when unreachable). */
  unclaimed: UnclaimedNode[];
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
  | "fetchOrigin"
  | "migrateBase"
  | "promote"
  | "purgeProject"
  | "refresh"
  | "repairCollation"
  | "restoreBackup"
  | "sweepOrphans";

export interface ActionRequest {
  /** dropOrphan only: the user was told why the database may still be in use, and wants it dropped anyway. */
  acceptDoubt?: boolean;
  /**
   * Backup or orphan database name; required for dropBackup/restoreBackup/dropOrphan. For create/drop/promote the
   * one that the user was asked about: the worktree can be on another branch, with another database, by the time they answer.
   */
  dbName?: string;
  kind: ActionKind;
  /** dropOrphan only: nobody was asked, so a database with rows that are nowhere else is kept. */
  unattended?: boolean;
  /** Absolute worktree path; required for create/ensure/drop/promote. */
  worktreePath?: string;
}

/**
 * Action progress events ARE core's operation events (type-only re-export, per
 * this module's rule) — so new core event kinds (step:*, progress) reach every
 * renderer surface without a re-declared union drifting out of sync.
 */
export type ActionEvent = import("@branchkit/core/pg-ports").WorktreeOpEvent;
export type ActionEventType = ActionEvent["type"];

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

/**
 * A dry-run of file-mode injection against a project's primary worktree, for the
 * edit form's live "we'd write X" hint. Advisory: each branch worktree detects
 * independently at provision time, so this previews the representative case.
 */
export interface InjectionPreview {
  format: InjectionFormat;
  /** The env file auto-detect would write (relative to the worktree root). */
  targetFile: string;
  /** True when no known env file exists yet, so injection would create targetFile. */
  willCreate: boolean;
  /** The primary worktree the preview was computed against (basename), for the hint. */
  worktreeName: string;
}

/**
 * One database the purgeProject action would drop, for the delete-project dialog.
 * Advisory only — execution re-enumerates the catalog at run time. Core owns the
 * shape (including the pinned verdict) so the dialog can never disagree with the
 * destructive ops about what "pinned" means.
 */
export type PurgePreviewEntry = ManagedDb;

// Owned by @branchkit/node/git (the prune preview is computed there); type-only
// re-export keeps this file import-safe from the sandboxed renderer.
export type { StaleWorktree } from "@branchkit/node/git";
