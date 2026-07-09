import { NoneAdapter, PrismaMigrationAdapter } from "@pg-worktrees/core/migration-adapter";
import { describe, expect, it } from "vitest";

import { buildMigrationAdapter } from "./migration-factory";

describe("buildMigrationAdapter", () => {
  it("builds a PrismaMigrationAdapter for a prisma project", () => {
    const adapter = buildMigrationAdapter({ type: "prisma", migrationsPath: "prisma/migrations" });
    expect(adapter).toBeInstanceOf(PrismaMigrationAdapter);
  });

  it("builds a NoneAdapter for a no-migration project", () => {
    const adapter = buildMigrationAdapter({ type: "none" });
    expect(adapter).toBeInstanceOf(NoneAdapter);
  });
});
