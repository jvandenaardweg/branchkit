import { assessMigrationStatus } from "@pg-worktrees/core/worktree-migrations";
import { getAppliedMigrations } from "./pg";
import type { MigrationStatus } from "./types";

export async function getMigrationStatus({
  dbExists,
  dbName,
  mainOnDisk,
  worktreeOnDisk,
}: {
  dbExists: boolean;
  dbName: string;
  mainOnDisk: string[];
  worktreeOnDisk: string[];
}): Promise<MigrationStatus> {
  const applied = dbExists ? await getAppliedMigrations(dbName) : null;
  return assessMigrationStatus({
    applied,
    dbExists,
    mainOnDisk,
    worktreeOnDisk,
  });
}
