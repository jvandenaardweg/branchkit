// CONSTRAINT: electron-free — bundled into the standalone CLI (src/cli). Importing
// "electron" here would break the shipped branchkit command (build-cli.mjs smoke-checks this).
import type { MigrationAdapter } from "@branchkit/core/adapters/adapter";
import { DrizzleMigrationAdapter } from "@branchkit/core/adapters/drizzle";
import { NoneAdapter } from "@branchkit/core/adapters/none";
import { PrismaMigrationAdapter } from "@branchkit/core/adapters/prisma";
import { Prisma8MigrationAdapter } from "@branchkit/core/adapters/prisma-8";
import type { MigrationSettings } from "@branchkit/core/project-schema";

/** Build the migration adapter a project's config asks for, to read databases that are reached with `connectionString`. */
export function buildMigrationAdapter(migration: MigrationSettings, connectionString?: string): MigrationAdapter {
  switch (migration.type) {
    case "prisma": {
      const schema = (connectionString && new URL(connectionString).searchParams.get("schema")) || undefined;
      if (migration.version === 8) {
        return new Prisma8MigrationAdapter(migration.migrationsPath, migration.prisma7MigrationsPath, schema);
      }
      return new PrismaMigrationAdapter(migration.migrationsPath, migration.migrateStrategy, schema);
    }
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
