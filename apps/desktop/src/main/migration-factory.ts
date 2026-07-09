// CONSTRAINT: electron-free — bundled into the standalone CLI (src/cli). Importing
// "electron" here would break the shipped pg-worktrees command (build-cli.mjs smoke-checks this).
import type { MigrationAdapter } from "@pg-worktrees/core/adapters/adapter";
import { NoneAdapter } from "@pg-worktrees/core/adapters/none";
import { PrismaMigrationAdapter } from "@pg-worktrees/core/adapters/prisma";

import type { MigrationSettings } from "../shared/domain";

/** Build the migration adapter a project's config asks for. */
export function buildMigrationAdapter(migration: MigrationSettings): MigrationAdapter {
  if (migration.type === "prisma") {
    return new PrismaMigrationAdapter(migration.migrationsPath, migration.migrateStrategy);
  }
  return new NoneAdapter();
}
