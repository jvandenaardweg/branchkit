import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { listOnDiskMigrations, migrationsBehind } from "@pg-worktrees/core/worktree-migrations";
import { BACKUP_INFIX, BASE_DB, devDbNameForBranch, findSlugCollisions, parseBackupTimestamp, SNAPSHOT_DB } from "./constants";
import { getCurrentWorktreeRoot, getWorktreeGitInfo, listWorktrees } from "./git";
import { getMigrationStatus } from "./migrations";
import { connectionStringForDb, getAppliedMigrations, listDatabases } from "./pg";
import type { BackupNode, BaseLikeNode, CatalogDb, DbMeta, SnapshotDrift, TopologyGraph, WorktreeNode } from "./types";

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

/** Parse a worktree's .env once into a key/value map (quote- and comment-aware). */
async function readEnv(worktreePath: string): Promise<Map<string, string>> {
  const map = new Map<string, string>();
  let content: string;
  try {
    content = await readFile(join(worktreePath, ".env"), "utf8");
  } catch {
    return map;
  }
  for (const raw of content.split("\n")) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) {
      continue;
    }
    const eq = line.indexOf("=");
    if (eq === -1) {
      continue;
    }
    const key = line.slice(0, eq).trim();
    let value = line.slice(eq + 1).trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    } else {
      // Strip inline comments only when preceded by whitespace, so a `#` inside a
      // value (e.g. a password or query string in DATABASE_URL) is preserved.
      const comment = value.search(/\s#/);
      if (comment !== -1) {
        value = value.slice(0, comment).trim();
      }
    }
    map.set(key, value);
  }
  return map;
}

function toBaseLikeNode(name: string, db: CatalogDb | undefined, drift: SnapshotDrift | null = null): BaseLikeNode {
  return {
    connectionString: connectionStringForDb(name),
    connections: db?.connections ?? 0,
    drift,
    exists: Boolean(db),
    meta: parseMeta(db?.comment ?? null),
    name,
    sizeLabel: formatSize(db?.sizeBytes ?? 0),
  };
}

/**
 * Snapshot DB migration drift vs base in both directions; null when either DB is
 * absent or unreadable. `behind` = base has migrations snapshot lacks (outdated);
 * `ahead` = snapshot has migrations base lacks (stale snapshot of a since-changed base).
 */
async function getSnapshotDrift(baseExists: boolean, snapshotExists: boolean): Promise<SnapshotDrift | null> {
  if (!baseExists || !snapshotExists) {
    return null;
  }
  const [baseApplied, snapshotApplied] = await Promise.all([getAppliedMigrations(BASE_DB), getAppliedMigrations(SNAPSHOT_DB)]);
  if (baseApplied === null || snapshotApplied === null) {
    return null;
  }
  return {
    ahead: migrationsBehind(snapshotApplied, baseApplied).length,
    behind: migrationsBehind(baseApplied, snapshotApplied).length,
  };
}

export async function buildTopology(): Promise<TopologyGraph> {
  const [databases, worktrees, currentRoot] = await Promise.all([
    listDatabases(),
    listWorktrees(),
    getCurrentWorktreeRoot().catch(() => ""),
  ]);

  const byName = new Map(databases.map((db) => [db.name, db]));

  const baseDb = byName.get(BASE_DB);
  const snapshotDb = byName.get(SNAPSHOT_DB);
  const snapshotDrift = await getSnapshotDrift(Boolean(baseDb), Boolean(snapshotDb));

  const base = toBaseLikeNode(BASE_DB, baseDb);
  const snapshot = toBaseLikeNode(SNAPSHOT_DB, snapshotDb, snapshotDrift);

  const backups: BackupNode[] = databases
    .filter((db) => db.name.startsWith(`${BASE_DB}${BACKUP_INFIX}`))
    .map((db) => ({
      connectionString: connectionStringForDb(db.name),
      connections: db.connections,
      createdAt: parseBackupTimestamp(db.name),
      name: db.name,
      sizeLabel: formatSize(db.sizeBytes),
    }))
    .sort((a, b) => (b.createdAt ?? "").localeCompare(a.createdAt ?? ""));

  // Show every linked worktree; the primary checkout is represented by the base node.
  const linkedWorktrees = worktrees.filter((wt) => !wt.isMain);
  const mainWorktree = worktrees.find((wt) => wt.isMain);
  const mainOnDisk = mainWorktree ? await listOnDiskMigrations(mainWorktree.path) : [];
  const slugCollisions = findSlugCollisions(linkedWorktrees.flatMap((wt) => (wt.branch ? [wt.branch] : [])));

  const worktreeNodes: WorktreeNode[] = await Promise.all(
    linkedWorktrees.map(async (wt) => {
      // A worktree's dedicated DB is determined by its branch, not by whatever its
      // .env currently points at (many worktrees still share the base DB).
      const dbName = wt.branch ? devDbNameForBranch(wt.branch) : "";
      const db = dbName ? byName.get(dbName) : undefined;
      const dbExists = Boolean(db);
      const worktreeOnDisk = await listOnDiskMigrations(wt.path);
      const [env, migrations, gitInfo] = await Promise.all([
        readEnv(wt.path),
        getMigrationStatus({ dbExists, dbName, mainOnDisk, worktreeOnDisk }),
        getWorktreeGitInfo(wt.path),
      ]);
      const portValue = env.get("NEXT_PUBLIC_APP_PORT");
      const collisionGroup = wt.branch ? slugCollisions.get(devDbNameForBranch(wt.branch)) : undefined;

      return {
        ahead: gitInfo.ahead,
        behind: gitInfo.behind,
        branch: wt.branch,
        connectionString: dbExists ? connectionStringForDb(dbName) : null,
        connections: db?.connections ?? 0,
        dbExists,
        dbName,
        devPort: portValue ? Number(portValue) : null,
        dirtyCount: gitInfo.dirtyCount,
        isCurrent: wt.path === currentRoot,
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
    base: base.exists ? base : null,
    generatedAt: new Date().toISOString(),
    snapshot: snapshot.exists ? snapshot : null,
    worktrees: worktreeNodes,
  };
}
