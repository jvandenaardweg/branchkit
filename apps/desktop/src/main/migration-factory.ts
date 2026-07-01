import { type MigrationAdapter, NoneAdapter, PrismaMigrationAdapter } from "@pg-worktrees/core/migration-adapter";
import type { MigrationSettings } from "../shared/domain";

/** Build the migration adapter a project's config asks for. */
export function buildMigrationAdapter(migration: MigrationSettings): MigrationAdapter {
  if (migration.type === "prisma") {
    return new PrismaMigrationAdapter(migration.migrationsPath);
  }
  return new NoneAdapter();
}
