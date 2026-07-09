import { readdir } from "node:fs/promises";
import { join } from "node:path";

/** Path to Prisma migrations, relative to a worktree root. */
export const MIGRATIONS_RELATIVE_PATH = "packages/database/prisma/schema/migrations";

// Prisma migration dirs are `<14-digit timestamp>_<name>`, but the name suffix is
// optional (`prisma migrate dev` accepts an empty name), so a bare timestamp counts too.
export const MIGRATION_DIR_PATTERN = /^\d{14}(_|$)/;

export type MigrationState = "ahead" | "behind" | "in_sync" | "pending" | "unknown";

export interface MigrationAssessment {
  /** Applied in the worktree DB but missing from the main checkout on disk — blocks promote. */
  ahead: string[];
  /**
   * On the main checkout's disk but not applied in this worktree's DB, and not even
   * present as a migration file here (so `db:migrate:apply` alone can't fix it — the
   * branch needs to merge/rebase from main first). Blocks promote: without this check,
   * a worktree branched before a migration landed on main could promote and silently
   * regress BASE_DB's schema.
   */
  behind: string[];
  pending: string[];
  promotable: boolean;
  state: MigrationState;
}

/** Migrations committed on the default branch but not yet applied in the base DB. */
export function basePendingMigrations(applied: string[] | null, defaultBranchOnDisk: string[]): string[] {
  if (applied === null) {
    return [];
  }
  const appliedSet = new Set(applied);
  return defaultBranchOnDisk.filter((m) => !appliedSet.has(m));
}

/** Migrations applied in base but missing from snapshot (snapshot is schema-behind). */
export function migrationsBehind(baseApplied: string[], snapshotApplied: string[]): string[] {
  const snapshot = new Set(snapshotApplied);
  return baseApplied.filter((name) => !snapshot.has(name));
}

/**
 * Migration folders committed in a worktree (each is one Prisma migration).
 * `migrationsRelativePath` overrides the default location so the desktop app can
 * point at any repo's migrations dir (`prisma/migrations`, etc.).
 */
export async function listOnDiskMigrations(
  worktreePath: string,
  migrationsRelativePath: string = MIGRATIONS_RELATIVE_PATH
): Promise<string[]> {
  try {
    const entries = await readdir(join(worktreePath, migrationsRelativePath), { withFileTypes: true });
    return entries
      .filter((entry) => entry.isDirectory() && MIGRATION_DIR_PATTERN.test(entry.name))
      .map((entry) => entry.name)
      .sort();
  } catch {
    return [];
  }
}

/**
 * Compare a worktree DB's applied migrations against disk state.
 *
 * Promote is safe only when every applied migration exists on the **main checkout**,
 * the worktree isn't missing a migration that main already has, and the worktree has
 * no pending (on-disk but unapplied) migrations.
 */
export function assessMigrationStatus({
  applied,
  dbExists,
  mainOnDisk,
  worktreeOnDisk,
}: {
  applied: string[] | null;
  dbExists: boolean;
  mainOnDisk: string[];
  worktreeOnDisk: string[];
}): MigrationAssessment {
  if (!dbExists) {
    return { ahead: [], behind: [], pending: [], promotable: false, state: "unknown" };
  }
  if (applied === null) {
    return { ahead: [], behind: [], pending: [], promotable: false, state: "unknown" };
  }

  const mainSet = new Set(mainOnDisk);
  const appliedSet = new Set(applied);
  const worktreeOnDiskSet = new Set(worktreeOnDisk);
  const ahead = applied.filter((name) => !mainSet.has(name));
  const behind = mainOnDisk.filter((name) => !appliedSet.has(name) && !worktreeOnDiskSet.has(name));
  const pending = worktreeOnDisk.filter((name) => !appliedSet.has(name));

  let state: MigrationState = "in_sync";
  if (ahead.length > 0) {
    state = "ahead";
  } else if (behind.length > 0) {
    state = "behind";
  } else if (pending.length > 0) {
    state = "pending";
  }

  return {
    ahead,
    behind,
    pending,
    promotable: ahead.length === 0 && behind.length === 0 && pending.length === 0,
    state,
  };
}
