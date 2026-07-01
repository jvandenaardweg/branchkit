export type MigrationState = "ahead" | "behind" | "in_sync" | "pending" | "unknown";

/** Provenance metadata stored as a JSON comment on each database (COMMENT ON DATABASE). */
export interface DbMeta {
  clonedAt?: string;
  clonedFrom?: string;
  promotedAt?: string;
  promotedFrom?: string;
  snapshotAt?: string;
}

/** A raw row from the Postgres catalog query. */
export interface CatalogDb {
  comment: string | null;
  connections: number;
  name: string;
  sizeBytes: number;
}

/** A worktree as reported by `git worktree list`. */
export interface WorktreeInfo {
  branch: string | null;
  head: string;
  isMain: boolean;
  path: string;
}

export interface MigrationStatus {
  ahead: string[];
  /** On main's disk but not applied here and not even present as a file in this worktree — blocks promote. */
  behind: string[];
  pending: string[];
  promotable: boolean;
  state: MigrationState;
}

/**
 * Snapshot DB migration drift relative to base, in both directions. Only "in sync"
 * when both counts are zero. Either side being non-zero means a refresh is due:
 *  - `behind`: migrations base has that snapshot lacks (snapshot is outdated).
 *  - `ahead`: migrations snapshot has that base lacks (stale snapshot, e.g. base was
 *    reverted/cleaned after the snapshot was taken).
 */
export interface SnapshotDrift {
  ahead: number;
  behind: number;
}

export interface BaseLikeNode {
  connectionString: string;
  connections: number;
  /** Snapshot drift vs base in both directions. Only set for the snapshot node; null otherwise/unknown. */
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
  devPort: number | null;
  dirtyCount: number;
  isCurrent: boolean;
  lastCommitAt: number | null;
  lastCommitRelative: string | null;
  lastCommitSubject: string | null;
  meta: DbMeta;
  migrations: MigrationStatus;
  path: string;
  sizeLabel: string;
  /** Other branches that map to the same dev database name (slug collision). */
  slugCollisionBranches: string[];
}

export interface TopologyGraph {
  backups: BackupNode[];
  base: BaseLikeNode | null;
  generatedAt: string;
  snapshot: BaseLikeNode | null;
  worktrees: WorktreeNode[];
}
