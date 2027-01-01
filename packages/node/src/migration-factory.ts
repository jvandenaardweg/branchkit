import type { MigrationAdapter } from "@branchkit/core/adapters/adapter";
import { AlembicMigrationAdapter, type AlembicSettings } from "@branchkit/core/adapters/alembic";
import { DjangoMigrationAdapter, type DjangoSettings } from "@branchkit/core/adapters/django";
import { DrizzleMigrationAdapter } from "@branchkit/core/adapters/drizzle";
import { NoneAdapter } from "@branchkit/core/adapters/none";
import { PrismaMigrationAdapter } from "@branchkit/core/adapters/prisma";
import { Prisma8MigrationAdapter } from "@branchkit/core/adapters/prisma-8";
import { CodedError } from "@branchkit/core/errors";
import type { MigrationSettings } from "@branchkit/core/project-schema";

/** The schema that Prisma is told in `?schema=` of the connection string. */
export const prismaSchemaOf = (connectionString: string): string | undefined =>
  new URL(connectionString).searchParams.get("schema") || undefined;

/** What the CLI can find. The desktop app only knows those of `MigrationSettings`. */
export type ProjectMigrations = AlembicSettings | DjangoSettings | MigrationSettings;

/** Build the migration adapter a project's config asks for, to read databases that are reached with `connectionString`. */
export function buildMigrationAdapter(migration: ProjectMigrations, connectionString?: string): MigrationAdapter {
  switch (migration.type) {
    case "alembic":
      return new AlembicMigrationAdapter(migration.migrationsPath, migration.command);
    case "django":
      return new DjangoMigrationAdapter(migration.migrationsPath, migration.command);
    case "prisma": {
      const schema = connectionString ? prismaSchemaOf(connectionString) : undefined;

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

      throw new CodedError(`unknown migration type ${JSON.stringify(unhandled)}`, { code: "FAILED" });
    }
  }
}
