/** The small shop that the tests of a merge begin with, on a Postgres of their own. */
import { afterAll, afterEach, beforeAll } from "vitest";

import { connect, MergeDatabases, type Row, startServer } from "./merge-databases";

export const SHOP = `
  CREATE TABLE customers (id serial PRIMARY KEY, email text UNIQUE NOT NULL, name text, plan text DEFAULT 'free', updated_at timestamptz DEFAULT now());
  CREATE TABLE orders (id serial PRIMARY KEY, customer_id int NOT NULL REFERENCES customers ON DELETE CASCADE, status text DEFAULT 'new', total numeric);
  CREATE TABLE products (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), name text, price numeric);
  INSERT INTO customers (email, name) SELECT 'c' || g || '@x.dev', 'Customer ' || g FROM generate_series(1, 10) g;
  INSERT INTO orders (customer_id, total) SELECT 1 + g % 10, g * 10 FROM generate_series(1, 40) g;
  INSERT INTO products (name, price) SELECT 'P' || g, g FROM generate_series(1, 5) g;`;

/** What `merge` sends before it moves the counters, for what an earlier one left, and right after that. */
export const SETTLES = /DELETE FROM branchkit_merge\.reserving/;

export interface Shops {
  /** Run `sql` in the server's own database. */
  admin(sql: string): Promise<Row[]>;
  server: { url: string };
  /** A shop of which a branch was just made; `schema` is added to it before that. */
  shop(schema?: string): Promise<MergeDatabases>;
}

/** The server, for all tests of a suite, and shops that go away after each of them. */
export function useShops(): Shops {
  let running: Awaited<ReturnType<typeof startServer>> | undefined;
  const made: MergeDatabases[] = [];
  const server = { url: "" };

  beforeAll(async () => {
    running = await startServer();
    server.url = running.url;
  }, 120_000);

  afterEach(async () => {
    await Promise.all(made.splice(0).map((databases) => databases.drop()));
  }, 60_000);

  afterAll(async () => {
    await running?.stop();
  }, 120_000);

  return {
    async admin(sql) {
      const client = await connect(server.url, "postgres");

      try {
        return (await client.query<Row>(sql)).rows;
      } finally {
        await client.end();
      }
    },
    server,
    async shop(schema = "") {
      const databases = await MergeDatabases.create(server.url, `merge_${process.pid}_${made.length}`, SHOP + schema);

      made.push(databases);

      return databases;
    },
  };
}
