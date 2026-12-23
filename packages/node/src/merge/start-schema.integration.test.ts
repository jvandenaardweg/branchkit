/** Migrations between the start of a branch and a merge, on a real Postgres. Skipped without Docker. */
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { MigrationAdapter } from "@branchkit/core/adapters/adapter";
import { NoneAdapter } from "@branchkit/core/adapters/none";
import { PrismaMigrationAdapter } from "@branchkit/core/adapters/prisma";
import type { MergeStart } from "@branchkit/core/worktree-ops";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { createConnector } from "../pg-client";
import { hasServer, MergeDatabases, startServer, type Which } from "../testing/merge-databases";
import { migrateStart } from "./start-schema";

const SCHEMA = `
  CREATE TABLE _prisma_migrations (id text PRIMARY KEY DEFAULT gen_random_uuid(), migration_name text NOT NULL, finished_at timestamptz DEFAULT now(),
    rolled_back_at timestamptz, started_at timestamptz DEFAULT clock_timestamp());
  INSERT INTO _prisma_migrations (migration_name) VALUES ('20260101000000_init');
  CREATE TABLE customers (id serial PRIMARY KEY, email text UNIQUE NOT NULL, name text, plan text DEFAULT 'free');
  CREATE TABLE orders (id serial PRIMARY KEY, customer_id int NOT NULL REFERENCES customers ON DELETE CASCADE, total numeric);
  INSERT INTO customers (email, name) SELECT 'c' || g || '@x.dev', 'Customer ' || g FROM generate_series(1, 10) g;
  INSERT INTO orders (customer_id, total) SELECT 1 + g % 10, g * 10 FROM generate_series(1, 40) g;`;

const suite = hasServer() ? describe : describe.skip;
// Each case makes databases of its own.
vi.setConfig({ testTimeout: 60_000 });

suite("the start of a branch, and migrations", () => {
  let server: Awaited<ReturnType<typeof startServer>>;
  let dir: string;
  const made: MergeDatabases[] = [];
  const log: string[] = [];

  beforeAll(async () => {
    server = await startServer();
    dir = await mkdtemp(join(tmpdir(), "branchkit-merge-"));
  }, 120_000);

  afterEach(async () => {
    await Promise.all(made.splice(0).map((databases) => databases.drop()));
    await rm(join(dir, "prisma"), { force: true, recursive: true });
  }, 60_000);

  afterAll(async () => {
    await server?.stop();
    await rm(dir, { force: true, recursive: true });
  }, 120_000);

  async function create(): Promise<MergeDatabases> {
    const databases = await MergeDatabases.create(server.url, `migrate_${process.pid}_${made.length}`, SCHEMA);
    made.push(databases);
    return databases;
  }

  /** Runs a migration in some databases, as Prisma does. */
  async function migrate(db: MergeDatabases, which: Which[], name: string, sql: string): Promise<void> {
    await mkdir(join(dir, "prisma/migrations", name), { recursive: true });
    await writeFile(join(dir, "prisma/migrations", name, "migration.sql"), sql);
    for (const one of which) {
      await db.run(one, sql);
      await db.run(one, `INSERT INTO _prisma_migrations (migration_name) VALUES ('${name}')`);
    }
  }

  const bringAlong = async (db: MergeDatabases, adapter: MigrationAdapter = new PrismaMigrationAdapter()): Promise<MergeStart> =>
    migrateStart(
      {
        adapter,
        connectionString: server.url,
        connector: createConnector(server.url),
        dirs: [dir],
        onEvent: ({ data, type }) => type.startsWith("step") && log.push(`${type} ${data}`),
      },
      await db.start(),
      db.names
    );

  it("runs what both databases have, so that only what people changed is merged", async () => {
    const db = await create();
    await db.run("base", "UPDATE customers SET name = 'Base edit' WHERE id = 2");
    const sql = `ALTER TABLE customers RENAME COLUMN name TO full_name; ALTER TABLE orders ADD COLUMN priority int;
      UPDATE orders SET priority = CASE WHEN total > 200 THEN 1 ELSE 2 END; ALTER TABLE orders ALTER COLUMN priority SET NOT NULL;
      CREATE TABLE coupons (code text PRIMARY KEY, pct int)`;
    await migrate(db, ["branch"], "20260201000000_priority", sql);
    await db.run(
      "branch",
      "INSERT INTO coupons VALUES ('SAVE10', 10); UPDATE orders SET priority = 9 WHERE id = 3; UPDATE customers SET full_name = 'Branch edit' WHERE id = 1"
    );
    await expect(db.plan("branch")).rejects.toThrow(
      `${db.names.branch} and ${db.names.base} don't have the same tables, and a merge needs that: customers.name is only in ${db.names.base}; ` +
        `customers.full_name is only in ${db.names.branch}; orders.priority is only in ${db.names.branch}; table coupons is only in ${db.names.branch}`
    );
    await migrate(db, ["base"], "20260201000000_priority", sql);
    await expect(db.plan("branch")).rejects.toThrow(/the tables changed since .* in a way that no migration tells/);

    // A migration can give old rows other values in every database, so nothing may say from when on they can differ.
    expect(await bringAlong(db)).toEqual({ dbName: db.names.start });
    expect(await db.start()).toEqual({ dbName: db.names.start });
    const step = "run 20260201000000_priority on the data the branch began with";
    expect(log.slice(-2)).toEqual([`step:start ${step}`, `step:done ${step}`]);
    expect((await db.merge("branch")).tables).toEqual([
      { deleted: 0, inserted: 0, table: "customers", updated: 1 },
      { deleted: 0, inserted: 0, table: "orders", updated: 1 },
      { deleted: 0, inserted: 1, table: "coupons", updated: 0 },
    ]);
    expect(await db.run("base", "SELECT id, full_name FROM customers WHERE id < 3 ORDER BY id")).toEqual([
      { full_name: "Branch edit", id: 1 },
      { full_name: "Base edit", id: 2 },
    ]);
    // It runs once.
    await bringAlong(db);
    expect(await db.merge("branch")).toMatchObject({ conflicts: [], tables: [] });

    // An undo does not go back past a migration.
    await migrate(db, ["base", "branch"], "20260202000000_index", "CREATE INDEX CONCURRENTLY orders_total ON orders (total)");
    await bringAlong(db);
    await expect(db.undo("base")).rejects.toThrow("can't be undone any more");
  });

  it("leaves a new column alone that a migration filled in differently everywhere", async () => {
    const db = await create();
    await migrate(
      db,
      ["base", "branch"],
      "20260203000000_ids",
      `ALTER TABLE customers ADD COLUMN public_id uuid NOT NULL DEFAULT gen_random_uuid(), ADD COLUMN "Tier" text NOT NULL DEFAULT 'basic'`
    );
    await db.run("branch", `UPDATE customers SET plan = 'pro' WHERE id = 1; UPDATE customers SET "Tier" = 'gold' WHERE id <= 6`);
    await db.run("branch", "INSERT INTO customers (email) VALUES ('new@x.dev')");
    const ids = (which: Which): Promise<unknown> => db.run(which, "SELECT id, public_id FROM customers ORDER BY id");
    const before = (await ids("base")) as unknown[];
    await bringAlong(db);
    const result = await db.merge("branch");
    expect(result).toMatchObject({
      conflicts: [],
      merged: true,
      tables: [{ deleted: 0, inserted: 1, table: "customers", updated: 6 }],
      warnings: [`a migration gave customers.public_id other values in every database, so ${db.names.base} keeps its own`],
    });
    const after = (await ids("base")) as unknown[];
    expect(after.slice(0, 10)).toEqual(before);
    expect(after[10]).toEqual(((await ids("branch")) as unknown[])[10]);
    // No row of base is the same as in the start now, so nothing may say that old ones are.
    expect(await db.start()).toEqual({ dbName: db.names.start });
    // And the other way round.
    await db.run("base", "UPDATE customers SET plan = 'team' WHERE id = 3");
    expect(await db.merge("base")).toMatchObject({ conflicts: [], tables: [{ inserted: 0, updated: 1 }] });
    expect(((await ids("branch")) as unknown[])[10]).toEqual(after[10]);
  });

  it("does not take a new column that people filled in for one that a migration did", async () => {
    const db = await create();
    await migrate(db, ["base", "branch"], "20260203000000_phone", "ALTER TABLE customers ADD COLUMN phone text");
    await db.run("branch", "UPDATE customers SET phone = 'branch ' || id");
    await db.run("base", "UPDATE customers SET phone = 'base ' || id WHERE id > 1");
    await bringAlong(db);
    const { conflicts, tables, warnings } = await db.plan("branch");
    expect(conflicts).toHaveLength(9);
    expect({ tables, warnings }).toEqual({ tables: [{ deleted: 0, inserted: 0, table: "customers", updated: 1 }], warnings: [] });
  });

  it("says which columns it leaves alone, also when nothing else changed in their table", async () => {
    const db = await create();
    const sql = "ALTER TABLE customers ADD COLUMN public_id uuid NOT NULL DEFAULT gen_random_uuid()";
    await migrate(db, ["base", "branch"], "20260203000000_ids", sql);
    await db.run("branch", "UPDATE customers SET public_id = '00000000-0000-0000-0000-000000000000' WHERE id = 1");
    await bringAlong(db);
    const warning = `a migration gave customers.public_id other values in every database, so ${db.names.base} keeps its own`;
    expect(await db.plan("branch")).toMatchObject({ tables: [], warnings: [warning] });
    expect(await db.plan("branch", { skip: ["customers"] })).toMatchObject({ tables: [], warnings: [] });
  });

  it("asks about a new column when there are too few rows to tell who filled it in", async () => {
    const db = await create();
    await db.run("all", "DELETE FROM customers WHERE id > 1");
    await migrate(db, ["base", "branch"], "20260204000000_theme", "ALTER TABLE customers ADD COLUMN theme text DEFAULT 'light'");
    await db.run("branch", "UPDATE customers SET theme = 'dark'");
    await db.run("base", "UPDATE customers SET theme = 'blue'");
    await bringAlong(db);
    expect((await db.plan("branch")).conflicts).toMatchObject([
      { kind: "both-changed", values: [{ source: "dark", start: "light", target: "blue" }] },
    ]);
  });

  it("runs a migration that has transactions of its own", async () => {
    const db = await create();
    const sql = `BEGIN; CREATE TYPE size AS ENUM ('s', 'm'); COMMIT; BEGIN; ALTER TYPE size ADD VALUE 'l'; COMMIT;
      ALTER TABLE orders ADD COLUMN size size DEFAULT 'l';`;
    for (const one of ["base", "branch"] as const) {
      for (const part of sql.split("COMMIT;")) {
        await db.run(one, `${part.replace("BEGIN;", "")}`);
      }
      await db.run(one, "INSERT INTO _prisma_migrations (migration_name) VALUES ('20260205000000_size')");
    }
    await mkdir(join(dir, "prisma/migrations/20260205000000_size"), { recursive: true });
    await writeFile(join(dir, "prisma/migrations/20260205000000_size/migration.sql"), sql);
    await bringAlong(db);
    expect(await db.merge("branch")).toMatchObject({ merged: true, tables: [] });
  });

  it("runs migrations that can't be in a transaction, and does not keep their settings", async () => {
    const db = await create();
    await migrate(db, ["base", "branch"], "20260208000000_vacuum", "VACUUM orders;");
    await migrate(
      db,
      ["base", "branch"],
      "20260208000001_in_parts",
      "DO $$ BEGIN UPDATE orders SET total = total + 1; COMMIT; UPDATE orders SET total = total + 1; END $$"
    );
    const settings = "SELECT set_config('search_path', '', false); SET ROLE pg_monitor; RESET ROLE; SET ROLE pg_monitor";
    await migrate(db, [], "20260208000002_settings", settings);
    for (const one of ["base", "branch"] as const) {
      await db.run(one, "INSERT INTO _prisma_migrations (migration_name) VALUES ('20260208000002_settings')");
    }
    await migrate(db, ["base", "branch"], "20260208000003_after", "ALTER TABLE orders ADD COLUMN note text");
    await bringAlong(db);
    expect(await db.merge("branch")).toMatchObject({ conflicts: [], merged: true, tables: [] });
    // Each ran once.
    await bringAlong(db);
    expect(await db.run("start", "SELECT total::int FROM orders WHERE id = 1")).toEqual([{ total: 12 }]);
  });

  it("says so when a migration can't be found, or fails", async () => {
    const db = await create();
    for (const which of ["base", "branch"] as const) {
      await db.run(which, "INSERT INTO _prisma_migrations (migration_name) VALUES ('20260206000000_gone')");
    }
    await expect(bringAlong(db)).rejects.toThrow(`its SQL is not in ${dir}`);
    await migrate(db, [], "20260206000000_gone", "ALTER TABLE nothing ADD COLUMN x int");
    await expect(bringAlong(db)).rejects.toThrow(/can't be run on the data it began with \(relation "nothing" does not exist\)/);
  });

  it("has a tool without SQL files run its own command", async () => {
    const db = await create();
    const sql = "ALTER TABLE orders ADD COLUMN note text; INSERT INTO _prisma_migrations (migration_name) VALUES ('20260207000000_note')";
    await db.run("base", sql);
    await db.run("branch", sql);
    const prisma = new PrismaMigrationAdapter();
    const adapter = (command: string): MigrationAdapter =>
      Object.assign(Object.create(prisma) as MigrationAdapter, {
        listAppliedMigrations: prisma.listAppliedMigrations.bind(prisma),
        migrateCommand: command,
        migrationsDir: () => null,
      });
    await expect(bringAlong(db, adapter("true"))).rejects.toThrow("true did not run 20260207000000_note on the data the branch began with");
    await expect(bringAlong(db, adapter("exit 3"))).rejects.toThrow(/exited with code 3/);
    const pg = createRequire(import.meta.url).resolve("pg");
    await writeFile(
      join(dir, "migrate.cjs"),
      `const { Client } = require(${JSON.stringify(pg)}); const c = new Client(process.env.DATABASE_URL); c.connect().then(() => c.query(${JSON.stringify(sql)})).then(() => c.end())`
    );
    await bringAlong(db, adapter(`"${process.execPath}" migrate.cjs`));
    expect(await db.merge("branch")).toMatchObject({ merged: true, tables: [] });
  });

  it("does nothing in a project without migrations", async () => {
    const db = await create();
    await db.run("branch", "UPDATE orders SET total = 0 WHERE id = 1");
    await bringAlong(db, new NoneAdapter());
    expect(await db.merge("branch")).toMatchObject({ merged: true, tables: [{ updated: 1 }] });
    await db.run("base", "DROP TABLE _prisma_migrations");
    const unknown = Object.assign(Object.create(new PrismaMigrationAdapter()) as MigrationAdapter, {
      listAppliedMigrations: () => Promise.resolve(null),
    });
    await expect(bringAlong(db, unknown)).rejects.toThrow(`could not read which migrations were run on ${db.names.branch}`);
  });
});
