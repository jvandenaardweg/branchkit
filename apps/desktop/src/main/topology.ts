import type { MigrationAdapter } from "@branchkit/core/adapters/adapter";
import type { LocalBranches } from "@branchkit/core/branch-id";
import { formatSize } from "@branchkit/core/format-size";
import { type MigrationDiffCounts, sumCounts } from "@branchkit/core/migration-sql";
import type { Doubt } from "@branchkit/core/orphans";
import type { PgConnector } from "@branchkit/core/pg-ports";
import { detectCollationMismatch } from "@branchkit/core/promote-presentation";
import { snapshotDataFreshness } from "@branchkit/core/snapshot-freshness";
import { assignWorktreeDbs, dbNameOfBranch, type DbWithMeta, type SeenDb } from "@branchkit/core/worktree-link";
import {
  basePendingMigrations,
  mainCheckoutDrift,
  type MigrationReference,
  readMigrationStatus,
  snapshotDrift,
} from "@branchkit/core/worktree-migrations";
import {
  findSlugCollisions,
  isBackupDbName,
  isWorktreeCloneDbName,
  type NamingConfig,
  parseBackupTimestamp,
} from "@branchkit/core/worktree-naming";
import { parseDbMeta } from "@branchkit/core/worktree-ops";
import type { WorktreeGitInfo, WorktreeInfo } from "@branchkit/node/git";
import type { CatalogDb } from "@branchkit/node/pg-client";

import type {
  BackupNode,
  BaseLikeNode,
  BaseMigrationStatus,
  MainCheckoutStatus,
  MigrationStatus,
  OrphanNode,
  SnapshotDataFreshness,
  SnapshotDrift,
  TopologyGraph,
  UnclaimedNode,
  WorktreeNode,
} from "../shared/domain";
import { cachedMigrationScan } from "./migration-scan-cache";

/** Everything buildTopology needs, injected so it can be unit-tested without a live server. */
export interface TopologyDeps {
  adapter: MigrationAdapter;
  connectionStringForDb(database: string): string;
  connector: PgConnector;
  /** The repo's default branch ref, resolved once per build and passed to every worktree. */
  getDefaultBranchRef(worktreePath: string): Promise<string | null>;
  /** What to go by instead of the primary checkout's files; asked only while its branch has a database of its own. */
  getMainBranch?(mainWorktreePath: string): Promise<MigrationReference["mainBranch"]>;
  /** FETCH_HEAD mtime (epoch ms) — how fresh the origin-tracking state is; null when never fetched. */
  getLastFetchAt(repoDir: string): Promise<number | null>;
  getWorktreeGitInfo(worktreePath: string, baseRef: string | null): Promise<WorktreeGitInfo>;
  listDatabases(): Promise<CatalogDb[]>;
  /** Which of `dbs` no worktree uses: null for one that is left over for certain, else why that can't be said. */
  leftOver(dbs: DbWithMeta[]): Promise<ReadonlyMap<string, Doubt | null>>;
  /** List directory entries on a git ref (for reading migrations from the default branch without checkout). */
  listTreeDirectories(repoDir: string, ref: string, treePath: string): Promise<string[]>;
  /** The same with the files. */
  listTreeEntries(repoDir: string, ref: string, treePath: string): Promise<string[]>;
  /** `token`: the worktree's link token (core worktree-link), when the listing read it. */
  listWorktrees(): Promise<Array<WorktreeInfo & { token?: string | null }>>;
  /** The repo's local branches, so a branch switch is not mistaken for a rename; undefined: unknown. */
  listLocalBranches(): Promise<LocalBranches | undefined>;
  /** `dbs` as this clone has to see them: one that another clone or project still uses is no worktree's here. */
  seenFromClone(dbs: DbWithMeta[]): Promise<SeenDb[]>;
  naming: NamingConfig;
  /** Read a file's content on a git ref (for hash-based adapters reading a committed migration journal). */
  readTreeFile(repoDir: string, ref: string, filePath: string): Promise<string | null>;
}

async function readSnapshotDrift(
  deps: TopologyDeps,
  baseApplied: string[] | null,
  snapshotExists: boolean,
  journalDirs: readonly string[] | undefined
): Promise<SnapshotDrift | null> {
  if (baseApplied === null || !snapshotExists || !deps.adapter.guardsPromote) {
    return null;
  }

  const snapshotApplied = await deps.adapter.listAppliedMigrations(deps.connector, deps.naming.snapshotDbName, journalDirs);

  return snapshotApplied && snapshotDrift(baseApplied, snapshotApplied);
}

/**
 * Severity counts of a worktree's schema diff, for the polled graph — the cheap,
 * cached companion to the on-demand full diff ({@link ./migration-diff}). `null` when
 * the adapter can't supply SQL or the migration state is unknown. Ahead + pending read
 * from the worktree's dir, behind from main's; every read goes through the immutable-
 * folder scan cache, so an in-sync worktree (all sets empty) costs zero reads.
 */
async function migrationDiffCountsFor(
  adapter: MigrationAdapter,
  mainDir: string | null,
  worktreeDir: string,
  migrations: MigrationStatus
): Promise<MigrationDiffCounts | null> {
  if (!migrations.guarded || migrations.state === "unknown") {
    return null;
  }

  const worktreeMigrationsDir = adapter.migrationsDir(worktreeDir);

  if (worktreeMigrationsDir === null) {
    return null;
  }

  const tasks = [...migrations.ahead, ...migrations.pending].map((name) =>
    cachedMigrationScan(worktreeMigrationsDir, name, () => adapter.readMigrationSql(worktreeDir, name))
  );

  const mainMigrationsDir = mainDir === null ? null : adapter.migrationsDir(mainDir);

  if (mainMigrationsDir !== null && mainDir !== null) {
    for (const name of migrations.behind) {
      tasks.push(cachedMigrationScan(mainMigrationsDir, name, () => adapter.readMigrationSql(mainDir, name)));
    }
  }

  const scans = await Promise.all(tasks);

  return sumCounts(scans.map((scan) => scan.counts));
}

export async function buildTopology(deps: TopologyDeps): Promise<TopologyGraph> {
  const { baseDbName, snapshotDbName } = deps.naming;

  let reachable = true;
  let error: string | undefined;

  // Stage 1: the two independent data sources — the Postgres catalog and git's
  // worktree list — with the same per-source degradation as before.
  const [databases, worktrees, localBranches] = await Promise.all([
    deps.listDatabases().catch((err) => {
      reachable = false;
      error = err instanceof Error ? err.message : "Postgres is unreachable";

      return [] as CatalogDb[];
    }),
    // oxlint-disable-next-line branchkit/no-error-as-empty -- the window then shows the databases alone
    deps.listWorktrees().catch(() => [] as WorktreeInfo[]),
    deps.listLocalBranches().catch(() => undefined),
  ]);

  const byName = new Map(databases.map((db) => [db.name, db]));
  // Which database each worktree has: the one linked to it (so a renamed branch keeps
  // its database), else the one its branch derives — core's rule, as the CLIs apply it.
  const listed = worktrees.map((wt) => ({ ...wt, token: "token" in wt ? (wt.token ?? null) : null }));
  const metas = await deps.seenFromClone(databases.map((db) => ({ meta: parseDbMeta(db.comment), name: db.name })));

  const dbByWorktreePath = new Map(
    [...assignWorktreeDbs(listed, metas, deps.naming, localBranches)].map(([dbName, wt]) => [wt.path, dbName])
  );

  const baseDb = byName.get(baseDbName);
  const snapshotDb = byName.get(snapshotDbName);
  const linkedWorktrees = worktrees.filter((wt) => !wt.isMain);
  const mainWorktree = worktrees.find((wt) => wt.isMain);

  // Stage 2: repo-level lookups (resolved once here rather than per worktree).
  // Base applied migrations are fetched once and shared between snapshotDrift and
  // baseMigrationStatus to avoid a redundant database query.
  const baseJournalDirs = mainWorktree ? [mainWorktree.path] : undefined;

  const [baseApplied, mainOnDisk, baseRef, lastFetchedAt] = await Promise.all([
    baseDb && deps.adapter.guardsPromote
      ? deps.adapter.listAppliedMigrations(deps.connector, baseDbName, baseJournalDirs)
      : Promise.resolve(null),
    mainWorktree ? deps.adapter.listOnDiskMigrations(mainWorktree.path) : Promise.resolve([] as string[]),
    mainWorktree ? deps.getDefaultBranchRef(mainWorktree.path) : Promise.resolve(null),
    mainWorktree ? deps.getLastFetchAt(mainWorktree.path) : Promise.resolve(null),
  ]);

  // Its files are what base goes by, unless its branch has a database of its own.
  const mainToken = listed.find((wt) => wt.isMain)?.token ?? null;

  // Stage 2.5: snapshot drift (uses pre-fetched baseApplied, same journalDirs as the
  // base fetch so both lists live in one namespace) + default-branch migrations
  // (adapter-owned, reads committed state via git, not the filesystem).
  const [drift, defaultBranchMigrations, mainBranch] = await Promise.all([
    readSnapshotDrift(deps, baseApplied, Boolean(snapshotDb), baseJournalDirs),
    baseRef && mainWorktree
      ? deps.adapter.listMigrationsOnRef(
          { listTreeDirectories: deps.listTreeDirectories, listTreeEntries: deps.listTreeEntries, readTreeFile: deps.readTreeFile },
          mainWorktree.path,
          baseRef
        )
      : Promise.resolve([] as string[]),
    mainWorktree && mainToken !== null ? deps.getMainBranch?.(mainWorktree.path) : undefined,
  ]);

  // Base migration status: pending = committed on the default branch but not applied.
  const defaultBranch = baseRef?.replace(/^origin\//, "") ?? null;
  const defaultBranchWorktree = defaultBranch ? worktrees.find((wt) => wt.branch === defaultBranch) : null;

  const baseMigrationStatus: BaseMigrationStatus | null = deps.adapter.guardsPromote
    ? {
        canMigrate: deps.adapter.migrateCommand !== null,
        defaultBranchWorktreePath: defaultBranchWorktree?.path ?? null,
        pending: basePendingMigrations(baseApplied, defaultBranchMigrations),
      }
    : null;

  // Origin state is "known" only when the default-branch ref resolved — an empty list
  // from an unresolvable ref must read as unknown, not as "origin has no migrations".
  const originKnown = Boolean(baseRef && mainWorktree && deps.adapter.guardsPromote);
  const originMigrations = originKnown ? defaultBranchMigrations : undefined;

  const mainCheckoutStatus: MainCheckoutStatus | null =
    originKnown && baseRef
      ? { defaultBranch: baseRef, drift: mainCheckoutDrift(mainOnDisk, defaultBranchMigrations), lastFetchedAt }
      : null;

  const reference: MigrationReference = { mainBranch, mainOnDisk, mainWorktreePath: mainWorktree?.path ?? null, originMigrations };

  const makeBaseLike = (db: CatalogDb, nodeDrift: SnapshotDrift | null, dataFreshness: SnapshotDataFreshness | null): BaseLikeNode => ({
    collationMismatch: detectCollationMismatch(db.recordedCollversion, db.actualCollversion),
    connectionString: deps.connectionStringForDb(db.name),
    connections: db.connections,
    dataFreshness,
    drift: nodeDrift,
    exists: true,
    meta: parseDbMeta(db.comment),
    name: db.name,
    sizeLabel: formatSize(db.sizeBytes),
  });

  const base = baseDb ? makeBaseLike(baseDb, null, null) : null;

  const snapshot = snapshotDb
    ? makeBaseLike(snapshotDb, drift, snapshotDataFreshness(parseDbMeta(snapshotDb.comment), baseDb?.writes ?? null))
    : null;

  // Deliberately no per-backup migration lookups here: backups accumulate without
  // bound, so anything per-backup would open one connection each on EVERY poll tick.
  // The restore dialog's "behind main" hint is fetched on demand (backups:behindMain).
  const backups: BackupNode[] = databases
    .filter((db) => isBackupDbName(db.name, deps.naming))
    .map((db): BackupNode => ({
      connectionString: deps.connectionStringForDb(db.name),
      connections: db.connections,
      createdAt: parseBackupTimestamp(db.name, deps.naming),
      name: db.name,
      sizeLabel: formatSize(db.sizeBytes),
    }))
    .sort((a, b) => (b.createdAt ?? "").localeCompare(a.createdAt ?? ""));

  // Judged only when there is something to judge: this runs on every poll.
  const used = new Set(dbByWorktreePath.values());
  const isUnused = databases.some((db) => isWorktreeCloneDbName(db.name, deps.naming) && !used.has(db.name));
  const leftOver = isUnused ? await deps.leftOver(metas) : new Map<string, Doubt | null>();
  const orphans: OrphanNode[] = [];
  const unclaimed: UnclaimedNode[] = [];

  for (const db of databases) {
    const doubt = leftOver.get(db.name);

    // `unknown` says nothing about this database, which a worktree here may well use.
    if (doubt === undefined || doubt?.reason === "unknown" || used.has(db.name)) {
      continue;
    }

    const node: OrphanNode = {
      connectionString: deps.connectionStringForDb(db.name),
      connections: db.connections,
      meta: parseDbMeta(db.comment),
      name: db.name,
      sizeLabel: formatSize(db.sizeBytes),
    };

    if (doubt === null) {
      orphans.push(node);
    } else {
      unclaimed.push({ ...node, doubt: doubt.message });
    }
  }

  const nameOf = (branch: string): string => dbNameOfBranch(branch, metas, deps.naming);

  const slugCollisions = findSlugCollisions(
    linkedWorktrees.flatMap((wt) => (wt.branch ? [wt.branch] : [])),
    nameOf
  );

  const worktreeNodes: WorktreeNode[] = await Promise.all(
    linkedWorktrees.map(async (wt): Promise<WorktreeNode> => {
      // No database yet: the name it would get — unless another worktree holds that name (none).
      const derived = wt.branch ? nameOf(wt.branch) : "";
      const dbName = dbByWorktreePath.get(wt.path) ?? (byName.has(derived) ? "" : derived);
      const db = dbName ? byName.get(dbName) : undefined;
      const dbExists = Boolean(db);

      const [assessment, gitInfo] = await Promise.all([
        readMigrationStatus(
          { connector: deps.connector, migrations: deps.adapter, naming: deps.naming },
          dbExists ? dbName : null,
          wt.path,
          reference
        ),
        deps.getWorktreeGitInfo(wt.path, baseRef),
      ]);

      const migrations: MigrationStatus = { ...assessment, guarded: deps.adapter.guardsPromote };
      const migrationDiffCounts = await migrationDiffCountsFor(deps.adapter, mainWorktree?.path ?? null, wt.path, migrations);
      const collisionGroup = wt.branch ? slugCollisions.get(nameOf(wt.branch)) : undefined;

      return {
        ahead: gitInfo.ahead,
        behind: gitInfo.behind,
        branch: wt.branch,
        connectionString: dbExists ? deps.connectionStringForDb(dbName) : null,
        connections: db?.connections ?? 0,
        dbExists,
        dbName,
        dirtyCount: gitInfo.dirtyCount,
        isCurrent: false,
        lastCommitAt: gitInfo.lastCommitAt,
        lastCommitSubject: gitInfo.lastCommitSubject,
        meta: parseDbMeta(db?.comment ?? null),
        migrationDiffCounts,
        migrations,
        path: wt.path,
        sizeLabel: formatSize(db?.sizeBytes ?? 0),
        slugCollisionBranches: collisionGroup?.filter((branch) => branch !== wt.branch) ?? [],
      };
    })
  );

  return {
    backups,
    base,
    baseMigrationStatus,
    mainCheckoutStatus,
    orphans,
    snapshot,
    worktrees: worktreeNodes,
    reachable,
    error,
    unclaimed,
  };
}
