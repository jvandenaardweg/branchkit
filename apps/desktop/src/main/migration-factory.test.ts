import { DrizzleMigrationAdapter } from "@pg-worktrees/core/adapters/drizzle";
import { NoneAdapter } from "@pg-worktrees/core/adapters/none";
import { PrismaMigrationAdapter } from "@pg-worktrees/core/adapters/prisma";
import { describe, expect, it } from "vitest";

import { buildMigrationAdapter } from "./migration-factory";

describe("buildMigrationAdapter", () => {
  it("builds a PrismaMigrationAdapter for a prisma project", () => {
    const adapter = buildMigrationAdapter({ type: "prisma", migrationsPath: "prisma/migrations" });
    expect(adapter).toBeInstanceOf(PrismaMigrationAdapter);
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

  it("builds a NoneAdapter for a no-migration project", () => {
    const adapter = buildMigrationAdapter({ type: "none" });
    expect(adapter).toBeInstanceOf(NoneAdapter);
  });

  it("throws on an unknown migration type", () => {
    expect(() => buildMigrationAdapter({ type: "flyway" } as never)).toThrow(/unknown migration type/);
  });
});
