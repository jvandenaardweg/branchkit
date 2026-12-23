/**
 * {@link ./schema-diff} against a REAL Postgres server via testcontainers: that is where the catalog
 * queries are proven. Docker required; the suite is skipped without it.
 */
import { execFileSync } from "node:child_process";

import type { StartedPostgreSqlContainer } from "@testcontainers/postgresql";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { PgConnector } from "./pg-ports";
import { computeSchemaDiff, type SchemaDiffResult, type TableSchemaDiff } from "./schema-diff";
import { startPostgres } from "./testing/postgres-container";

function hasDocker(): boolean {
  try {
    execFileSync("docker", ["info"], { stdio: "ignore", timeout: 8000 });
    return true;
  } catch {
    return false;
  }
}

const BASE = "itest_sd_base";
const BRANCH = "itest_sd_branch";

const suite = hasDocker() ? describe : describe.skip;

suite("schema-diff against a real Postgres (testcontainers)", () => {
  let container: StartedPostgreSqlContainer;
  let connector: PgConnector;
  let result: SchemaDiffResult;

  const run = (db: string, sql: string): Promise<unknown> => connector.withClient(db, (client) => client.query(sql));
  const table = (name: string): TableSchemaDiff | undefined => result.diff.tables.find((entry) => entry.ref.table === name);

  beforeAll(async () => {
    // The newest major: from 18 on, Postgres also lists every NOT NULL as a constraint.
    container = await startPostgres(18);
    connector = {
      async withClient(database, fn) {
        const url = new URL(container.getConnectionUri());
        url.pathname = `/${database}`;
        const client = new Client({ connectionString: url.toString() });
        await client.connect();
        try {
          return await fn({ query: (text, values) => client.query(text, values) as unknown as Promise<{ rows: never[] }> });
        } finally {
          await client.end();
        }
      },
    };
    const postgres = new URL(container.getConnectionUri()).pathname.slice(1);
    for (const db of [BASE, BRANCH]) {
      await run(postgres, `CREATE DATABASE "${db}"`);
      await run(
        db,
        `CREATE TYPE status AS ENUM ('open', 'paid');
         CREATE TABLE users (id serial PRIMARY KEY, email text UNIQUE, old text);
         CREATE TABLE orders (id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, note varchar(80), at timestamptz(3) DEFAULT now(), state status);
         CREATE TABLE parts (id int, day date) PARTITION BY RANGE (day);
         CREATE TABLE parts_1 PARTITION OF parts FOR VALUES FROM ('2026-01-01') TO ('2027-01-01');
         CREATE SCHEMA app;
         CREATE TYPE app.kind AS ENUM ('a');
         CREATE TABLE app.notes (id int PRIMARY KEY, kind app.kind DEFAULT 'a', at timestamptz DEFAULT '2026-01-01 00:00:00+00');
         CREATE TABLE app.replies (note_id int REFERENCES app.notes);
         CREATE TABLE _prisma_migrations (id int)`
      );
    }
    // Settings of the base alone: they change how Postgres writes types, keys and defaults, not what they are.
    await run(BASE, `ALTER DATABASE "${BASE}" SET search_path = app, public; ALTER DATABASE "${BASE}" SET TimeZone = 'Asia/Tokyo'`);
    // The same key under another name, and the same column in another place: neither is a difference.
    await run(
      BASE,
      "ALTER TABLE users RENAME CONSTRAINT users_email_key TO users_email_unique; ALTER TABLE users ADD phone text, ADD age int"
    );
    await run(BRANCH, "ALTER TABLE users ADD age int, ADD phone text");
    await run(
      BRANCH,
      `ALTER TYPE status ADD VALUE 'refunded';
       ALTER TABLE orders ALTER note TYPE text, ALTER note SET NOT NULL, ADD user_id int REFERENCES users (id) ON DELETE CASCADE,
         ADD gross numeric(10,2) CHECK (gross > 0), ADD net numeric GENERATED ALWAYS AS (gross / 2) STORED;
       CREATE INDEX ON orders (user_id) WHERE note <> '';
       CREATE UNIQUE INDEX ON orders (lower(note));
       ALTER TABLE users DROP old;
       CREATE TABLE lines (order_id bigint REFERENCES orders, n int, PRIMARY KEY (order_id, n));
       ALTER TABLE _prisma_migrations ADD extra text`
    );
    result = await computeSchemaDiff(connector, BASE, BRANCH);
  }, 120_000);

  afterAll(async () => {
    await container?.stop();
  }, 120_000);

  it("reads columns with their type, default and nullability, in table order", () => {
    const orders = table("orders");
    expect(orders?.change).toBe("changed");
    expect(orders?.columns).toEqual([
      {
        base: { default: null, notNull: false, type: "character varying(80)" },
        branch: { default: null, notNull: true, type: "text" },
        change: "changed",
        name: "note",
      },
      { base: null, branch: { default: null, notNull: false, type: "integer" }, change: "added", name: "user_id" },
      { base: null, branch: { default: null, notNull: false, type: "numeric(10,2)" }, change: "added", name: "gross" },
      {
        base: null,
        branch: { default: "generated always as ((gross / (2)::numeric))", notNull: false, type: "numeric" },
        change: "added",
        name: "net",
      },
    ]);
  });

  it("reads constraints and the indexes that back none", () => {
    expect(table("orders")?.constraints).toEqual([
      { change: "added", columns: ["user_id"], definition: "FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE" },
      { change: "added", columns: ["gross"], definition: "CHECK ((gross > (0)::numeric))" },
    ]);
    expect(table("orders")?.indexes).toEqual([
      { change: "added", definition: "btree (lower(note))", unique: true },
      { change: "added", definition: "btree (user_id) WHERE (note <> ''::text)", unique: false },
    ]);
  });

  it("has a new table whole, with a key over several columns in its order", () => {
    expect(table("lines")).toMatchObject({
      change: "added",
      columns: [{ name: "order_id" }, { name: "n" }],
      constraints: [{ columns: ["order_id", "n"], definition: "PRIMARY KEY (order_id, n)" }, { columns: ["order_id"] }],
      indexes: [],
    });
  });

  it("does not mind another name or another order", () => {
    expect(table("users")).toMatchObject({ columns: [{ change: "removed", name: "old" }], constraints: [], indexes: [] });
  });

  it("does not mind settings that only the base database has", () => {
    expect(result.diff.tables.filter((entry) => entry.ref.schema === "app")).toEqual([]);
  });

  it("finds a new enum value, and leaves partitions and migration records out", () => {
    expect(result.diff.enums).toEqual([
      { change: "changed", name: "status", schema: "public", valuesOnlyInBase: [], valuesOnlyInBranch: ["refunded"] },
    ]);
    expect(result.tables.map((ref) => ref.table).sort()).toEqual(["lines", "notes", "orders", "parts", "replies", "users"]);
  });
});
