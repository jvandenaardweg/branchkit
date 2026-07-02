import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { detectPrismaMigrations, NoneAdapter, PrismaMigrationAdapter } from "./migration-adapter";
import type { PgConnector, SqlClient } from "./pg-ports";
import { FakePg } from "./testing/fake-pg";

/** Connector whose single database returns a fixed query result (or throws). */
function fakeConnector(handler: (text: string) => Promise<{ rows: Record<string, unknown>[] }>): PgConnector {
  return {
    withClient<T>(_database: string, fn: (client: SqlClient) => Promise<T>): Promise<T> {
      const client: SqlClient = {
        query: <R extends Record<string, unknown>>(text: string) => handler(text) as unknown as Promise<{ rows: R[] }>,
      };
      return fn(client);
    },
  };
}

describe("PrismaMigrationAdapter.listAppliedMigrations", () => {
  it("returns applied migration names", async () => {
    const adapter = new PrismaMigrationAdapter();
    const connector = fakeConnector(() => Promise.resolve({ rows: [{ migration_name: "m1" }, { migration_name: "m2" }] }));
    expect(await adapter.listAppliedMigrations(connector, "db")).toEqual(["m1", "m2"]);
  });

  it("treats a missing _prisma_migrations table (42P01) as no migrations applied", async () => {
    const adapter = new PrismaMigrationAdapter();
    const connector = fakeConnector(() => {
      const err = new Error("no table") as Error & { code: string };
      err.code = "42P01";
      return Promise.reject(err);
    });
    expect(await adapter.listAppliedMigrations(connector, "db")).toEqual([]);
  });

  it("returns null (unknown) on any other error", async () => {
    const adapter = new PrismaMigrationAdapter();
    const connector = fakeConnector(() => Promise.reject(new Error("connection refused")));
    expect(await adapter.listAppliedMigrations(connector, "db")).toBeNull();
  });
});

describe("PrismaMigrationAdapter.listOnDiskMigrations", () => {
  it("lists only timestamped migration folders at the configured path", async () => {
    const root = await mkdtemp(join(tmpdir(), "pg-wt-"));
    const migrationsDir = join(root, "custom/migrations");
    await mkdir(join(migrationsDir, "20260101000000_init"), { recursive: true });
    await mkdir(join(migrationsDir, "20260201000000_add_users"), { recursive: true });
    await mkdir(join(migrationsDir, "not_a_migration"), { recursive: true });
    await writeFile(join(migrationsDir, "migration_lock.toml"), "provider = postgres");

    const adapter = new PrismaMigrationAdapter("custom/migrations");
    expect(await adapter.listOnDiskMigrations(root)).toEqual(["20260101000000_init", "20260201000000_add_users"]);
  });

  it("returns an empty list when the path does not exist", async () => {
    const adapter = new PrismaMigrationAdapter("prisma/migrations");
    expect(await adapter.listOnDiskMigrations("/no/such/worktree")).toEqual([]);
  });
});

describe("detectPrismaMigrations", () => {
  it("returns true when the _prisma_migrations table exists (even empty)", async () => {
    const fake = new FakePg();
    fake.dbs.add("db");
    fake.applied.set("db", []);
    expect(await detectPrismaMigrations(fake, "db")).toBe(true);
  });

  it("returns false when the table is missing (42P01)", async () => {
    const fake = new FakePg();
    fake.dbs.add("db");
    fake.applied.set("db", "missing");
    expect(await detectPrismaMigrations(fake, "db")).toBe(false);
  });

  it("rethrows any other error", async () => {
    const fake = new FakePg();
    fake.dbs.add("db");
    fake.applied.set("db", "error");
    await expect(detectPrismaMigrations(fake, "db")).rejects.toThrow("connection lost");
  });
});

describe("NoneAdapter", () => {
  it("reports no on-disk migrations, null applied, and no promote guard", async () => {
    const adapter = new NoneAdapter();
    expect(adapter.guardsPromote).toBe(false);
    expect(await adapter.listOnDiskMigrations("/anything")).toEqual([]);
    expect(await adapter.listAppliedMigrations({} as PgConnector, "db")).toBeNull();
  });
});
