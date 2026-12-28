import { describe, expect, it } from "vitest";

import type { PgConnector } from "../pg-ports";
import { NoneAdapter } from "./none";

describe("NoneAdapter", () => {
  it("reports no on-disk migrations, null applied, and no promote guard", async () => {
    const adapter = new NoneAdapter();

    expect(adapter.guardsPromote).toBe(false);
    expect(await adapter.listOnDiskMigrations("/anything")).toEqual([]);
    expect(await adapter.hasMigrationsSource("/anything")).toBe(false);
    expect(await adapter.listAppliedMigrations({} as PgConnector, "db")).toBeNull();
  });

  it("provides no SQL for inspection (migrationsDir null, readMigrationSql null)", async () => {
    const adapter = new NoneAdapter();

    expect(adapter.migrationsDir("/anything")).toBeNull();
    expect(await adapter.readMigrationSql("/anything", "20260101000000_init")).toBeNull();
  });

  it("has no migrate command or migrations path", () => {
    const adapter = new NoneAdapter();

    expect(adapter.migrateCommand).toBeNull();
    expect(adapter.migrationsRelativePath).toBeNull();
  });

  it("lists no migrations on a ref", async () => {
    const adapter = new NoneAdapter();

    expect(await adapter.listMigrationsOnRef()).toEqual([]);
  });
});
