import { AlembicMigrationAdapter } from "@branchkit/core/adapters/alembic";
import { DjangoMigrationAdapter } from "@branchkit/core/adapters/django";
import { DrizzleMigrationAdapter } from "@branchkit/core/adapters/drizzle";
import { NoneAdapter } from "@branchkit/core/adapters/none";
import { PrismaMigrationAdapter } from "@branchkit/core/adapters/prisma";
import { Prisma8MigrationAdapter } from "@branchkit/core/adapters/prisma-8";
import type { PgConnector } from "@branchkit/core/pg-ports";
import { describe, expect, it } from "vitest";

import { buildMigrationAdapter } from "./migration-factory";

describe("buildMigrationAdapter", () => {
  it("builds a PrismaMigrationAdapter for a prisma project", () => {
    const adapter = buildMigrationAdapter({ type: "prisma", migrationsPath: "prisma/migrations" });

    expect(adapter).toBeInstanceOf(PrismaMigrationAdapter);
  });

  it("builds a Prisma8MigrationAdapter for a Prisma 8 project", () => {
    const adapter = buildMigrationAdapter({ type: "prisma", version: 8 });

    expect(adapter).toBeInstanceOf(Prisma8MigrationAdapter);
    expect(adapter.migrationsRelativePath).toBe("migrations/app");
  });

  it("reads Prisma's table from the schema that the connection string names, as Prisma does", async () => {
    const readFrom = async (params: string, version?: 8): Promise<string[]> => {
      const asked: string[] = [];

      const connector: PgConnector = {
        withClient: (_database, fn) =>
          fn({
            query: async (text) => {
              asked.push(...(/\S*_prisma_migrations\S*/.exec(text) ?? []));

              return { rows: text.includes("signatures") ? [{ core_hash: "h1" } as never] : [] };
            },
          }),
      };

      const settings = { migrationsPath: "a", type: "prisma" as const, ...(version && { prisma7MigrationsPath: "b", version }) };

      await buildMigrationAdapter(settings, `postgres://me@localhost/shop${params}`).listAppliedMigrations(connector, "shop", []);

      return asked;
    };

    expect(await readFrom("?schema=app")).toEqual(['"app"."_prisma_migrations"']);
    expect(await readFrom("?sslmode=disable&schema=My%22app")).toEqual(['"My""app"."_prisma_migrations"']);
    expect(await readFrom("?schema=app", 8)).toEqual(['"app"."_prisma_migrations"', '"app"."_prisma_migrations"']);

    for (const params of ["", "?schema="]) {
      expect(await readFrom(params)).toEqual(["_prisma_migrations"]);
    }
  });

  it("builds a DrizzleMigrationAdapter with the drizzle defaults for a drizzle project", () => {
    const adapter = buildMigrationAdapter({ type: "drizzle" }) as DrizzleMigrationAdapter;

    expect(adapter).toBeInstanceOf(DrizzleMigrationAdapter);
    expect(adapter.migrateCommand).toBe("npx drizzle-kit migrate");
    expect(adapter.migrationsRelativePath).toBe("drizzle");
  });

  it("honors a custom drizzle migrationsPath and migrateStrategy", () => {
    const adapter = buildMigrationAdapter({
      type: "drizzle",
      migrateStrategy: "push",
      migrationsPath: "db/drizzle",
    }) as DrizzleMigrationAdapter;

    expect(adapter.migrateCommand).toBe("npx drizzle-kit push");
    expect(adapter.migrationsRelativePath).toBe("db/drizzle");
  });

  it("builds a DjangoMigrationAdapter with the command of the project", () => {
    const adapter = buildMigrationAdapter({ command: "uv run python manage.py migrate", migrationsPath: "api", type: "django" });

    expect(adapter).toBeInstanceOf(DjangoMigrationAdapter);
    expect(adapter).toMatchObject({ migrateCommand: "uv run python manage.py migrate", migrationsRelativePath: "api" });
  });

  it("builds an AlembicMigrationAdapter with the command of the project", () => {
    const adapter = buildMigrationAdapter({ command: "uv run alembic upgrade head", migrationsPath: "app/alembic", type: "alembic" });

    expect(adapter).toBeInstanceOf(AlembicMigrationAdapter);
    expect(adapter).toMatchObject({ migrateCommand: "uv run alembic upgrade head", migrationsRelativePath: "app/alembic" });
  });

  it("builds a NoneAdapter for a no-migration project", () => {
    const adapter = buildMigrationAdapter({ type: "none" });

    expect(adapter).toBeInstanceOf(NoneAdapter);
  });

  it("throws on an unknown migration type", () => {
    expect(() => buildMigrationAdapter({ type: "flyway" } as never)).toThrow(/unknown migration type/);
  });
});
