/**
 * Single source of truth for per-worktree database naming.
 *
 * Both the CLI (prisma/scripts/worktree-db.ts) and the worktree-ui app derive
 * database names from these constants and helpers. Keep all naming logic here so
 * the UI can never predict a different name than the CLI actually creates.
 *
 * This module intentionally has no dependencies so it is safe to import from the
 * tsx CLI and from the Next app (via transpilePackages).
 */
// brand-check-ignore-next-line: Expected, real local dev database name
export const BASE_DB = process.env.BASE_DB ?? "acme_development";
// brand-check-ignore-next-line: Expected, real local dev database name
export const SNAPSHOT_DB = "acme_snapshot";
// brand-check-ignore-next-line: Expected, real local dev database name
export const DEV_DB_PREFIX = "acme_dev_";
export const BACKUP_INFIX = "_bak_";
export const MAX_IDENTIFIER_LENGTH = 63;

export function slugifyBranch(branch: string): string {
  const slug = branch
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
  return slug.slice(0, MAX_IDENTIFIER_LENGTH - DEV_DB_PREFIX.length);
}

export function devDbNameForBranch(branch: string): string {
  return `${DEV_DB_PREFIX}${slugifyBranch(branch)}`;
}

/** Name of a timestamped backup database created before a promote. */
export function backupDbName(timestamp: string): string {
  return `${BASE_DB}${BACKUP_INFIX}${timestamp}`;
}

/** Parse the trailing 14-digit stamp from a backup db name (<base>_bak_YYYYMMDDHHMMSS) to ISO. */
export function parseBackupTimestamp(name: string): string | null {
  if (!name.startsWith(`${BASE_DB}${BACKUP_INFIX}`)) {
    return null;
  }
  const stamp = name.slice((BASE_DB + BACKUP_INFIX).length);
  if (stamp.length < 14) {
    return null;
  }
  const [y, mo, d, h, mi, s] = [
    stamp.slice(0, 4),
    stamp.slice(4, 6),
    stamp.slice(6, 8),
    stamp.slice(8, 10),
    stamp.slice(10, 12),
    stamp.slice(12, 14),
  ];
  const date = new Date(`${y}-${mo}-${d}T${h}:${mi}:${s}Z`);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

/** Whether `name` matches the timestamped backup naming convention. */
export function isBackupDbName(name: string): boolean {
  return parseBackupTimestamp(name) !== null;
}

/** Branches that slugify to the same dev database name (collision risk). */
export function findSlugCollisions(branches: string[]): Map<string, string[]> {
  const byDb = new Map<string, string[]>();
  for (const branch of branches) {
    const dbName = devDbNameForBranch(branch);
    const group = byDb.get(dbName) ?? [];
    group.push(branch);
    byDb.set(dbName, group);
  }
  return new Map(Array.from(byDb.entries()).filter(([, group]) => group.length > 1));
}
