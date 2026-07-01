import type { MigrationAdapter } from "@pg-worktrees/core/migration-adapter";
import type { PgConnector } from "@pg-worktrees/core/pg-ports";
import { assessMigrationStatus, migrationsBehind } from "@pg-worktrees/core/worktree-migrations";
import { devDbNameForBranch, findSlugCollisions, type NamingConfig, parseBackupTimestamp } from "@pg-worktrees/core/worktree-naming";
import type { BackupNode, DbMeta, MigrationStatus, SnapshotDrift, TopologyGraph, WorktreeNode } from "../shared/domain";
import type { CatalogDb } from "./pg-client";
import type { WorktreeGitInfo, WorktreeInfo } from "./git";

/** Everything buildTopology needs, injected so it can be unit-tested without a live server. */
export interface TopologyDeps {
  naming: NamingConfig;
  adapter: MigrationAdapter;
  connector: PgConnector;
  listDatabases(): Promise<CatalogDb[]>;
  listWorktrees(): Promise<WorktreeInfo[]>;
  getMainWorktreeRoot(): Promise<string>;
  getWorktreeGitInfo(worktreePath: string): Promise<WorktreeGitInfo>;
  connectionStringForDb(database: string): string;
}

function formatSize(bytes: number): string {
  if (!bytes) {
    return "0 B";
  }
  const units = ["B", "KB", "MB", "GB", "TB"];
  const exponent = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
  const value = bytes / 1024 ** exponent;
  return `${value.toFixed(value >= 100 || exponent === 0 ? 0 : 1)} ${units[exponent]}`;
}

function parseMeta(comment: string | null): DbMeta {
  if (!comment) {
    return {};
  }
  try {
    const parsed = JSON.parse(comment);
    return typeof parsed === "object" && parsed !== null ? (parsed as DbMeta) : {};
  } catch {
    return {};
  }
}

async function snapshotDrift(deps: TopologyDeps, baseExists: boolean, snapshotExists: boolean): Promise<SnapshotDrift | null> {
  if (!baseExists || !snapshotExists || !deps.adapter.guardsPromote) {
    return null;
  }
  const [baseApplied, snapshotApplied] = await Promise.all([
    deps.adapter.listAppliedMigrations(deps.connector, deps.naming.baseDbName),
    deps.adapter.listAppliedMigrations(deps.connector, deps.naming.snapshotDbName),
  ]);
  if (baseApplied === null || snapshotApplied === null) {
    return null;
  }
  return {
    ahead: migrationsBehind(snapshotApplied, baseApplied).length,
    behind: migrationsBehind(baseApplied, snapshotApplied).length,
  };
}

async function migrationStatusFor(
  deps: TopologyDeps,
  dbExists: boolean,
  dbName: string,
  mainOnDisk: string[],
  worktreeOnDisk: string[]
): Promise<MigrationStatus> {
  const applied = dbExists ? await deps.adapter.listAppliedMigrations(deps.connector, dbName) : null;
  const assessment = assessMigrationStatus({ applied, dbExists, mainOnDisk, worktreeOnDisk });
  return { ...assessment, guarded: deps.adapter.guardsPromote };
}

export async function buildTopology(deps: TopologyDeps): Promise<TopologyGraph> {
  const { baseDbName, snapshotDbName, backupInfix } = deps.naming;

  let databases: CatalogDb[] = [];
  let reachable = true;
  let error: string | undefined;
  try {
    databases = await deps.listDatabases();
  } catch (err) {
    reachable = false;
    error = err instanceof Error ? err.message : "Postgres is unreachable";
  }

  const worktrees = await deps.listWorktrees().catch(() => [] as WorktreeInfo[]);
  const byName = new Map(databases.map((db) => [db.name, db]));

  const baseDb = byName.get(baseDbName);
  const snapshotDb = byName.get(snapshotDbName);
  const drift = await snapshotDrift(deps, Boolean(baseDb), Boolean(snapshotDb));

  const base = baseDb
    ? {
        connectionString: deps.connectionStringForDb(baseDbName),
        connections: baseDb.connections,
        drift: null,
        exists: true,
        meta: parseMeta(baseDb.comment),
        name: baseDbName,
        sizeLabel: formatSize(baseDb.sizeBytes),
      }
    : null;

  const snapshot = snapshotDb
    ? {
        connectionString: deps.connectionStringForDb(snapshotDbName),
        connections: snapshotDb.connections,
        drift,
        exists: true,
        meta: parseMeta(snapshotDb.comment),
        name: snapshotDbName,
        sizeLabel: formatSize(snapshotDb.sizeBytes),
      }
    : null;

  const backups: BackupNode[] = databases
    .filter((db) => db.name.startsWith(`${baseDbName}${backupInfix}`))
    .map((db) => ({
      connectionString: deps.connectionStringForDb(db.name),
      connections: db.connections,
      createdAt: parseBackupTimestamp(db.name, deps.naming),
      name: db.name,
      sizeLabel: formatSize(db.sizeBytes),
    }))
    .sort((a, b) => (b.createdAt ?? "").localeCompare(a.createdAt ?? ""));

  const linkedWorktrees = worktrees.filter((wt) => !wt.isMain);
  const mainWorktree = worktrees.find((wt) => wt.isMain);
  const mainOnDisk = mainWorktree ? await deps.adapter.listOnDiskMigrations(mainWorktree.path) : [];
  const slugCollisions = findSlugCollisions(
    linkedWorktrees.flatMap((wt) => (wt.branch ? [wt.branch] : [])),
    deps.naming
  );

  const worktreeNodes: WorktreeNode[] = await Promise.all(
    linkedWorktrees.map(async (wt): Promise<WorktreeNode> => {
      const dbName = wt.branch ? devDbNameForBranch(wt.branch, deps.naming) : "";
      const db = dbName ? byName.get(dbName) : undefined;
      const dbExists = Boolean(db);
      const worktreeOnDisk = await deps.adapter.listOnDiskMigrations(wt.path);
      const [migrations, gitInfo] = await Promise.all([
        migrationStatusFor(deps, dbExists, dbName, mainOnDisk, worktreeOnDisk),
        deps.getWorktreeGitInfo(wt.path),
      ]);
      const collisionGroup = wt.branch ? slugCollisions.get(devDbNameForBranch(wt.branch, deps.naming)) : undefined;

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
        lastCommitRelative: gitInfo.lastCommitRelative,
        lastCommitSubject: gitInfo.lastCommitSubject,
        meta: parseMeta(db?.comment ?? null),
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
    generatedAt: new Date().toISOString(),
    snapshot,
    worktrees: worktreeNodes,
    reachable,
    error,
  };
}
