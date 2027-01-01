/** Migrations between the start of a branch and a merge, on a real Postgres. Skipped without Docker. */
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { MigrationAdapter } from "@branchkit/core/adapters/adapter";
import { type DrizzleLogs, DrizzleMigrationAdapter } from "@branchkit/core/adapters/drizzle";
import { PrismaMigrationAdapter } from "@branchkit/core/adapters/prisma";
import { writeFiles } from "@branchkit/core/testing/write-files";
import type { MergeStart } from "@branchkit/core/worktree-ops";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { createConnector } from "../pg-client";
import { hasServer, MergeDatabases, startServer, take, type Which } from "../testing/merge-databases";
import { migrateStart, type MigrationHistory } from "./start-schema";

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

  async function create(extra = ""): Promise<MergeDatabases> {
    const databases = await MergeDatabases.create(server.url, `migrate_${process.pid}_${made.length}`, SCHEMA + extra);

    made.push(databases);

    return databases;
  }

  const both = (db: MergeDatabases, sql: string): Promise<unknown> =>
    Promise.all((["base", "branch"] as const).map((which) => db.run(which, sql)));

  /** Runs a migration in some databases, as Prisma does. */
  async function migrate(db: MergeDatabases, which: Which[], name: string, sql: string): Promise<void> {
    await mkdir(join(dir, "prisma/migrations", name), { recursive: true });
    await writeFile(join(dir, "prisma/migrations", name, "migration.sql"), sql);

    for (const one of which) {
      await db.run(one, sql);
      await db.run(one, `INSERT INTO _prisma_migrations (migration_name) VALUES ('${name}')`);
    }
  }

  const bringAlong = async (
    db: MergeDatabases,
    adapter: MigrationAdapter | MigrationHistory[] = new PrismaMigrationAdapter(),
    logs?: DrizzleLogs
  ): Promise<MergeStart> =>
    migrateStart(
      {
        checkedFolder: "prisma/migrations",
        connectionString: server.url,
        connector: createConnector(server.url),
        dirs: [dir],
        histories: Array.isArray(adapter) ? adapter : [{ adapter }],
        logs,
        onEvent: ({ data, type }) => type.startsWith("step") && log.push(`${type} ${data}`),
        severalFolders: Array.isArray(adapter),
      },
      await db.start(),
      db.names
    );

  /** A command of a project that runs `sql`. */
  function runs(sql: string): string {
    const pg = createRequire(import.meta.url).resolve("pg");

    const script = `const { Client } = require(${JSON.stringify(pg)}); const c = new Client(process.env.DATABASE_URL);
      c.connect().then(() => c.query(Buffer.from("${Buffer.from(sql).toString("base64")}", "base64").toString())).then(() => c.end())`;

    return `"${process.execPath}" -e 'eval(Buffer.from("${Buffer.from(script).toString("base64")}", "base64").toString())'`;
  }

  /** A tool without SQL files, as Prisma 8 is, that runs its migrations with `command`. */
  const withoutSql = (prisma: PrismaMigrationAdapter, command: string): MigrationAdapter =>
    Object.assign(Object.create(prisma) as MigrationAdapter, {
      listAppliedMigrations: prisma.listAppliedMigrations.bind(prisma),
      migrateCommand: command,
      migrationsDir: () => null,
    });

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

    await expect(db.plan("branch")).rejects.toMatchObject({
      code: "TABLES_DIFFER",
      message: expect.stringMatching(/the tables changed since .* in a way that no migration tells/),
    });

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
    // Also of a row that both changed before: base's value is what the branch began with now.
    await db.run("branch", "UPDATE customers SET plan = 'free' WHERE id = 1");
    expect(await db.merge("branch")).toMatchObject({ conflicts: [], tables: [{ inserted: 0, updated: 1 }] });
    expect(await ids("base")).toEqual(after);
  });

  it("keeps the target's own value of such a column, also where the branch began with the same one", async () => {
    const db = await create(
      "CREATE TABLE notes (id serial PRIMARY KEY, what text); INSERT INTO notes SELECT FROM generate_series(1, 200);"
    );

    const sql = "ALTER TABLE notes ADD COLUMN lot int NOT NULL DEFAULT floor(random() * 4)";

    await migrate(db, ["base", "branch"], "20260203000000_lots", sql);
    await db.run("branch", "UPDATE notes SET what = 'read'");
    const lots = (): Promise<unknown> => db.run("base", "SELECT id, lot FROM notes ORDER BY id");
    const before = await lots();

    await bringAlong(db);
    expect((await db.merge("branch")).tables).toEqual([{ deleted: 0, inserted: 0, table: "notes", updated: 200 }]);
    expect(await lots()).toEqual(before);
  });

  it("settles only once who filled in a new column", async () => {
    const db = await create();

    await migrate(db, ["base", "branch"], "20260203000000_theme", "ALTER TABLE customers ADD COLUMN theme text DEFAULT 'light'");
    await bringAlong(db);
    // By now most values differ between all three, and people wrote each of them.
    await db.run("branch", "UPDATE customers SET theme = 'branch ' || id");
    await db.run("base", "UPDATE customers SET theme = 'base ' || id");
    await bringAlong(db);

    expect(await db.plan("branch")).toMatchObject({
      conflicts: Array.from({ length: 10 }, () => ({ kind: "both-changed" })),
      warnings: [],
    });
  });

  it("waits with that while the column has another name in one of the databases", async () => {
    const db = await create();
    const sql = "ALTER TABLE customers ADD COLUMN public_id uuid NOT NULL DEFAULT gen_random_uuid()";

    await migrate(db, ["base", "branch"], "20260203000000_ids", sql);
    await db.run("base", "ALTER TABLE customers RENAME COLUMN public_id TO pub");
    await bringAlong(db);
    await db.run("base", "ALTER TABLE customers RENAME COLUMN pub TO public_id");
    await bringAlong(db);

    expect(await db.plan("branch")).toMatchObject({
      tables: [],
      warnings: [expect.stringContaining("gave customers.public_id other values")],
    });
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

  it("has another digest once such a column changed in a row that the target does not have", async () => {
    const db = await create("CREATE TABLE visits (what text); INSERT INTO visits SELECT 'v' || n FROM generate_series(1, 200) n;");
    const column = "ADD COLUMN public_id uuid NOT NULL DEFAULT gen_random_uuid()";

    await migrate(db, ["base", "branch"], "20260203000000_ids", `ALTER TABLE customers ${column}; ALTER TABLE visits ${column}`);
    await db.run("branch", "INSERT INTO customers (id, email) VALUES (70, 'new@x.dev'); UPDATE customers SET plan = 'pro' WHERE id <= 2");
    await db.run("branch", "INSERT INTO visits (what) VALUES ('new'), ('new'), ('v1')");
    await db.run("base", "DELETE FROM customers WHERE id = 1");
    await bringAlong(db);
    const seen = [(await db.plan("branch", { take: take("source") })).digest];

    /** Whether a merge does something else once `public_id` is another one in `rows` of the branch. */
    const isOther = async (rows: string): Promise<boolean> => {
      await db.run("branch", `UPDATE ${rows}`);
      const { digest } = await db.plan("branch", { take: take("source") });
      const isNew = !seen.includes(digest);

      seen.push(digest);

      return isNew;
    };

    const other = "SET public_id = gen_random_uuid() WHERE";

    expect(await isOther(`customers ${other} id = 70`), "a new row").toBe(true);
    expect(await isOther(`customers ${other} id = 1`), "a row that base deleted").toBe(true);
    expect(await isOther(`visits ${other} what = 'new'`), "a row without a key").toBe(true);
    // Base keeps its own value of these.
    expect(await isOther(`customers ${other} id = 2`), "a row that base has").toBe(false);
    expect(await isOther(`customers ${other} id = 3`), "a row that does not come over").toBe(false);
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

  describe("and rows that a migration adds", () => {
    const ROLES = `CREATE TABLE roles (id serial PRIMARY KEY, name text, created_at timestamptz DEFAULT clock_timestamp());
      CREATE TABLE members (customer_id int PRIMARY KEY REFERENCES customers, role_id int REFERENCES roles);
      CREATE TABLE rights (role_id int REFERENCES roles, what text, PRIMARY KEY (role_id, what)); INSERT INTO roles (name) VALUES ('owner'), ('reader');`;

    const ADD_AUDITOR = `WITH added AS (INSERT INTO roles (name) VALUES ('auditor') RETURNING id) INSERT INTO rights SELECT id, 'read' FROM added`;
    const withRoles = (): Promise<MergeDatabases> => create(ROLES);

    const roles = async (db: MergeDatabases, which: Which): Promise<string> =>
      (
        await db.run(
          which,
          "SELECT id, name, (SELECT string_agg(what, '+') FROM rights WHERE role_id = id) AS rights FROM roles ORDER BY id"
        )
      )
        .map(({ id, name, rights }) => `${id} ${name}${rights ? ` ${rights}` : ""}`)
        .join(", ");

    it("takes one with the same number everywhere for one row", async () => {
      const db = await withRoles();

      await migrate(db, ["base", "branch"], "20260210000000_auditor", ADD_AUDITOR);
      await db.run("branch", "INSERT INTO members VALUES (1, 3)");
      await bringAlong(db);

      expect(await db.merge("branch")).toMatchObject({
        conflicts: [],
        stayed: [],
        tables: [{ inserted: 1, table: "members" }],
        warnings: [],
      });

      // What somebody did to it since is a change like any other.
      await db.run("branch", "UPDATE roles SET name = 'inspector' WHERE id = 3");
      await db.run("base", "DELETE FROM rights WHERE role_id = 3");
      expect(await db.merge("branch")).toMatchObject({ conflicts: [], tables: [{ table: "roles", updated: 1 }] });

      // The time of base's row is another one, and comes along.
      expect(await db.merge("base")).toMatchObject({
        conflicts: [],
        tables: [
          { table: "roles", updated: 1 },
          { deleted: 1, table: "rights" },
        ],
      });

      expect([await roles(db, "base"), await roles(db, "branch")]).toEqual([
        "1 owner, 2 reader, 3 inspector",
        "1 owner, 2 reader, 3 inspector",
      ]);
    });

    it("does not take what the branch added for one of the migration, when that has another number there", async () => {
      const db = await withRoles();

      await db.run("branch", "INSERT INTO roles (name) VALUES ('editor'); INSERT INTO members VALUES (1, 3)");
      await migrate(db, ["base", "branch"], "20260210000000_auditor", ADD_AUDITOR);
      await bringAlong(db);
      const merged = await db.merge("branch");

      expect(merged.stayed.map(({ key, table }) => `${table} ${key}`)).toEqual(["roles 3", "members 1"]);

      expect(merged.warnings).toEqual([
        `a migration added roles 4 to both databases, with another key in each, so ${db.names.base} can have it twice now`,
      ]);

      expect(await roles(db, "base")).toBe("1 owner, 2 reader, 3 auditor read, 4 auditor read");
      // And the other way round, where nothing gets lost either.
      const back = await db.merge("base");

      expect(back).toMatchObject({ conflicts: [], tables: [], warnings: [] });
      expect(back.stayed.map(({ key, table }) => `${table} ${key}`)).toEqual(["roles 3", "rights 3,read"]);
      expect(await roles(db, "branch")).toBe("1 owner, 2 reader, 3 editor, 4 auditor read");
    });

    it("tells those rows also after Drizzle changed the table in which it notes them", async () => {
      const db = await withRoles();
      const logs = { logs: [{ schema: "public", table: "changes" }], unsure: [] };

      await db.run("branch", "INSERT INTO roles (name) VALUES ('editor')");
      await db.run("base", "CREATE TABLE changes (id serial PRIMARY KEY, hash text)");
      await db.run("branch", "CREATE TABLE changes (id serial PRIMARY KEY, hash text)");
      await migrate(db, ["base", "branch"], "20260210000000_auditor", ADD_AUDITOR);
      await bringAlong(db, undefined, logs);
      const { stayed, warnings } = await db.merge("branch", { logs });

      expect(stayed.map(({ key, table }) => `${table} ${key}`)).toEqual(["roles 3"]);
      expect(warnings).toHaveLength(1);
      expect(await roles(db, "base")).toBe("1 owner, 2 reader, 3 auditor read, 4 auditor read");
    });

    it("does not take a row for one of the migration when the table was empty before, and base's app came first", async () => {
      const db = await create(
        "CREATE TABLE coupons (id serial PRIMARY KEY, code text); ALTER TABLE orders ADD COLUMN coupon_id int REFERENCES coupons;"
      );

      await db.run("base", "INSERT INTO coupons (code) VALUES ('MINE')");
      await migrate(db, ["base", "branch"], "20260210000000_coupons", "INSERT INTO coupons (code) VALUES ('SAVE10'), ('SAVE20')");
      await db.run("branch", "UPDATE orders SET coupon_id = 1 WHERE id = 1; INSERT INTO orders (customer_id, coupon_id) VALUES (1, 2)");
      await bringAlong(db);
      const { held, stayed } = await db.merge("branch");

      expect(stayed.map(({ key, table }) => `${table} ${key}`)).toEqual(["orders 41", "coupons 1", "coupons 2"]);
      expect(held).toEqual([{ columns: ["coupon_id"], key: ["1"], table: "orders" }]);
      expect(await db.run("base", "SELECT id FROM orders WHERE coupon_id IS NOT NULL")).toEqual([]);
    });

    it("tells that per migration, as something can be added in between", async () => {
      const db = await withRoles();

      await migrate(db, ["base", "branch"], "20260210000000_auditor", "INSERT INTO roles (name) VALUES ('auditor')");
      await db.run("branch", "INSERT INTO roles (name) VALUES ('editor')");
      await migrate(db, ["base", "branch"], "20260211000000_viewer", "INSERT INTO roles (name) VALUES ('viewer')");
      await bringAlong(db);
      expect((await db.merge("branch")).stayed).toMatchObject([{ key: ["4"], table: "roles" }]);
      expect(await roles(db, "base")).toBe("1 owner, 2 reader, 3 auditor, 4 viewer, 5 viewer");
    });

    it("gives the number that follows on what earlier merges brought", async () => {
      const db = await withRoles();

      await db.run("branch", "INSERT INTO roles (name) VALUES ('editor')");
      await db.merge("branch");
      await migrate(db, ["base", "branch"], "20260210000000_auditor", ADD_AUDITOR);
      await bringAlong(db);
      expect(await db.merge("branch")).toMatchObject({ conflicts: [], stayed: [], tables: [] });
      expect(await roles(db, "base")).toBe("1 owner, 2 reader, 3 editor, 4 auditor read");
    });

    it("does the same with a counter that goes down", async () => {
      const db = await create(
        "CREATE TABLE debts (id int GENERATED BY DEFAULT AS IDENTITY (INCREMENT -1) PRIMARY KEY, what text); INSERT INTO debts (what) VALUES ('one'), ('two');"
      );

      const debts = async (which: Which): Promise<string> =>
        (await db.run(which, "SELECT id || ' ' || what AS debt FROM debts ORDER BY id DESC")).map(({ debt }) => debt).join(", ");

      await db.run("branch", "INSERT INTO debts (what) VALUES ('merged')");
      await db.merge("branch");
      await migrate(db, ["base", "branch"], "20260210000000_fee", "INSERT INTO debts (what) VALUES ('fee')");
      await bringAlong(db);
      expect(await debts("start")).toBe("-1 one, -2 two, -3 merged, -4 fee");
      expect(await db.plan("branch")).toMatchObject({ conflicts: [], stayed: [], tables: [], warnings: [] });

      await db.run("branch", "INSERT INTO debts (what) VALUES ('mine')");
      await migrate(db, ["base", "branch"], "20260211000000_late", "INSERT INTO debts (what) VALUES ('late')");
      await bringAlong(db);
      const { stayed, warnings } = await db.merge("branch");

      expect(stayed).toMatchObject([{ key: ["-5"], table: "debts" }]);
      expect(warnings).toMatchObject([expect.stringContaining("a migration added debts -6 to both databases")]);
      expect(await debts("base")).toBe("-1 one, -2 two, -3 merged, -4 fee, -5 late, -6 late");
    });

    it("leaves what a migration did not write as it was, and asks nothing about a time that is the same everywhere", async () => {
      const db =
        await create(`CREATE TABLE teams (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), name text); INSERT INTO teams (name) VALUES ('first');
        CREATE TABLE coupons (id serial PRIMARY KEY, code text); CREATE TABLE jobs (id serial PRIMARY KEY, synced_at timestamptz);
        INSERT INTO jobs (synced_at) SELECT NULL FROM generate_series(1, 8);`);

      await migrate(db, ["base", "branch"], "20260210000000_synced", "UPDATE jobs SET synced_at = '2026-01-01'");

      await db.run(
        "branch",
        "UPDATE teams SET name = 'renamed'; INSERT INTO coupons (code) VALUES ('MINE'); UPDATE jobs SET synced_at = '2030-01-01' WHERE id = 1"
      );

      await bringAlong(db);
      expect(await db.run("start", "SELECT name FROM teams")).toEqual([{ name: "first" }]);

      expect(await db.merge("branch")).toMatchObject({
        conflicts: [],
        stayed: [],
        tables: [
          { table: "teams", updated: 1 },
          { inserted: 1, table: "coupons" },
          { table: "jobs", updated: 1 },
        ],
        warnings: [],
      });

      expect(await db.run("base", "SELECT synced_at::text AS at, count(*)::int AS jobs FROM jobs GROUP BY 1 ORDER BY 1")).toEqual([
        { at: "2026-01-01 00:00:00+00", jobs: 7 },
        { at: "2030-01-01 00:00:00+00", jobs: 1 },
      ]);
    });

    it("waits with that until base and the branch have the same tables again", async () => {
      const db = await withRoles();

      await db.run("branch", "INSERT INTO roles (name) VALUES ('editor')");
      await migrate(db, ["base", "branch"], "20260210000000_auditor", ADD_AUDITOR);
      await db.run("base", "ALTER TABLE roles RENAME COLUMN name TO title");
      await bringAlong(db);
      await expect(db.plan("branch")).rejects.toThrow("roles.name is only in");
      await db.run("base", "ALTER TABLE roles RENAME COLUMN title TO name");
      await bringAlong(db);
      expect((await db.merge("branch")).stayed).toMatchObject([{ key: ["3"], table: "roles" }]);
    });

    it("merges what people changed in the rows of a new table", async () => {
      const db = await withRoles();

      const sql =
        "CREATE TABLE plans (id serial PRIMARY KEY, name text, price int); INSERT INTO plans (name, price) VALUES ('free', 0), ('pro', 10), ('team', 20)";

      await migrate(db, ["base", "branch"], "20260210000000_plans", sql);
      await db.run("branch", "UPDATE plans SET price = 12 WHERE id = 2");
      await db.run("base", "UPDATE plans SET price = 25 WHERE id = 3; DELETE FROM plans WHERE id = 1");
      await bringAlong(db);
      expect(await db.merge("branch")).toMatchObject({ conflicts: [], stayed: [], tables: [{ deleted: 0, inserted: 0, updated: 1 }] });
      expect(await db.merge("base")).toMatchObject({ conflicts: [], stayed: [], tables: [{ deleted: 1, inserted: 0, updated: 1 }] });
      expect(await db.run("branch", "SELECT price FROM plans ORDER BY id")).toEqual([{ price: 12 }, { price: 25 }]);
    });

    it("knows the only row of a new table again after somebody changed it", async () => {
      const db = await create();
      const sql = "CREATE TABLE settings (id serial PRIMARY KEY, theme text); INSERT INTO settings (theme) VALUES ('light')";

      await migrate(db, ["base", "branch"], "20260210000000_settings", sql);
      await db.run("branch", "UPDATE settings SET theme = 'dark'");
      await bringAlong(db);
      expect(await db.merge("branch")).toMatchObject({ conflicts: [], stayed: [], tables: [{ table: "settings", updated: 1 }] });
    });

    it("does not take a time that people set for one that the migration did", async () => {
      const db = await create();

      const sql = `CREATE TABLE plans (id serial PRIMARY KEY, name text, ends_at timestamptz, deleted_at timestamptz, created_at timestamptz DEFAULT now());
        INSERT INTO plans (name, ends_at) VALUES ('free', '2027-01-01'), ('pro', '2027-01-01'), ('team', '2027-01-01'), ('all', '2027-01-01')`;

      await migrate(db, ["base", "branch"], "20260210000000_plans", sql);

      await db.run(
        "branch",
        `UPDATE plans SET deleted_at = '2026-12-01' WHERE id = 1; UPDATE plans SET ends_at = '2028-01-01' WHERE id IN (2, 3);
          UPDATE plans SET created_at = '2020-01-01' WHERE id = 4`
      );

      await db.run("base", "UPDATE plans SET ends_at = '2029-01-01' WHERE id = 3; UPDATE plans SET deleted_at = '2026-12-02' WHERE id = 4");
      await bringAlong(db);
      const { conflicts } = await db.plan("branch");

      expect(conflicts.map(({ key, kind, values }) => [kind, key, values.map(({ column }) => column)])).toEqual([
        ["both-changed", ["3"], ["ends_at"]],
      ]);

      expect((await db.merge("branch", { take: take("target") })).tables).toEqual([
        { deleted: 0, inserted: 0, table: "plans", updated: 2 },
      ]);

      expect(await db.run("base", "SELECT id, ends_at::text, deleted_at::text FROM plans WHERE id < 4 ORDER BY id")).toEqual([
        { deleted_at: "2026-12-01 00:00:00+00", ends_at: "2027-01-01 00:00:00+00", id: 1 },
        { deleted_at: null, ends_at: "2028-01-01 00:00:00+00", id: 2 },
        { deleted_at: null, ends_at: "2029-01-01 00:00:00+00", id: 3 },
      ]);
    });

    it("keeps a time that one side changed where the migration wrote the time that it ran", async () => {
      const db = await create("CREATE TABLE posts (slug text PRIMARY KEY, title text, published_at timestamptz);");
      const sql = "INSERT INTO posts SELECT 'post-' || g, 'Post ' || g, clock_timestamp() FROM generate_series(1, 6) g";

      await migrate(db, ["base", "branch"], "20260210000000_posts", sql);
      await db.run("branch", "UPDATE posts SET published_at = '2030-01-01' WHERE slug = 'post-1'");

      await db.run(
        "base",
        "UPDATE posts SET published_at = NULL WHERE slug = 'post-2'; UPDATE posts SET title = 'Two' WHERE slug = 'post-3'"
      );

      await bringAlong(db);
      expect(await db.merge("branch")).toMatchObject({ conflicts: [], tables: [{ inserted: 0, table: "posts", updated: 1 }] });

      expect(
        await db.run("base", "SELECT published_at::text FROM posts WHERE published_at > '2029-01-01' OR published_at IS NULL ORDER BY slug")
      ).toEqual([{ published_at: "2030-01-01 00:00:00+00" }, { published_at: null }]);

      expect((await db.merge("base")).conflicts).toEqual([]);

      expect(await db.run("branch", "SELECT slug, title FROM posts WHERE published_at IS NULL OR title = 'Two' ORDER BY slug")).toEqual([
        { slug: "post-2", title: "Post 2" },
        { slug: "post-3", title: "Two" },
      ]);
    });

    it("does not ask about a time that a migration wrote, in new rows with any key and in old ones", async () => {
      const db = await create(
        "CREATE TABLE jobs (id serial PRIMARY KEY, name text, synced_at timestamptz); INSERT INTO jobs (name) SELECT 'job ' || g FROM generate_series(1, 20000) g;"
      );

      const sql = `CREATE TABLE roles (name text PRIMARY KEY, created_at timestamptz DEFAULT clock_timestamp()); INSERT INTO roles VALUES ('admin'), ('editor');
        CREATE TABLE customer_roles (customer_id int, role text REFERENCES roles, added_at timestamp DEFAULT now(), PRIMARY KEY (customer_id, role));
        INSERT INTO customer_roles SELECT id, 'editor' FROM customers;
        CREATE TABLE flags (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), name text, created_at timestamptz DEFAULT now());
        INSERT INTO flags VALUES ('00000000-0000-4000-8000-000000000001', 'beta');
        UPDATE jobs SET synced_at = clock_timestamp()`;

      await migrate(db, ["base", "branch"], "20260210000000_roles", sql);
      await db.run("branch", "UPDATE customers SET name = 'renamed' WHERE id = 2; UPDATE jobs SET name = 'mine' WHERE id = 7");
      await db.run("base", "UPDATE jobs SET name = 'theirs' WHERE id = 8");
      await bringAlong(db);

      expect(await db.merge("branch")).toMatchObject({
        conflicts: [],
        stayed: [],
        tables: [
          { table: "customers", updated: 1 },
          { deleted: 0, inserted: 0, table: "jobs", updated: 1 },
        ],
        warnings: [],
      });

      expect(await db.run("base", "SELECT name FROM jobs WHERE id IN (7, 8) ORDER BY id")).toEqual([{ name: "mine" }, { name: "theirs" }]);
    });

    it("warns about rows without a key that have another time everywhere", async () => {
      const db = await create(
        "CREATE TABLE events (what text, at timestamptz DEFAULT clock_timestamp()); INSERT INTO events (what) VALUES ('begin');"
      );

      await migrate(db, ["base", "branch"], "20260210000000_event", "INSERT INTO events (what) VALUES ('migrated')");
      await bringAlong(db);
      const { conflicts, tables, warnings } = await db.merge("branch");

      expect({ conflicts, tables }).toEqual({ conflicts: [], tables: [{ deleted: 0, inserted: 1, table: "events", updated: 0 }] });
      expect(warnings).toMatchObject([expect.stringMatching(/^a migration added events .*migrated.* to both databases/)]);
    });

    it("sees that a migration numbered the rows of another table in another order", async () => {
      const db = await withRoles();

      await db.run("branch", "UPDATE customers SET name = 'renamed' WHERE id = 2");

      const sql =
        "CREATE TABLE profiles (id serial PRIMARY KEY, customer_id int); INSERT INTO profiles (customer_id) SELECT id FROM customers";

      await migrate(db, ["base", "branch"], "20260210000000_profiles", sql);
      const profiles = (): Promise<unknown> => db.run("base", "SELECT * FROM profiles ORDER BY id");
      const before = await profiles();

      await bringAlong(db);
      const { conflicts, stayed, tables } = await db.merge("branch");

      expect({ conflicts, tables }).toEqual({ conflicts: [], tables: [{ deleted: 0, inserted: 0, table: "customers", updated: 1 }] });
      expect(stayed.length).toBeGreaterThan(5);
      expect(await profiles()).toEqual(before);
    });

    it("warns about rows with a random id, which are other ones everywhere", async () => {
      const db = await create("CREATE TABLE teams (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), name text);");

      await db.run("branch", "INSERT INTO teams (name) VALUES ('mine')");

      const sql = `CREATE TABLE seats (id serial PRIMARY KEY, team_id uuid REFERENCES teams); INSERT INTO teams (name) VALUES ('support');
        INSERT INTO seats (team_id) SELECT id FROM teams WHERE name = 'support'`;

      await migrate(db, ["base", "branch"], "20260210000000_support", sql);
      await bringAlong(db);
      const [{ id }] = await db.run("branch", "SELECT id FROM teams WHERE name = 'support'");

      expect(await db.merge("branch")).toMatchObject({
        conflicts: [],
        stayed: [],
        tables: [{ inserted: 2, table: "teams" }],
        warnings: [`a migration added teams ${id} to both databases, with another key in each, so ${db.names.base} can have it twice now`],
      });

      expect((await db.merge("base")).warnings).toHaveLength(1);
    });

    it("warns about rows whose random id the migration made up itself", async () => {
      const db = await create("CREATE TABLE teams (id text PRIMARY KEY, name text); INSERT INTO teams VALUES ('t1', 'first');");
      const sql = "INSERT INTO teams SELECT gen_random_uuid()::text, 'support'; INSERT INTO teams VALUES ('t2', 'second')";

      await migrate(db, ["base", "branch"], "20260210000000_support", sql);
      await bringAlong(db);
      const [{ id }] = await db.run("branch", "SELECT id FROM teams WHERE name = 'support'");

      expect(await db.merge("branch")).toMatchObject({
        conflicts: [],
        tables: [{ deleted: 0, inserted: 1, table: "teams" }],
        warnings: [`a migration added teams ${id} to both databases, with another key in each, so ${db.names.base} can have it twice now`],
      });
    });

    it("does not take a new row for one that a migration added when it points at another one", async () => {
      const db = await create(`CREATE TABLE users (id text PRIMARY KEY); INSERT INTO users VALUES ('u1'), ('u2');
        CREATE TABLE teams (id text PRIMARY KEY, name text); INSERT INTO teams VALUES ('t1', 'first');
        CREATE TABLE members (team_id text REFERENCES teams, user_id text REFERENCES users, role text, PRIMARY KEY (team_id, user_id));`);

      const sql = `INSERT INTO teams SELECT gen_random_uuid()::text, 'support';
        INSERT INTO members SELECT id, 'u1', 'member' FROM teams WHERE name = 'support'`;

      await migrate(db, ["base", "branch"], "20260210000000_support", sql);
      await db.run("branch", "INSERT INTO members VALUES ('t1', 'u2', 'member')");
      await bringAlong(db);
      const [{ id }] = await db.run("branch", "SELECT id FROM teams WHERE name = 'support'");
      const { warnings } = await db.merge("branch");

      expect(warnings.join("\n")).toContain(`${id}/u1`);
      expect(warnings.join("\n")).not.toContain("t1/u2");
    });

    it("knows a row again for which the migration says the id, where others get a random one", async () => {
      const db = await create("CREATE TABLE teams (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), name text);");
      const sql = "INSERT INTO teams VALUES ('00000000-0000-4000-8000-000000000001', 'support')";

      await migrate(db, ["base", "branch"], "20260210000000_support", sql);
      await db.run("branch", "UPDATE teams SET name = 'help'");
      await bringAlong(db);

      expect(await db.merge("branch")).toMatchObject({
        conflicts: [],
        tables: [{ inserted: 0, table: "teams", updated: 1 }],
        warnings: [],
      });
    });

    it("takes out what points at a row that is gone, and what points at that", async () => {
      const grants = `CREATE TABLE grants (role_id int, what text, who text, PRIMARY KEY (role_id, what, who),
        FOREIGN KEY (role_id, what) REFERENCES rights (role_id, what));`;

      const db = await create(ROLES + grants);

      await db.run("branch", "INSERT INTO roles (name) VALUES ('editor')");
      const sql = `${ADD_AUDITOR}; INSERT INTO grants SELECT role_id, what, 'ann' FROM rights`;

      await migrate(db, ["base", "branch"], "20260210000000_auditor", sql);
      await bringAlong(db);
      expect(await db.run("start", "SELECT r.id FROM roles r JOIN grants g ON g.role_id = r.id WHERE r.name = 'auditor'")).toEqual([]);
      expect(await db.run("start", "SELECT FROM grants g WHERE NOT EXISTS (SELECT FROM rights r WHERE r.role_id = g.role_id)")).toEqual([]);
    });

    it("fills a table that never had a row, next to one that still has none", async () => {
      const db = await create("CREATE TABLE drafts (id serial PRIMARY KEY, what text); CREATE TABLE ideas (id serial PRIMARY KEY);");

      await migrate(db, ["base", "branch"], "20260210000000_draft", "INSERT INTO drafts (what) VALUES ('first')");
      await bringAlong(db);
      expect(await db.merge("branch")).toMatchObject({ conflicts: [], stayed: [], tables: [], warnings: [] });
      expect(await db.run("start", "SELECT * FROM drafts")).toEqual([{ id: 1, what: "first" }]);
    });

    it("keeps a row that points at nothing when it takes out what others point at", async () => {
      // One of the two columns is empty, so Postgres does not look for the other.
      const notes = `CREATE TABLE notes (role_id int PRIMARY KEY, what text, FOREIGN KEY (role_id, what) REFERENCES rights (role_id, what));
        INSERT INTO notes VALUES (99, NULL);`;

      const db = await create(ROLES + notes);

      await db.run("branch", "INSERT INTO roles (name) VALUES ('editor')");
      await migrate(db, ["base", "branch"], "20260210000000_auditor", ADD_AUDITOR);
      await bringAlong(db);
      expect(await db.run("start", "SELECT role_id FROM notes")).toEqual([{ role_id: 99 }]);
    });

    it("keeps what already pointed at nothing before a migration added rows", async () => {
      const db = await create(`CREATE TABLE roles (id serial PRIMARY KEY, name text); INSERT INTO roles (name) VALUES ('owner');
        CREATE TABLE rights (role_id int PRIMARY KEY, note text); INSERT INTO rights VALUES (98, 'old'), (99, 'old');
        ALTER TABLE rights ADD FOREIGN KEY (role_id) REFERENCES roles NOT VALID;`);

      await db.run("branch", "INSERT INTO roles (name) VALUES ('editor')");
      await migrate(db, ["base", "branch"], "20260210000000_auditor", "INSERT INTO roles (name) VALUES ('auditor')");
      await db.run("branch", "DELETE FROM rights WHERE role_id = 99");
      await bringAlong(db);

      expect(await db.merge("branch")).toMatchObject({
        conflicts: [],
        tables: expect.arrayContaining([{ deleted: 1, inserted: 0, table: "rights", updated: 0 }]),
      });
    });

    it("gives a row the same number when its migration has to run twice", async () => {
      const db = await create(`CREATE TABLE roles (id serial PRIMARY KEY, name text); INSERT INTO roles (name) VALUES ('owner'), ('reader');
        CREATE TABLE levels (id serial PRIMARY KEY, name text); INSERT INTO levels VALUES (6, 'high'); SELECT setval('levels_id_seq', 7, false);`);

      const sql = "DO $$ BEGIN INSERT INTO roles (name) VALUES ('auditor'); INSERT INTO levels (name) VALUES ('low'); COMMIT; END $$";

      await migrate(db, ["base", "branch"], "20260210000000_auditor", sql);
      await bringAlong(db);
      expect(await db.run("start", "SELECT id FROM roles ORDER BY id")).toEqual([{ id: 1 }, { id: 2 }, { id: 3 }]);
      expect(await db.run("start", "SELECT id FROM levels ORDER BY id")).toEqual([{ id: 6 }, { id: 7 }]);
      expect(await db.merge("branch")).toMatchObject({ conflicts: [], stayed: [], tables: [] });
    });

    it.each([
      ["ran", ""],
      ["ran before it failed", " && exit 3"],
    ])("does not mix up the rows of migrations that one command %s", async (_title, end) => {
      const db = await withRoles();
      const prisma = new PrismaMigrationAdapter();
      const names = ["20260210000000_auditors", "20260211000000_viewer"];
      const [auditors, viewer] = ["('auditor'), ('controller')", "('viewer')"].map((values) => `INSERT INTO roles (name) VALUES ${values}`);

      await migrate(db, ["base", "branch"], names[0], auditors);
      await db.run("branch", "INSERT INTO roles (name) VALUES ('editor')");
      await migrate(db, ["base", "branch"], names[1], viewer);

      const command = runs(
        [auditors, viewer, ...names.map((name) => `INSERT INTO _prisma_migrations (migration_name) VALUES ('${name}')`)].join("; ")
      );

      const adapter = Object.assign(Object.create(prisma) as MigrationAdapter, {
        listAppliedMigrations: prisma.listAppliedMigrations.bind(prisma),
        migrateCommand: command + end,
        migrationsDir: () => null,
      });

      if (end !== "") {
        await expect(bringAlong(db, adapter)).rejects.toThrow(/exited with code 3/);
      }

      expect(await bringAlong(db, adapter)).toMatchObject({ dbName: db.names.start });
      // Most of what the command added has the same number everywhere, and still number 5 is another row in the branch.
      expect(await db.merge("branch")).toMatchObject({ conflicts: [], stayed: [{ key: ["5"], table: "roles" }] });
      expect(await roles(db, "base")).toBe("1 owner, 2 reader, 3 auditor, 4 controller, 5 viewer, 6 viewer");
    });

    it("tells the numbers of one table from those of another", async () => {
      const db = await create(`${ROLES} CREATE TABLE teams (id serial PRIMARY KEY, name text);`);

      await db.run("branch", "UPDATE roles SET name = 'boss' WHERE id = 1");
      const sql = "INSERT INTO teams (name) VALUES ('everybody'); INSERT INTO roles (name) VALUES ('auditor')";

      await migrate(db, ["base", "branch"], "20260210000000_teams", sql);
      await bringAlong(db);
      expect(await db.merge("branch")).toMatchObject({ conflicts: [], stayed: [], tables: [{ inserted: 0, table: "roles", updated: 1 }] });
      expect(await roles(db, "base")).toBe("1 boss, 2 reader, 3 auditor");
    });

    it("follows a random id to what points at it through another table", async () => {
      // By name, the ones that point come before what they point at.
      const db = await create(`CREATE TABLE people (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), name text);
        CREATE TABLE members (person uuid PRIMARY KEY REFERENCES people, since int);
        CREATE TABLE jobs (name text PRIMARY KEY, member uuid REFERENCES members);`);

      const sql = `WITH p AS (INSERT INTO people (name) VALUES ('robot') RETURNING id), m AS (INSERT INTO members SELECT id, 2026 FROM p RETURNING person)
        INSERT INTO jobs SELECT 'backup', person FROM m`;

      await migrate(db, ["base", "branch"], "20260210000000_robot", sql);
      await bringAlong(db);
      expect((await db.plan("branch")).conflicts).toEqual([]);
    });

    it("asks about a time in one row that a migration wrote and both changed", async () => {
      const db = await create();
      const sql = "CREATE TABLE jobs (name text PRIMARY KEY, runs_at timestamptz); INSERT INTO jobs VALUES ('backup', '2026-01-01')";

      await migrate(db, ["base", "branch"], "20260210000000_jobs", sql);
      await db.run("branch", "UPDATE jobs SET runs_at = '2026-02-01'");
      await db.run("base", "UPDATE jobs SET runs_at = '2026-03-01'");
      await bringAlong(db);

      expect((await db.plan("branch")).conflicts).toMatchObject([
        { key: ["backup"], kind: "both-changed", values: [{ start: "2026-01-01 00:00:00+00" }] },
      ]);
    });

    it("notes what a command did that failed halfway", async () => {
      const db = await withRoles();
      const prisma = new PrismaMigrationAdapter();

      await db.run("base", "INSERT INTO roles (name) VALUES ('made in base')");
      const name = "20260210000000_auditor";

      await migrate(db, ["base", "branch"], name, "INSERT INTO roles (name) VALUES ('auditor'); ALTER TABLE roles ADD COLUMN level int");
      await db.run("branch", "INSERT INTO members VALUES (1, 3)");

      const command = runs(
        `INSERT INTO roles (name) VALUES ('auditor'); ALTER TABLE roles ADD COLUMN level int; INSERT INTO _prisma_migrations (migration_name) VALUES ('${name}')`
      );

      const adapter = Object.assign(Object.create(prisma) as MigrationAdapter, {
        listAppliedMigrations: prisma.listAppliedMigrations.bind(prisma),
        migrateCommand: `${command} && exit 3`,
        migrationsDir: () => null,
      });

      await expect(bringAlong(db, adapter)).rejects.toThrow(/exited with code 3/);
      await bringAlong(db, adapter);
      expect((await db.merge("branch")).stayed.map(({ key, table }) => `${table} ${key}`)).toEqual(["roles 3", "members 1"]);
      expect(await db.run("base", "SELECT * FROM members")).toEqual([]);
      expect(await db.run("start", "SELECT count(*)::int AS columns FROM branchkit_merge.added_columns")).toEqual([{ columns: 1 }]);
    });

    it("finishes that at the next merge when it was cut short", async () => {
      const db = await withRoles();

      await db.run("branch", "INSERT INTO roles (name) VALUES ('editor')");
      await migrate(db, ["base", "branch"], "20260210000000_auditor", ADD_AUDITOR);
      const names = { ...db.names, base: "gone" };

      const request = {
        histories: [{ adapter: new PrismaMigrationAdapter() }],
        connectionString: server.url,
        connector: createConnector(server.url),
        dirs: [dir],
        onEvent: () => {},
      };

      await expect(migrateStart(request, await db.start(), names)).rejects.toThrow('database "gone" does not exist');
      await bringAlong(db);
      expect((await db.merge("branch")).stayed).toMatchObject([{ key: ["3"], table: "roles" }]);
    });
  });

  describe("and values that both sides changed in a row that a migration wrote", () => {
    const SETTINGS = `CREATE TABLE settings (id int PRIMARY KEY, api_token uuid DEFAULT gen_random_uuid(), next_run timestamptz DEFAULT now(), n int);
      INSERT INTO settings (id) SELECT generate_series(1, 6);`;

    const THEME = "ALTER TABLE settings ADD COLUMN theme text; UPDATE settings SET theme = 'dark'";

    const columnsOf = ({ conflicts }: Awaited<ReturnType<MergeDatabases["plan"]>>): unknown =>
      conflicts.map(({ key, kind, values }) => [kind, key, values.map(({ column }) => column)]);

    it.each([1, 6])("asks about each when the migration left them alone, in a table of %i rows", async (rows) => {
      const db = await create(`${SETTINGS} DELETE FROM settings WHERE id > ${rows};`);

      await db.run("branch", "UPDATE settings SET api_token = '00000000-0000-0000-0000-00000000000b', next_run = '2030-01-01'");
      await db.run("base", "UPDATE settings SET api_token = '00000000-0000-0000-0000-00000000000a', next_run = '2031-01-01'");
      await migrate(db, ["base", "branch"], "20260210000000_theme", THEME);
      await bringAlong(db);
      const wanted = Array.from({ length: rows }, (_, i) => ["both-changed", [String(i + 1)], ["api_token", "next_run"]]);

      expect(columnsOf(await db.plan("branch"))).toEqual(wanted);
      expect(columnsOf(await db.plan("base"))).toEqual(wanted);
    });

    it("asks when the migration wrote them in too few rows to tell", async () => {
      const db = await create(`${SETTINGS} DELETE FROM settings WHERE id > 1;`);

      await migrate(db, ["base", "branch"], "20260210000000_next", "UPDATE settings SET next_run = '2027-01-01'");
      await db.run("branch", "UPDATE settings SET next_run = '2030-01-01'");
      await db.run("base", "UPDATE settings SET next_run = '2031-01-01'");
      await bringAlong(db);
      expect(columnsOf(await db.plan("branch"))).toEqual([["both-changed", ["1"], ["next_run"]]]);
    });

    it("asks about nothing that the migration made: a new column, new rows, and a time in many rows", async () => {
      const db = await create(`${SETTINGS} CREATE TABLE plans (name text PRIMARY KEY, made_at timestamptz DEFAULT clock_timestamp());
        INSERT INTO plans VALUES ('free'), ('pro');`);

      await db.run("all", "DELETE FROM plans WHERE name = 'pro'");

      const sql = `ALTER TABLE plans ADD COLUMN public_id uuid DEFAULT gen_random_uuid(); INSERT INTO plans VALUES ('team');
        UPDATE settings SET next_run = clock_timestamp()`;

      await migrate(db, ["base", "branch"], "20260210000000_plans", sql);
      await bringAlong(db);
      expect(await db.merge("branch")).toMatchObject({ conflicts: [], tables: [], warnings: [] });
    });

    it("knows the rows again after migrations gave the table and its key other names", async () => {
      const db = await create(`${SETTINGS} DELETE FROM settings WHERE id > 1;`);

      await db.run("branch", "UPDATE settings SET next_run = '2030-01-01'");
      await db.run("base", "UPDATE settings SET next_run = '2031-01-01'");
      await migrate(db, ["base", "branch"], "20260210000000_theme", THEME);

      await migrate(
        db,
        ["base", "branch"],
        "20260211000000_names",
        "ALTER TABLE settings RENAME COLUMN id TO number; ALTER TABLE settings RENAME COLUMN next_run TO runs_at; ALTER TABLE settings RENAME TO options; UPDATE options SET n = 1"
      );

      await bringAlong(db);
      expect(columnsOf(await db.plan("branch"))).toEqual([["both-changed", ["1"], ["runs_at"]]]);
    });

    it("goes by how the rows were before the migrations that it still has to look at, not before older ones", async () => {
      const db = await create(`${SETTINGS} DELETE FROM settings WHERE id > 1;`);

      await db.run("branch", "UPDATE settings SET next_run = '2030-01-01'");
      await migrate(db, ["base", "branch"], "20260210000000_theme", THEME);
      await bringAlong(db);
      await db.merge("branch");
      await db.run("branch", "UPDATE settings SET next_run = '2032-01-01'");
      await db.run("base", "UPDATE settings SET next_run = '2033-01-01'");
      await migrate(db, ["base", "branch"], "20260211000000_n", "UPDATE settings SET n = 1");
      // While the tables differ, the rows are not looked at, and another migration can follow.
      await db.run("base", "ALTER TABLE settings RENAME COLUMN n TO m");
      await bringAlong(db);
      await db.run("base", "ALTER TABLE settings RENAME COLUMN m TO n");
      await migrate(db, ["base", "branch"], "20260212000000_n", "UPDATE settings SET n = 2");
      await bringAlong(db);
      const plan = await db.plan("branch");

      expect(columnsOf(plan)).toEqual([["both-changed", ["1"], ["next_run"]]]);
      expect(plan.conflicts[0].values[0].start).toContain("2030-01-01");
    });

    it("takes a table whose key a migration replaced for a new one", async () => {
      const db = await create(`${SETTINGS} DELETE FROM settings WHERE id > 1;`);

      const sql =
        "ALTER TABLE settings ADD COLUMN name text; UPDATE settings SET name = 'one'; ALTER TABLE settings DROP COLUMN id, ADD PRIMARY KEY (name)";

      await migrate(db, ["base", "branch"], "20260210000000_key", sql);
      await bringAlong(db);
      expect(await db.merge("branch")).toMatchObject({ conflicts: [], tables: [] });
    });
  });

  describe("with Drizzle", () => {
    const LOG = "drizzle.__drizzle_migrations";
    const CREATE_LOG = `CREATE SCHEMA drizzle; CREATE TABLE ${LOG} (id serial, hash text, created_at bigint, name text);`;
    const RAISE = "UPDATE orders SET total = total * 10";
    const when = Date.UTC(2026, 1, 1, 12, 0, 0, 345);
    const before = { "0000_raise.sql": RAISE, "meta/_journal.json": JSON.stringify({ entries: [{ idx: 0, tag: "0000_raise", when }] }) };
    const after = { "20260201120000_raise/migration.sql": RAISE };
    const totals = (db: MergeDatabases): Promise<unknown> => db.run("start", "SELECT sum(total)::int AS sum FROM orders");

    /** Merges with nothing but `files` in Drizzle's folder. */
    async function bringWith(db: MergeDatabases, files: Record<string, string>): Promise<void> {
      await rm(join(dir, "drizzle"), { force: true, recursive: true });
      await writeFiles(join(dir, "drizzle"), files);
      await bringAlong(db, new DrizzleMigrationAdapter());
    }

    it("does not run a migration again that has another name since Drizzle Kit was upgraded", async () => {
      const db = await create(`CREATE SCHEMA drizzle; CREATE TABLE ${LOG} (id serial, hash text, created_at bigint);`);

      await both(db, `${RAISE}; INSERT INTO ${LOG} (hash, created_at) VALUES ('one', ${when})`);
      await bringWith(db, before);
      expect(await totals(db)).toEqual([{ sum: 82_000 }]);

      // `drizzle-kit up`, and then an older migration with the same words in its name, of a branch that was merged later.
      const files = { ...after, "20260131120000_raise/migration.sql": "UPDATE orders SET total = total + 1" };

      await both(db, `ALTER TABLE ${LOG} ADD COLUMN name text; UPDATE ${LOG} SET name = '20260201120000_raise'`);
      await bringWith(db, files);
      expect(await totals(db)).toEqual([{ sum: 82_000 }]);

      await both(
        db,
        `UPDATE orders SET total = total + 1; INSERT INTO ${LOG} (hash, created_at, name) VALUES ('two', 1769860800000, '20260131120000_raise')`
      );

      await bringWith(db, files);
      await bringWith(db, files);
      expect(await totals(db)).toEqual([{ sum: 82_040 }]);
    });

    it("runs migrations in the order in which they were run, also when one was generated before the other", async () => {
      const db = await create(CREATE_LOG);
      const [raise, add] = ["UPDATE orders SET total = total * 2", "UPDATE orders SET total = total + 10"];

      await both(db, `${raise}; INSERT INTO ${LOG} (hash, created_at, name) VALUES ('one', 20260202, '20260202120000_raise')`);
      await both(db, `${add}; INSERT INTO ${LOG} (hash, created_at, name) VALUES ('two', 20260201, '20260201120000_add')`);
      await db.run("branch", "UPDATE orders SET total = 7 WHERE id = 1");
      await bringWith(db, { "20260201120000_add/migration.sql": add, "20260202120000_raise/migration.sql": raise });

      expect(await db.merge("branch")).toMatchObject({
        conflicts: [],
        tables: [{ deleted: 0, inserted: 0, table: "orders", updated: 1 }],
      });
    });

    it("does not run a migration again when a main branch without the upgrade is checked out once more", async () => {
      const db = await create(CREATE_LOG);

      await both(db, `${RAISE}; INSERT INTO ${LOG} (hash, created_at, name) VALUES ('one', ${when}, '20260201120000_raise')`);
      await bringWith(db, after);
      await bringWith(db, before);
      expect(await totals(db)).toEqual([{ sum: 82_000 }]);
    });
  });

  it("says so when a migration can't be found, or fails", async () => {
    const db = await create();

    for (const which of ["base", "branch"] as const) {
      await db.run(which, "INSERT INTO _prisma_migrations (migration_name) VALUES ('20260206000000_gone')");
    }

    await expect(bringAlong(db)).rejects.toThrow(`its SQL is not in ${dir}`);

    for (const sql of ["ALTER TABLE nothing ADD COLUMN x int", "BEGIN; ALTER TABLE nothing ADD COLUMN x int; COMMIT"]) {
      await migrate(db, [], "20260206000000_gone", sql);

      await expect(bringAlong(db)).rejects.toMatchObject({
        code: "MIGRATIONS_FAILED",
        message: expect.stringMatching(/can't be run on the data it began with \(relation "nothing" does not exist\)/),
      });
    }
  });

  it("stops when the command of a tool without SQL files runs more than the branch did", async () => {
    const db = await create();
    const ran = (name: string): string => `INSERT INTO _prisma_migrations (migration_name) VALUES ('${name}')`;

    await db.run("base", ran("20260207000000_note"));
    await db.run("branch", ran("20260207000000_note"));

    await expect(
      bringAlong(db, withoutSql(new PrismaMigrationAdapter(), runs(`${ran("20260207000000_note")}; ${ran("20260208000000_more")}`)))
    ).rejects.toMatchObject({
      code: "MIGRATIONS_FAILED",
      message: expect.stringContaining(
        `also ran 20260208000000_more on the data the branch began with, which ${db.names.branch} lacks. Run it there first, and on ${db.names.base}`
      ),
    });
  });

  it("has a tool without SQL files run its own command", async () => {
    const db = await create();
    const sql = "ALTER TABLE orders ADD COLUMN note text; INSERT INTO _prisma_migrations (migration_name) VALUES ('20260207000000_note')";

    await db.run("base", sql);
    await db.run("branch", sql);
    const adapter = (command: string): MigrationAdapter => withoutSql(new PrismaMigrationAdapter(), command);

    await expect(bringAlong(db, adapter("true"))).rejects.toMatchObject({
      code: "MIGRATIONS_FAILED",
      message: expect.stringContaining("true did not run 20260207000000_note on the data the branch began with"),
    });

    await expect(bringAlong(db, adapter("exit 3"))).rejects.toThrow(/exited with code 3/);
    // It would run this one too, which neither database has.
    await migrate(db, [], "20260299000000_later", "SELECT 1");

    await expect(bringAlong(db, adapter(runs(sql)))).rejects.toThrow(
      new RegExp(
        `^${db.names.branch} lacks 20260299000000_later, which is in ${dir}, .*\\. Run \`branchkit run -- .*\` in its checkout first$`
      )
    );

    await rm(join(dir, "prisma/migrations/20260299000000_later"), { recursive: true });
    await bringAlong(db, adapter(runs(sql)));
    expect(await db.merge("branch")).toMatchObject({ merged: true, tables: [] });
  });

  it("runs a tool's own command in the package with its config, in one of several folders", async () => {
    const db = await create();

    const sql =
      "INSERT INTO customers (email) VALUES ('new@x.dev'); INSERT INTO _prisma_migrations (migration_name) VALUES ('20260207000000_note')";

    await db.run("base", sql);
    await db.run("branch", sql);
    await writeFiles(dir, { "prisma/shop/prisma.config.ts": "", "prisma/users/schema.prisma": "" });

    const prisma = new PrismaMigrationAdapter("prisma/shop/db/migrations/app");
    const bring = (command: string): Promise<MergeStart> => bringAlong(db, [{ adapter: withoutSql(prisma, command), table: "shop" }]);

    await writeFiles(dir, { "prisma/shop/db/migrations/app/20260299000000_later/migration.sql": "SELECT 1" });
    await expect(bring("exit 3")).rejects.toThrow(`in ${dir}/prisma/shop first`);
    await rm(join(dir, "prisma/shop/db/migrations/app/20260299000000_later"), { recursive: true });
    // Not that a promote works without: with several folders it refuses.
    await expect(bring("exit 3")).rejects.toThrow("and a merge needs that. `branchkit diff` shows the rows, to bring them over by hand");

    // It would take the first of several configs, which can be for another database.
    await expect(bringAlong(db, [{ adapter: withoutSql(prisma, "exit 3"), needsConfig: true, table: "shop" }])).rejects.toThrow(
      `\`exit 3\` can take another one of the configs in ${dir}/prisma/shop. \`branchkit diff\` shows the rows`
    );

    await bring(`test -f prisma.config.ts && ${runs(sql)}`);
    expect(await db.merge("branch")).toMatchObject({ merged: true, tables: [] });
  });

  describe("in several folders", () => {
    const CHANGE = "20260201000000_change";
    const shop = { adapter: new PrismaMigrationAdapter(), table: "shop" };
    const users = { adapter: new PrismaMigrationAdapter("prisma/users/migrations", undefined, "users"), table: "users" };

    const CREATE_USERS = "CREATE SCHEMA users; CREATE TABLE users._prisma_migrations (LIKE _prisma_migrations INCLUDING ALL)";
    const CREATE_ROLE = "CREATE TABLE role (id serial PRIMARY KEY, name text)";

    const createBoth = (): Promise<MergeDatabases> => create(`${CREATE_USERS}; SET search_path = users; ${CREATE_ROLE}`);

    /** Runs a migration of the other folder in both databases. */
    const migrateUsers = async (db: MergeDatabases, name: string, text: string): Promise<void> => {
      await writeFiles(dir, { [`prisma/users/migrations/${name}/migration.sql`]: text });
      await both(db, `SET search_path = users; ${text}; INSERT INTO _prisma_migrations (migration_name) VALUES ('${name}')`);
    };

    /** What was run on the start. */
    const steps = async (db: MergeDatabases, histories: MigrationAdapter | MigrationHistory[]): Promise<string[]> => {
      log.length = 0;
      await bringAlong(db, histories);

      return log.flatMap((line) => /^step:start run (.*) on the data/.exec(line)?.[1].split(", ") ?? []);
    };

    it("runs each migration once, also when two have the same name", async () => {
      const db = await createBoth();
      const text = "INSERT INTO role (name) VALUES ('admin')";

      await migrate(db, ["base", "branch"], CHANGE, "ALTER TABLE customers ADD COLUMN age int");
      expect(await steps(db, [shop, users])).toEqual([CHANGE]);
      await migrateUsers(db, CHANGE, text);
      expect(await steps(db, [shop, users])).toEqual([CHANGE]);
      expect(await steps(db, [shop, users])).toEqual([]);
      // Also in another order, when the table got another name, and when the project has a single folder now.
      expect(await steps(db, [users, { ...shop, table: "moved" }])).toEqual([]);
      expect(await steps(db, users.adapter)).toEqual([]);
      expect(await db.run("start", "SELECT name FROM users.role")).toEqual([{ name: "admin" }]);
      expect(await db.merge("branch")).toMatchObject({ merged: true, tables: [] });
    });

    it("runs none again that was run while the project had a single folder", async () => {
      const db = await createBoth();

      await migrate(db, ["base", "branch"], CHANGE, "UPDATE orders SET total = total * 100");
      expect(await steps(db, shop.adapter)).toEqual([CHANGE]);
      await migrateUsers(db, "20260201000000_role", "INSERT INTO role (name) VALUES ('admin')");
      expect(await steps(db, [users, shop])).toEqual(["20260201000000_role"]);
      expect(await db.merge("branch")).toMatchObject({ merged: true, tables: [] });
    });

    it("knows that it was of the folder that is checked, also when another one has a migration with the same name", async () => {
      const db = await createBoth();

      await migrate(db, ["base", "branch"], CHANGE, "UPDATE orders SET total = total * 100");
      expect(await steps(db, shop.adapter)).toEqual([CHANGE]);
      await migrateUsers(db, CHANGE, "INSERT INTO role (name) VALUES ('admin')");
      expect(await steps(db, [users, shop])).toEqual([CHANGE]);
      expect(await db.run("start", "SELECT name FROM users.role")).toEqual([{ name: "admin" }]);
      expect(await db.merge("branch")).toMatchObject({ merged: true, tables: [] });
    });

    it("runs them in the order in which they were made, as one can build on one of another folder", async () => {
      const db = await createBoth();

      await migrate(db, ["base", "branch"], "20260201000000_code", "ALTER TABLE customers ADD COLUMN code int UNIQUE");
      await migrateUsers(db, "20260202000000_link", "ALTER TABLE role ADD COLUMN code int REFERENCES public.customers (code)");
      await migrate(db, ["base", "branch"], "20260203000000_role", "ALTER TABLE customers ADD COLUMN role int REFERENCES users.role");
      expect(await steps(db, [users, shop])).toEqual(["20260201000000_code", "20260202000000_link", "20260203000000_role"]);
      expect(await db.merge("branch")).toMatchObject({ merged: true, tables: [] });
    });

    it("makes the schema of a folder that is new, as Prisma does", async () => {
      const db = await create();

      await both(db, CREATE_USERS);
      await migrateUsers(db, "0_init", CREATE_ROLE);
      await db.run("branch", "INSERT INTO users.role (name) VALUES ('admin')");
      expect(await steps(db, [shop, users])).toEqual(["0_init"]);
      expect(await db.merge("branch")).toMatchObject({ merged: true, tables: [{ inserted: 1 }] });
    });

    it("leaves out the baseline of a tool that is new since the branch began: its tables were there", async () => {
      const db = await create(CREATE_ROLE);

      await writeFiles(dir, { "prisma/users/migrations/0_init/migration.sql": CREATE_ROLE });
      await both(db, `${CREATE_USERS}; ALTER TABLE users._prisma_migrations ADD COLUMN applied_steps_count int`);
      await both(db, "INSERT INTO users._prisma_migrations (migration_name, applied_steps_count) VALUES ('0_init', 0)");
      await migrateUsers(db, "20260202000000_rank", "ALTER TABLE public.role ADD COLUMN rank int");
      expect(await steps(db, [shop, users])).toEqual(["20260202000000_rank"]);
      expect(await db.merge("branch")).toMatchObject({ merged: true, tables: [] });
    });

    describe("of Drizzle before 1.0, in one table", () => {
      const [LOG, RAISE] = ["drizzle.__drizzle_migrations", "UPDATE orders SET total = total * 100"];

      const createLog = async (more = ""): Promise<MergeDatabases> =>
        create(`CREATE SCHEMA drizzle; CREATE TABLE ${LOG} (id serial PRIMARY KEY, hash text NOT NULL, created_at bigint); ${more}`);

      /** One in the folder `folder`, made on `day`. */
      const write = (folder: string, day: number, sql: string): Promise<string> =>
        writeFiles(dir, {
          [`prisma/${folder}/0001_raise.sql`]: sql,
          [`prisma/${folder}/meta/_journal.json`]: JSON.stringify({
            entries: [{ idx: 1, tag: "0001_raise", when: Date.UTC(2026, 0, day) }],
          }),
        });

      const run = (db: MergeDatabases, day: number, sql: string, table = LOG): Promise<unknown> =>
        both(db, `${sql}; INSERT INTO ${table} (hash, created_at) VALUES ('raise', ${Date.UTC(2026, 0, day)})`);

      const drizzle = (folder: string, ...beside: string[]): DrizzleMigrationAdapter =>
        new DrizzleMigrationAdapter(`prisma/${folder}`, undefined, { beside: beside.map((one) => `prisma/${one}`) });

      const several = (...folders: [string, ...string[]]): MigrationHistory[] => [shop, { adapter: drizzle(...folders), table: LOG }];

      it("knows one that is called by its folder, once that folder was moved", async () => {
        const db = await createLog();

        await write("a", 5, "SELECT 1");
        await write("b", 6, RAISE);
        await run(db, 6, RAISE);
        expect(await steps(db, several("a", "b"))).toEqual(["prisma/b/0001_raise"]);
        await write("c", 6, RAISE);
        expect(await steps(db, several("a", "c"))).toEqual([]);
        expect(await db.merge("branch")).toMatchObject({ merged: true, tables: [] });
      });

      it.each([
        ["while the project had several folders", () => several("b", "c")],
        ["while it had a single one", () => drizzle("b")],
      ])("knows one that was run %s, once another folder has one with its name", async (_, before) => {
        const db = await createLog();

        await write("b", 6, RAISE);
        await run(db, 6, RAISE);
        expect(await steps(db, before())).toEqual(["0001_raise"]);
        await write("a", 7, "UPDATE customers SET plan = plan || '!'");
        await run(db, 7, "UPDATE customers SET plan = plan || '!'");
        // The name now says the one of the other folder.
        expect(await steps(db, several("a", "b"))).toEqual(["0001_raise"]);
        expect(await db.merge("branch")).toMatchObject({ merged: true, tables: [] });
      });

      it("knows one that got another name with Drizzle Kit 1.0, beside a folder that has one with its old name", async () => {
        const [other, name, text] = ["public.log", "20260106000000_raise", "UPDATE customers SET plan = plan || '!'"];
        const db = await createLog(`CREATE TABLE ${other} (LIKE ${LOG} INCLUDING ALL)`);

        const inTable = (folder: string, table: string): MigrationHistory => ({
          adapter: new DrizzleMigrationAdapter(folder, undefined, { tables: { others: [], own: [table] } }),
          table,
        });

        await write("migrations", 6, RAISE);
        await run(db, 6, RAISE);
        expect(await steps(db, drizzle("migrations"))).toEqual(["0001_raise"]);
        await rm(join(dir, "prisma/migrations"), { recursive: true });
        await writeFiles(dir, { [`prisma/migrations/${name}/migration.sql`]: RAISE });
        await both(db, `ALTER TABLE ${LOG} ADD COLUMN name text; UPDATE ${LOG} SET name = '${name}'`);
        await write("a", 7, text);
        await run(db, 7, text, other);
        expect(await steps(db, [inTable("prisma/a", other), inTable("prisma/migrations", LOG)])).toEqual(["0001_raise"]);
        expect(await db.merge("branch")).toMatchObject({ merged: true, tables: [] });
      });
    });
  });

  it("runs a migration in the schema of the connection string, as Prisma does", async () => {
    const db = await create(`CREATE SCHEMA "my app"; ALTER TABLE _prisma_migrations SET SCHEMA "my app";
      CREATE TABLE "my app".plans (name text PRIMARY KEY);`);

    const [name, sql] = ["20260207000000_price", "ALTER TABLE plans ADD COLUMN price int; INSERT INTO plans VALUES ('team', 5)"];

    await migrate(db, [], name, sql);

    for (const which of ["base", "branch"] as const) {
      await db.run(which, `SET search_path = "my app"; ${sql}; INSERT INTO _prisma_migrations (migration_name) VALUES ('${name}')`);
    }

    await bringAlong(db, new PrismaMigrationAdapter(undefined, undefined, "my app"));
    expect(await db.run("start", `SELECT * FROM "my app".plans`)).toEqual([{ name: "team", price: 5 }]);
  });

  it("does nothing in a project without migrations", async () => {
    const db = await create();

    await db.run("branch", "UPDATE orders SET total = 0 WHERE id = 1");
    await bringAlong(db, []);
    expect(await db.merge("branch")).toMatchObject({ merged: true, tables: [{ updated: 1 }] });
    await db.run("base", "DROP TABLE _prisma_migrations");

    const unknown = Object.assign(Object.create(new PrismaMigrationAdapter()) as MigrationAdapter, {
      listAppliedMigrations: () => Promise.resolve(null),
    });

    await expect(bringAlong(db, unknown)).rejects.toThrow(`could not read which migrations were run on ${db.names.branch}`);
  });
});
