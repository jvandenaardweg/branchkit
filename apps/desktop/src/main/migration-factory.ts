// CONSTRAINT: electron-free — bundled into the standalone CLI (src/cli). Importing
// "electron" here would break the shipped pg-worktrees command (build-cli.mjs smoke-checks this).
import type { MigrationAdapter } from "@pg-worktrees/core/adapters/adapter";
import { DrizzleMigrationAdapter } from "@pg-worktrees/core/adapters/drizzle";
import { NoneAdapter } from "@pg-worktrees/core/adapters/none";
import { PrismaMigrationAdapter } from "@pg-worktrees/core/adapters/prisma";

import type { MigrationSettings } from "../shared/domain";

/** Build the migration adapter a project's config asks for. */
export function buildMigrationAdapter(migration: MigrationSettings): MigrationAdapter {
  switch (migration.type) {
    case "prisma":
      return new PrismaMigrationAdapter(migration.migrationsPath, migration.migrateStrategy);
    case "drizzle":
      return new DrizzleMigrationAdapter(migration.migrationsPath, migration.migrateStrategy);
    case "none":
      return new NoneAdapter();
    default: {
      // Exhaustiveness guard: a new MigrationSettings variant fails to compile here.
      const unhandled: never = migration;
      throw new Error(`unknown migration type ${JSON.stringify(unhandled)}`);
    }
  }
}
