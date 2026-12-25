/** Runs {@link ./merge} on a real Postgres, on a small shop. Skipped without Docker. */
import { parseDbMeta } from "@branchkit/core/db-meta";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import {
  connect,
  hasServer,
  killedAt,
  MergeDatabases,
  type Row,
  startServer,
  take,
  takeNothing,
  type Which,
} from "../testing/merge-databases";
import { findTable, readCatalog } from "./catalog";
import { changeOf, createRows } from "./changes";
import { assertReferences } from "./checks";
import { NUMBER } from "./classify";
import { bringsUpMore, known, type MergePlan, withMerge } from "./merge";
import type { MergeSide } from "./state";
import { hasMerge, undoMerge } from "./undo";
import { assertCanMerge, cantMerge, keepQuiet, writeRows } from "./write";

const SHOP = `
  CREATE TABLE customers (id serial PRIMARY KEY, email text UNIQUE NOT NULL, name text, plan text DEFAULT 'free', updated_at timestamptz DEFAULT now());
  CREATE TABLE orders (id serial PRIMARY KEY, customer_id int NOT NULL REFERENCES customers ON DELETE CASCADE, status text DEFAULT 'new', total numeric);
  CREATE TABLE products (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), name text, price numeric);
  INSERT INTO customers (email, name) SELECT 'c' || g || '@x.dev', 'Customer ' || g FROM generate_series(1, 10) g;
  INSERT INTO orders (customer_id, total) SELECT 1 + g % 10, g * 10 FROM generate_series(1, 40) g;
  INSERT INTO products (name, price) SELECT 'P' || g, g FROM generate_series(1, 5) g;`;

const suite = hasServer() ? describe : describe.skip;
// Each case makes databases of its own.
vi.setConfig({ testTimeout: 60_000 });

suite("a merge on a real Postgres", () => {
  let server: Awaited<ReturnType<typeof startServer>>;
  const made: MergeDatabases[] = [];

  /** A shop of which a branch was just made; `schema` is added to it before that. */
  async function shop(schema = ""): Promise<MergeDatabases> {
    const databases = await MergeDatabases.create(server.url, `merge_${process.pid}_${made.length}`, SHOP + schema);
    made.push(databases);
    return databases;
  }

  /** Resolves once somebody waits for a lock in `which`. */
  const waiting = (db: MergeDatabases, which: Which): Promise<unknown> =>
    vi.waitFor(
      async () => {
        const waits = `SELECT FROM pg_stat_activity WHERE datname = '${db.names[which]}' AND wait_event_type = 'Lock'`;
        expect(await admin(waits)).toHaveLength(1);
      },
      { interval: 50, timeout: 10_000 }
    );

  async function admin(sql: string): Promise<Row[]> {
    const client = await connect(server.url, "postgres");
    try {
      return (await client.query<Row>(sql)).rows;
    } finally {
      await client.end();
    }
  }

  beforeAll(async () => {
    server = await startServer();
  }, 120_000);

  afterEach(async () => {
    await Promise.all(made.splice(0).map((databases) => databases.drop()));
  }, 60_000);

  afterAll(async () => {
    await server?.stop();
  }, 120_000);

  it("brings over what the branch changed, and keeps what base changed", async () => {
    const db = await shop();
    await db.run(
      "branch",
      `INSERT INTO products (name, price) VALUES ('Mug', 12); UPDATE customers SET plan = 'pro' WHERE id = 3;
       DELETE FROM orders WHERE id = 7; UPDATE orders SET status = 'paid' WHERE id = 5`
    );
    await db.run(
      "base",
      `INSERT INTO customers (email, name) VALUES ('new@x.dev', 'New in base'); UPDATE customers SET name = 'Renamed in base' WHERE id = 3;
       UPDATE orders SET total = 999 WHERE id = 5`
    );
    const tables = [
      { deleted: 0, inserted: 0, table: "customers", updated: 1 },
      { deleted: 1, inserted: 0, table: "orders", updated: 1 },
      { deleted: 0, inserted: 1, table: "products", updated: 0 },
    ];
    const nothing = { conflicts: [], digest: expect.any(String), held: [], loose: [], stayed: [], warnings: [] };
    expect(await db.plan("branch")).toEqual({ ...nothing, tables });
    expect(await db.merge("branch")).toEqual({ ...nothing, merged: true, tables });
    expect(await db.run("base", "SELECT id, name, plan FROM customers WHERE id IN (3, 11) ORDER BY id")).toEqual([
      { id: 3, name: "Renamed in base", plan: "pro" },
      { id: 11, name: "New in base", plan: "free" },
    ]);
    expect(await db.run("base", "SELECT id, status, total::int FROM orders WHERE id IN (5, 7)")).toEqual([
      { id: 5, status: "paid", total: 999 },
    ]);
    // The next one has nothing left to do.
    expect(await db.merge("branch")).toEqual({ ...nothing, merged: true, tables: [] });
  });

  it("has nothing to do in databases without tables", async () => {
    const db = await shop("DROP TABLE orders, customers, products;");
    expect(await db.merge("branch")).toEqual({
      conflicts: [],
      digest: expect.any(String),
      held: [],
      loose: [],
      merged: true,
      stayed: [],
      tables: [],
      warnings: [],
    });
  });

  const ORDER_LINES = `
    CREATE TABLE order_lines (order_id int REFERENCES orders ON DELETE CASCADE, line int, what text, PRIMARY KEY (order_id, line));
    CREATE TABLE refunds (id serial PRIMARY KEY, order_id int REFERENCES orders, why text);
    ALTER TABLE customers ADD last_order int REFERENCES orders;`;

  /** The orders after the 40 that both began with, with what points at them. */
  const newOrders = (db: MergeDatabases, which: Which): Promise<unknown> =>
    db
      .run(
        which,
        `SELECT o.id || ' ' || o.total || coalesce(' ' || (SELECT string_agg(what, ',') FROM order_lines l WHERE l.order_id = o.id), '')
          || coalesce(' ' || (SELECT string_agg(why, ',') FROM refunds r WHERE r.order_id = o.id), '') AS "order" FROM orders o WHERE o.id > 40 OR o.id IN (5, 7) ORDER BY o.id`
      )
      .then((rows) => rows.map(({ order }) => order));

  it("leaves a row behind when the other side gave out its number, with what belongs to it, every time", async () => {
    const db = await shop(ORDER_LINES);
    await db.run(
      "branch",
      `INSERT INTO orders (customer_id, total) SELECT 1, 500 + g FROM generate_series(1, 5) g;
       INSERT INTO order_lines SELECT id, 1, 'branch line' FROM orders WHERE id > 40;
       INSERT INTO refunds (order_id, why) VALUES (42, 'branch 42'), (7, 'branch 7'), (44, 'branch 44');
       UPDATE customers SET last_order = 41, plan = 'pro' WHERE id = 1; UPDATE orders SET status = 'paid' WHERE id = 5`
    );
    await db.run(
      "base",
      `INSERT INTO orders (customer_id, total) SELECT 2, 700 + g FROM generate_series(1, 3) g;
       INSERT INTO order_lines SELECT id, 1, 'base line' FROM orders WHERE id > 40`
    );

    const first = await db.merge("branch");
    const taken = "its number is taken";
    const stayed = [
      ...["41", "42", "43"].map((id) => ({ key: [id], reason: taken, table: "orders" })),
      ...["41", "42", "43"].map((id) => ({ key: [id, "1"], reason: "it points at orders", table: "order_lines" })),
      { key: ["1"], reason: "it points at orders", table: "refunds" },
    ];
    expect(first).toMatchObject({
      conflicts: [],
      held: [{ columns: ["last_order"], key: ["1"], table: "customers" }],
      merged: true,
      stayed,
    });
    const base = [
      "5 50",
      "7 70 branch 7",
      "41 701 base line",
      "42 702 base line",
      "43 703 base line",
      "44 504 branch line branch 44",
      "45 505 branch line",
    ];
    expect(await newOrders(db, "base")).toEqual(base);
    expect(await db.run("base", "SELECT plan, last_order FROM customers WHERE id = 1")).toEqual([{ last_order: null, plan: "pro" }]);
    // Nothing changed in the branch, and base's next number is one that no branch has.
    expect(await db.run("branch", "SELECT last_order FROM customers WHERE id = 1")).toEqual([{ last_order: 41 }]);
    expect(await db.run("base", "SELECT last_value::int AS last FROM orders_id_seq")).toEqual([{ last: 45 }]);

    await db.run(
      "branch",
      `UPDATE orders SET total = 999 WHERE id = 41; DELETE FROM orders WHERE id = 43; UPDATE orders SET total = 888 WHERE id = 44;
       INSERT INTO orders (customer_id, total) VALUES (3, 506); UPDATE refunds SET order_id = 5 WHERE id = 1`
    );
    const second = await db.merge("branch");
    expect(second).toMatchObject({ conflicts: [], held: first.held, merged: true });
    expect(second.stayed.map(({ key, table }) => `${table} ${key.join("/")}`)).toEqual([
      "orders 41",
      "orders 42",
      "order_lines 41/1",
      "order_lines 42/1",
    ]);
    expect(await newOrders(db, "base")).toEqual([
      "5 50 branch 42",
      ...base.slice(1, 5),
      "44 888 branch line branch 44",
      "45 505 branch line",
      "46 506",
    ]);

    // The other way round it is the same: base's 41 to 43 stay in base.
    await db.run("base", "UPDATE orders SET total = 1 WHERE id = 44; INSERT INTO orders (customer_id, total) VALUES (4, 800)");
    const other = await db.merge("base");
    expect(other.stayed.map(({ key, table }) => `${table} ${key.join("/")}`)).toEqual([
      ...["41", "42", "43"].map((key) => `orders ${key}`),
      ...["41/1", "42/1", "43/1"].map((key) => `order_lines ${key}`),
    ]);
    expect(await newOrders(db, "branch")).toEqual([
      "5 50 branch 42",
      "7 70 branch 7",
      "41 999 branch line",
      "42 502 branch line",
      "44 1 branch line branch 44",
      "45 505 branch line",
      "46 506",
      "47 800",
    ]);
    expect(await db.merge("branch")).toMatchObject({ held: first.held, stayed: second.stayed, tables: [] });
  });

  it("warns about the numbers of rows that stayed behind in columns without a foreign key", async () => {
    const db = await shop(
      "CREATE TABLE activity (id serial PRIMARY KEY, order_id int, subject_type text, subject_id int, data jsonb, link text);"
    );
    await db.run(
      "branch",
      `INSERT INTO orders (customer_id, total) SELECT 1, 500 + g FROM generate_series(1, 2) g;
       INSERT INTO activity (order_id, subject_type, subject_id, data, link)
         VALUES (41, 'Order', 42, '{"orderId": 41, "n": 42}', '/orders/42?x=1'), (5, 'Customer', 41, '{"count": 41}', '/customers/41')`
    );
    await db.run("base", "INSERT INTO orders (customer_id, total) SELECT 2, 700 + g FROM generate_series(1, 2) g");
    const { loose, stayed } = await db.merge("branch");
    expect(loose).toEqual(
      [
        ["order_id", "41", true],
        // The other rows of this one can point at other tables.
        ["subject_id", "42", false],
        ["data", '{"n": 42, "orderId": 41}', false],
        ["link", "/orders/42?x=1", false],
      ].map(([column, example, direct]) => ({ column, direct, example, of: ["orders"], rows: 1, table: "activity" }))
    );
    // It only warns: they come over as they are.
    expect(stayed.map(({ table }) => table)).toEqual(["orders", "orders"]);
    expect(await db.run("base", "SELECT id, order_id FROM activity ORDER BY id")).toEqual([
      { id: 1, order_id: 41 },
      { id: 2, order_id: 5 },
    ]);
  });

  it.each([
    ["the table is left out", "order_id int", ["activity"], []],
    ["the column has a foreign key", "order_id int REFERENCES orders", [], [{ order_id: 5 }]],
  ])("has nothing to warn about once %s", async (_, column, skip, inBase) => {
    const db = await shop(`CREATE TABLE activity (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), ${column});`);
    await db.run("branch", "INSERT INTO orders (customer_id, total) VALUES (1, 500); INSERT INTO activity (order_id) VALUES (41), (5)");
    await db.run("base", "INSERT INTO orders (customer_id, total) VALUES (2, 700)");
    expect((await db.merge("branch", { skip })).loose).toEqual([]);
    expect(await db.run("base", "SELECT order_id FROM activity")).toEqual(inBase);
    await expect(db.plan("branch", { skip: ["order"] })).rejects.toMatchObject({
      code: "NOT_FOUND",
      message: expect.stringContaining("there is no table order to merge"),
    });
  });

  it("looks for such numbers of a table with any name", async () => {
    const db = await shop('CREATE TABLE "stats (old" (id serial PRIMARY KEY, n int); CREATE TABLE notes (id uuid PRIMARY KEY, body text);');
    await db.run(
      "branch",
      `INSERT INTO "stats (old" (n) VALUES (1); INSERT INTO notes VALUES ('00000000-0000-0000-0000-000000000001', 'see /stats (old/1')`
    );
    await db.run("base", 'INSERT INTO "stats (old" (n) VALUES (2)');
    expect((await db.plan("branch")).loose).toEqual([
      { column: "body", direct: false, example: "see /stats (old/1", of: ["stats (old"], rows: 1, table: "notes" },
    ]);
  });

  it.each([
    ["Order", "/orders/1"],
    ["Order", "/order/1"],
    ["Category", "/categories/1"],
    ["Survey", "/surveys/1"],
    ["Box", "/boxes/1"],
    ["OrderLine", "/order-lines/1"],
    ["OrderLine", "/orderLines/1"],
    ["OrderLine", '{"orderLineId": 1}'],
    ["order_notes", '{"order_note_id": 1}'],
    ["order_notes", "/order-notes/1"],
    ["order_notes", "/order_notes/1"],
    ["movies", '{"movie_id": 1}'],
    ["companies", '{"companyId": "1"}'],
    ["addresses", "address_id = 1"],
    ["statuses", "/status/1"],
  ])("knows the rows of a table called %s in %s", async (table, body) => {
    const db = await shop(`CREATE TABLE "${table}" (id serial PRIMARY KEY, n int); CREATE TABLE texts (id uuid PRIMARY KEY, body text);`);
    await db.run(
      "branch",
      `INSERT INTO "${table}" (n) VALUES (1); INSERT INTO texts VALUES (gen_random_uuid(), '${body}'), (gen_random_uuid(), '${body.replace("1", "12")}')`
    );
    await db.run("base", `INSERT INTO "${table}" (n) VALUES (2)`);
    expect((await db.plan("branch")).loose).toEqual([
      { column: "body", direct: false, example: body, of: [table], rows: 1, table: "texts" },
    ]);
  });

  it.each([
    ["the table in a column of the same name", "entity text, entity_id int", "'order', 41"],
    ["the class of an app", "subject_type text, subject_id int", String.raw`'App\Models\Order', 41`],
    ["the table with its schema", "table_name text, record_id int", "'public.orders', 41"],
    ["the table as an enum", "target_kind kind, target_id bigint", "'orders', 41"],
    ["several ids", "order_ids int[]", "'{5,41}'"],
  ])("knows a row that stays behind by %s", async (_, columns, values) => {
    const db = await shop(`CREATE TYPE kind AS ENUM ('orders', 'products'); CREATE TABLE events (id uuid PRIMARY KEY, ${columns});`);
    await db.run(
      "branch",
      `INSERT INTO orders (customer_id, total) VALUES (1, 2); INSERT INTO events VALUES (gen_random_uuid(), ${values}),
         (gen_random_uuid(), ${values.replace("41", "5").replace("5,5", "5")})`
    );
    await db.run("base", "INSERT INTO orders (customer_id, total) VALUES (1, 1)");
    const { loose } = await db.plan("branch");
    expect(loose).toMatchObject([{ column: columns.match(/(\w+) \S+$/)?.[1], direct: false, of: ["orders"], rows: 1, table: "events" }]);
  });

  it("asks of which table a number is when a column only says that it is an id", async () => {
    const db = await shop(
      `CREATE TABLE users (id serial PRIMARY KEY, name text);
       CREATE TABLE posts (id uuid PRIMARY KEY, "ownerId" int, created_by int, paid int, product_id int);
       INSERT INTO users (name) SELECT 'user ' || g FROM generate_series(1, 40) g;`
    );
    await db.run("base", "INSERT INTO users (name) VALUES ('base')");
    await db.run(
      "branch",
      `INSERT INTO users (name) VALUES ('branch'); INSERT INTO posts VALUES (gen_random_uuid(), 41, 41, 41, 41), (gen_random_uuid(), 41, 5, 5, 5)`
    );
    const about = { direct: true, example: "41", table: "posts" };
    expect((await db.plan("branch")).loose).toEqual([
      { ...about, column: "ownerId", of: ["users"], rows: 2 },
      { ...about, column: "created_by", of: ["users"], rows: 1 },
    ]);
    await db.run("base", "INSERT INTO orders (customer_id, total) VALUES (1, 1)");
    await db.run("branch", "INSERT INTO orders (customer_id, total) VALUES (1, 2)");
    expect((await db.plan("branch")).loose).toEqual([
      { ...about, column: "ownerId", of: ["orders", "users"], rows: 2 },
      { ...about, column: "created_by", of: ["orders", "users"], rows: 1 },
    ]);
  });

  it("warns about what points at a new row that was left out", async () => {
    const db = await shop("CREATE TABLE posts (id uuid PRIMARY KEY, author_id int);");
    await db.run("base", "INSERT INTO customers (email) VALUES ('new@x.dev'); DELETE FROM customers WHERE email = 'new@x.dev'");
    await db.run("branch", "INSERT INTO customers (id, email) VALUES (70, 'new@x.dev'); INSERT INTO posts VALUES (gen_random_uuid(), 70)");
    await db.run("base", "INSERT INTO customers (id, email) VALUES (60, 'new@x.dev')");
    const about = { column: "author_id", example: "70", of: ["customers"], rows: 1, table: "posts" };
    expect((await db.plan("branch")).loose).toEqual([]);
    expect((await db.plan("branch", { take: () => "target" })).loose).toEqual([{ ...about, direct: true }]);
  });

  it("takes no other number for one of a row that stays behind", async () => {
    const db = await shop(
      `CREATE TABLE audits (id serial PRIMARY KEY, customer_id int, order_id text, orders int, subject_type text, subject_id int, data json);`
    );
    await db.run("base", "INSERT INTO customers (email) VALUES ('base@x.dev')");
    await db.run("base", "INSERT INTO orders (customer_id, total) VALUES (1, 1)");
    await db.run("branch", "INSERT INTO customers (email) VALUES ('branch@x.dev'); INSERT INTO orders (customer_id, total) VALUES (1, 2)");
    const note = `/orders/41 ${"and more ".repeat(20)}`;
    await db.run(
      "branch",
      `INSERT INTO audits (customer_id, order_id, orders, subject_type, subject_id, data) VALUES
         (41, '41 pieces', 41, 'Product', 41, '{"border": 41, "order": 41}'), (NULL, '11', 11, NULL, 41, NULL), (11, NULL, NULL, '', 11, '"${note}"')`
    );
    // The one that orders has with this name has a foreign key, this one has not.
    const { loose, stayed } = await db.plan("branch");
    expect(stayed).toHaveLength(2);
    expect(loose).toEqual([
      { column: "customer_id", direct: true, example: "11", of: ["customers"], rows: 1, table: "audits" },
      { column: "data", direct: false, example: `"${note}"`.slice(0, 80), of: ["orders"], rows: 1, table: "audits" },
    ]);
  });

  it("passes over what was said of tables before, once those are gone", async () => {
    const db = await shop();
    await db.run("branch", "UPDATE products SET price = 0");
    expect(await db.merge("branch", { remembered: ["products", "gone"] })).toMatchObject({ merged: true, tables: [] });
  });

  it("does not bring a row that points at a new row of a skipped table", async () => {
    const db = await shop();
    await db.run(
      "branch",
      `INSERT INTO customers (email, name) VALUES ('new@x.dev', 'New');
       INSERT INTO orders (customer_id, total) VALUES (11, 500), (1, 501); UPDATE orders SET customer_id = 11, total = 0 WHERE id = 3`
    );
    const rest = {
      held: [{ columns: ["customer_id"], key: ["3"], table: "orders" }],
      stayed: [{ key: ["41"], reason: "it points at customers", table: "orders" }],
    };
    expect(await db.plan("branch", { skip: ["customers"] })).toMatchObject(rest);
    // There, 11 is now somebody else.
    await db.run("base", "INSERT INTO customers (email, name) VALUES ('base@x.dev', 'New in base')");
    const tables = [{ deleted: 0, inserted: 1, table: "orders", updated: 1 }];
    expect(await db.merge("branch", { skip: ["customers"] })).toMatchObject({ ...rest, tables });
    // The other way round, nothing keeps the orders: only what they would point at counts.
    await db.run("branch", "UPDATE customers SET name = 'Renamed' WHERE id = 2; INSERT INTO orders (customer_id, total) VALUES (2, 502)");
    expect((await db.plan("branch", { skip: ["orders"] })).tables).toEqual([{ deleted: 0, inserted: 0, table: "customers", updated: 1 }]);
  });

  it("brings a row that points at one of a skipped table which both have", async () => {
    const db = await shop(`CREATE TABLE labels (name text PRIMARY KEY);
      CREATE TABLE labelled (order_id int REFERENCES orders, label text REFERENCES labels, PRIMARY KEY (order_id, label));`);
    await db.run("base", "INSERT INTO labels VALUES ('red'); INSERT INTO orders (customer_id, total) VALUES (1, 700)");
    await db.run(
      "branch",
      "INSERT INTO labels VALUES ('red'); INSERT INTO orders (customer_id, total) VALUES (1, 500); INSERT INTO labelled VALUES (5, 'red'), (41, 'red')"
    );
    const { stayed, tables } = await db.merge("branch", { skip: ["labels"] });
    expect(stayed).toEqual([
      { isNew: true, key: ["41"], reason: "its number is taken", table: "orders" },
      { isNew: true, key: ["41", "red"], reason: "it points at orders", table: "labelled" },
    ]);
    expect(tables).toEqual([{ deleted: 0, inserted: 1, table: "labelled", updated: 0 }]);
  });

  it("never gives a number out twice while an app keeps adding rows", async () => {
    const db = await shop();
    const app = await Promise.all([1, 2, 3].map(() => db.connect("base")));
    let added = 0;
    const stop = new AbortController();
    const inserts = app.map(async (client) => {
      while (!stop.signal.aborted) {
        await client.query("INSERT INTO orders (customer_id, total) VALUES (2, -1)");
        added += 1;
      }
      await client.end();
    });
    for (let round = 1; round <= 10; round++) {
      await db.run("branch", "INSERT INTO orders (customer_id, total) SELECT 1, 5000 FROM generate_series(1, 20)");
      expect((await db.merge("branch")).merged).toBe(true);
    }
    stop.abort();
    await Promise.all(inserts);
    const [counts] = await db.run(
      "base",
      `SELECT count(*) FILTER (WHERE total = -1)::int AS app, count(*) FILTER (WHERE total = 5000)::int AS branch, count(*)::int AS "all" FROM orders`
    );
    const { stayed } = await db.plan("branch");
    expect(counts).toEqual({ all: 40 + added + 200 - stayed.length, app: added, branch: 200 - stayed.length });
  });

  it("does not move the counter for a number that was written by hand", async () => {
    const db = await shop("CREATE TABLE plans (id serial PRIMARY KEY, name text);");
    await db.run("branch", "INSERT INTO plans VALUES (3, 'pro')");
    await db.merge("branch");
    expect(await db.run("base", "INSERT INTO plans (name) VALUES ('free') RETURNING id")).toEqual([{ id: 1 }]);
    await db.run(
      "branch",
      "INSERT INTO customers (id, email) VALUES (2147483647, 'test@x.dev'); INSERT INTO customers (email) VALUES ('n@x.dev')"
    );
    expect(await db.merge("branch")).toMatchObject({ merged: true, tables: [{ inserted: 2, table: "customers" }] });
    expect(await db.run("base", "INSERT INTO customers (email) VALUES ('next@x.dev') RETURNING id")).toEqual([{ id: 12 }]);
    // It is not kept free either: when nothing was merged, and base gives the number out after all, that is another row.
    await db.run(
      "branch",
      "INSERT INTO customers (id, email) VALUES (14, 'hand@x.dev'); UPDATE customers SET name = 'branch' WHERE id = 1"
    );
    await db.run("base", "UPDATE customers SET name = 'base' WHERE id = 1");
    expect((await db.merge("branch")).merged).toBe(false);
    await db.run("base", "INSERT INTO customers (email) VALUES ('13@x.dev'), ('14@x.dev')");
    expect(await db.merge("branch", { take: take("source") })).toMatchObject({
      conflicts: [{ key: ["1"] }],
      stayed: [{ key: ["14"], reason: "its number is taken" }],
    });
    await db.run("branch", "DELETE FROM customers WHERE id = 14");
    // One that the other side has too is another row.
    await db.run("branch", "INSERT INTO customers (id, email) VALUES (900, 'branch@x.dev')");
    await db.run("base", "INSERT INTO customers (id, email) VALUES (900, 'base@x.dev')");
    expect((await db.merge("branch")).stayed).toEqual([{ isNew: true, key: ["900"], reason: "its number is taken", table: "customers" }]);
  });

  it("moves the counters of other columns than the id too, so that an app can go on adding rows", async () => {
    const db = await shop(`CREATE SEQUENCE invoice_seq; CREATE SEQUENCE debt_seq INCREMENT -1; CREATE SEQUENCE shared;
      CREATE TABLE invoices (id serial PRIMARY KEY, order_no serial UNIQUE, name text DEFAULT 'INV-' || nextval('invoice_seq') UNIQUE,
        debt int DEFAULT nextval('debt_seq') UNIQUE, unused serial);
      INSERT INTO invoices (unused) VALUES (0), (0);
      CREATE TABLE tasks (id int PRIMARY KEY DEFAULT nextval('shared'), what text); CREATE TABLE notes (id serial PRIMARY KEY, place int DEFAULT nextval('shared'));`);
    const add = "INSERT INTO invoices (unused) VALUES (0) RETURNING id, order_no, name, debt";
    await db.run("branch", add);
    await db.run("branch", add);
    expect(await db.merge("branch")).toMatchObject({ conflicts: [], tables: [{ inserted: 2, table: "invoices" }] });
    expect(await db.run("base", add)).toEqual([{ debt: -5, id: 5, name: "INV-5", order_no: 5 }]);
    expect(await db.run("base", "SELECT nextval('invoices_unused_seq')::int AS next")).toEqual([{ next: 1 }]);
    // One that is further on stays where it is.
    await db.run("branch", "UPDATE invoices SET unused = 1 WHERE id = 1");
    await db.merge("branch");
    expect(await db.run("base", add)).toEqual([{ debt: -6, id: 6, name: "INV-6", order_no: 6 }]);
    // And one that also numbers rows says which of those can come over, so it only moves for them.
    await db.run("branch", "INSERT INTO tasks (what) VALUES ('mine'); INSERT INTO notes DEFAULT VALUES");
    await db.merge("branch", { skip: ["tasks"] });
    expect(await db.merge("branch")).toMatchObject({ stayed: [], tables: [{ inserted: 1, table: "tasks" }] });
  });

  it("knows which numbers are free when two tables share a counter", async () => {
    const db = await shop(`CREATE SEQUENCE shared; CREATE TABLE tasks (id int PRIMARY KEY DEFAULT nextval('shared'), what text);
      CREATE TABLE bugs (id int PRIMARY KEY DEFAULT nextval('shared'), what text);`);
    await db.run(
      "branch",
      "INSERT INTO tasks (what) VALUES ('a'); INSERT INTO bugs (what) VALUES ('b'), ('c'); INSERT INTO tasks (what) VALUES ('d')"
    );
    await db.run("base", "INSERT INTO bugs (what) VALUES ('base')");
    expect((await db.merge("branch")).stayed).toEqual([{ isNew: true, key: ["1"], reason: "its number is taken", table: "tasks" }]);
    expect(await db.run("base", "SELECT id, what FROM bugs UNION ALL SELECT * FROM tasks ORDER BY id")).toEqual(
      ["base", "b", "c", "d"].map((what, i) => ({ id: i + 1, what }))
    );
    expect(await db.run("base", "SELECT nextval('shared')::int AS next")).toEqual([{ next: 5 }]);
  });

  it("leaves behind what belongs to a row that stays, however far away, and names each reference that it held back", async () => {
    const db = await shop(`CREATE TABLE lines (id serial PRIMARY KEY, order_id int NOT NULL REFERENCES orders);
      CREATE TABLE extras (id serial PRIMARY KEY, line_id int NOT NULL REFERENCES lines);`);
    await db.run("base", "INSERT INTO customers (email) VALUES ('base@x.dev')");
    await db.run(
      "branch",
      `INSERT INTO customers (email) VALUES ('branch@x.dev'); INSERT INTO orders (customer_id) VALUES (11); INSERT INTO lines (order_id) VALUES (41);
       INSERT INTO extras (line_id) VALUES (1); UPDATE orders SET customer_id = 11, status = 'moved' WHERE id IN (3, 4)`
    );
    const { held, stayed, tables } = await db.merge("branch");
    expect(stayed.map(({ key, table }) => `${table} ${key}`)).toEqual(["customers 11", "orders 41", "lines 1", "extras 1"]);
    expect(held).toEqual(["3", "4"].map((id) => ({ columns: ["customer_id"], key: [id], table: "orders" })));
    expect(tables).toEqual([{ deleted: 0, inserted: 0, table: "orders", updated: 2 }]);
  });

  it("leaves an order behind with all of its lines when only one of those can't come over", async () => {
    // The links are followed by name: that the order stays is found after its other line was looked at.
    const db = await shop(`CREATE TABLE goods (id serial PRIMARY KEY, name text);
      CREATE TABLE lines (id serial PRIMARY KEY, a_order int NOT NULL REFERENCES orders, b_good int REFERENCES goods);`);
    await db.run("base", "INSERT INTO goods (name) VALUES ('of base')");
    await db.run(
      "branch",
      `INSERT INTO goods (name) VALUES ('of the branch'); INSERT INTO orders (customer_id) VALUES (1);
       INSERT INTO lines (a_order, b_good) VALUES (41, NULL), (41, 1)`
    );
    const { conflicts, stayed, tables } = await db.merge("branch");
    expect({ conflicts, tables }).toEqual({ conflicts: [], tables: [] });
    expect(stayed.map(({ key, table }) => `${table} ${key}`).toSorted()).toEqual(["goods 1", "lines 1", "lines 2", "orders 41"]);
  });

  it("knows a row by its number when another part of its key changes", async () => {
    const db = await shop(`CREATE TABLE seats (id serial, region text, name text, PRIMARY KEY (id, region));
      INSERT INTO seats (region, name) VALUES ('eu', 'one'), ('eu', 'two');`);
    await db.run("branch", "UPDATE seats SET region = 'us' WHERE id = 2");
    expect(await db.merge("branch")).toMatchObject({ conflicts: [], stayed: [], tables: [{ deleted: 1, inserted: 1, table: "seats" }] });
    expect(await db.run("base", "SELECT id, region FROM seats ORDER BY id")).toEqual([
      { id: 1, region: "eu" },
      { id: 2, region: "us" },
    ]);
  });

  it("follows a foreign key by what its values are, not by how they are written", async () => {
    const db = await shop(`CREATE TABLE prices (amount numeric PRIMARY KEY, number serial UNIQUE);
      CREATE TABLE tags (name text PRIMARY KEY, amount numeric REFERENCES prices);`);
    await db.run("base", "INSERT INTO prices VALUES (5)");
    await db.run("branch", "INSERT INTO prices VALUES (7.0); INSERT INTO tags VALUES ('sale', 7.00)");
    expect((await db.merge("branch")).stayed.map(({ key, table }) => `${table} ${key}`)).toEqual(["prices 7.0", "tags sale"]);
  });

  it("follows foreign keys over columns that Postgres computes", async () => {
    const db = await shop(`
      CREATE TABLE people (id serial PRIMARY KEY, kind text, code text GENERATED ALWAYS AS ('P-' || lpad(id::text, 3, '0')) STORED UNIQUE, UNIQUE (id, kind));
      CREATE TABLE managers (id int PRIMARY KEY, kind text GENERATED ALWAYS AS ('manager'::text) STORED, FOREIGN KEY (id, kind) REFERENCES people (id, kind));
      CREATE TABLE badges (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), person text REFERENCES people (code), number int,
        spare text GENERATED ALWAYS AS (CASE WHEN number > 0 THEN 'P-' || lpad(number::text, 3, '0') END) STORED REFERENCES people (code));
      INSERT INTO people (kind) VALUES ('manager'), ('manager'), ('guest'); INSERT INTO managers VALUES (1); INSERT INTO badges (person, number) VALUES ('P-001', 1);`);
    await db.run(
      "branch",
      "INSERT INTO managers VALUES (2); INSERT INTO badges (person) VALUES ('P-003'); UPDATE badges SET number = 2 WHERE number = 1"
    );
    expect((await db.merge("branch")).tables).toEqual([
      { deleted: 0, inserted: 1, table: "managers", updated: 0 },
      { deleted: 0, inserted: 1, table: "badges", updated: 1 },
    ]);
    expect(await db.run("base", "SELECT person, spare FROM badges ORDER BY person")).toEqual([
      { person: "P-001", spare: "P-002" },
      { person: "P-003", spare: null },
    ]);
    expect(await db.undo("base")).toHaveLength(2);
    await db.merge("branch");

    // A manager in the branch who is not one any more in base.
    await db.run("branch", "UPDATE people SET kind = 'manager' WHERE id = 3");
    await db.merge("branch");
    await db.run("branch", "INSERT INTO managers VALUES (3)");
    await db.run("base", "UPDATE people SET kind = 'guest' WHERE id = 3");
    expect((await db.plan("branch")).conflicts).toMatchObject([
      { because: { columns: ["id", "kind"], table: "managers" }, key: ["3"], kind: "missing-parent" },
    ]);
    await db.run("branch", "DELETE FROM managers WHERE id = 3");

    // The branch's fourth person can't come over, and neither can what points at it by a computed column.
    await db.run("base", "INSERT INTO people (kind) VALUES ('guest')");
    await db.run(
      "branch",
      "INSERT INTO people (kind) VALUES ('manager'); INSERT INTO managers VALUES (4); INSERT INTO badges (person) VALUES ('P-004')"
    );
    expect((await db.merge("branch")).stayed.map(({ reason, table }) => `${table}: ${reason}`)).toEqual([
      "people: its number is taken",
      "managers: it points at people",
      "badges: it points at people",
    ]);
    await db.run("branch", "UPDATE badges SET number = 4 WHERE number = 2");
    await expect(db.merge("branch")).rejects.toThrow(
      /badges .* points at a row of people that can't come over, by a column that Postgres computes/
    );
  });

  it("finds a computed value that is there already, before it writes", async () => {
    const db = await shop("ALTER TABLE products ADD slug text GENERATED ALWAYS AS (lower(name)) STORED UNIQUE;");
    await db.run("branch", "INSERT INTO products (name) VALUES ('MUG')");
    await db.run("base", "INSERT INTO products (name) VALUES ('mug')");
    const { conflicts } = await db.plan("branch");
    expect(conflicts).toMatchObject([{ because: { columns: ["slug"], table: "products" }, kind: "duplicate", oneSided: true, values: [] }]);
  });

  it("merges tables with a column that is computed when it is read", async (context) => {
    const [{ version }] = await admin("SELECT current_setting('server_version_num')::int AS version");
    if (Number(version) < 180_000) {
      context.skip();
    }
    const db = await shop("ALTER TABLE products ADD double numeric GENERATED ALWAYS AS (price * 2) VIRTUAL, ADD CHECK (double < 100);");
    await db.run("branch", "UPDATE products SET price = 10 WHERE name = 'P1'; INSERT INTO products (name, price) VALUES ('Mug', 12)");
    await db.run("base", "UPDATE products SET name = 'First' WHERE name = 'P1'; DELETE FROM products WHERE name = 'P2'");
    expect((await db.merge("branch")).tables).toEqual([{ deleted: 0, inserted: 1, table: "products", updated: 1 }]);
    const changed = "SELECT name, double::int FROM products WHERE name IN ('First', 'Mug', 'P1') ORDER BY name";
    expect(await db.run("base", changed)).toEqual([
      { double: 20, name: "First" },
      { double: 24, name: "Mug" },
    ]);
    await db.undo("base");
    expect(await db.run("base", changed)).toEqual([{ double: 2, name: "First" }]);
    expect((await db.merge("base")).tables).toEqual([{ deleted: 1, inserted: 0, table: "products", updated: 1 }]);
  });

  it("finds a row that breaks a CHECK only once both changes are in it", async () => {
    const db = await shop(
      "ALTER TABLE products ADD low int DEFAULT 1, ADD high int DEFAULT 9, ADD CONSTRAINT low_first CHECK (low <= high);"
    );
    await db.run("branch", "UPDATE products SET low = 7, price = 70 WHERE name = 'P1'");
    await db.run("base", "UPDATE products SET high = 5 WHERE name = 'P1'");
    const { conflicts, merged } = await db.merge("branch");
    expect(merged).toBe(false);
    expect(conflicts).toMatchObject([
      {
        because: { columns: ["low", "high"], rule: "low_first", table: "products" },
        kind: "broken-check",
        oneSided: true,
        values: [
          { column: "low", source: "7", start: "1", target: "1" },
          { column: "high", source: "9", start: "9", target: "5" },
        ],
      },
    ]);
    expect((await db.merge("branch", { take: take("source") })).conflicts).toMatchObject([{ taken: "target" }]);
    expect(await db.run("base", "SELECT low, high, price::int FROM products WHERE name = 'P1'")).toEqual([{ high: 5, low: 1, price: 1 }]);
  });

  it("asks which side to take when both changed the same, and writes nothing until it knows", async () => {
    const db = await shop();
    await db.run(
      "branch",
      `UPDATE orders SET status = 'shipped', total = 11 WHERE id = 1; DELETE FROM customers WHERE id = 4; UPDATE customers SET plan = 'pro' WHERE id = 6;
       DELETE FROM customers WHERE id = 7; INSERT INTO customers (email, name) VALUES ('same@x.dev', 'B')`
    );
    await db.run(
      "base",
      `UPDATE orders SET status = 'cancelled' WHERE id = 1; INSERT INTO orders (customer_id, total) VALUES (4, 2222); DELETE FROM customers WHERE id = 6;
       UPDATE customers SET name = 'Seven' WHERE id = 7; SELECT setval('customers_id_seq', 5, false); UPDATE customers SET email = 'same@x.dev' WHERE id = 2`
    );
    const state = (): Promise<unknown[]> =>
      Promise.all(["SELECT * FROM orders ORDER BY id", "SELECT * FROM customers ORDER BY id"].map((sql) => db.run("base", sql)));
    const before = await state();
    const result = await db.merge("branch");
    const value = (column: string, start: string | null, source: string | null, target: string | null): object => ({
      column,
      source,
      start,
      target,
    });
    expect(result.conflicts).toEqual([
      {
        key: ["6"],
        kind: "changed-deleted",
        oneSided: false,
        table: "customers",
        taken: null,
        values: [value("plan", "free", "pro", null)],
      },
      {
        key: ["7"],
        kind: "deleted-changed",
        oneSided: false,
        table: "customers",
        taken: null,
        values: [value("name", "Customer 7", null, "Seven")],
      },
      {
        key: ["1"],
        kind: "both-changed",
        oneSided: false,
        table: "orders",
        taken: null,
        values: [value("status", "new", "shipped", "cancelled")],
      },
      {
        because: { columns: ["customer_id"], table: "orders" },
        key: ["4"],
        kind: "still-used",
        oneSided: true,
        table: "customers",
        taken: null,
        values: [],
      },
      {
        because: { columns: ["email"], table: "customers" },
        key: ["11"],
        kind: "duplicate",
        oneSided: true,
        table: "customers",
        taken: null,
        values: [value("email", null, "same@x.dev", null)],
      },
    ]);
    expect(result.merged).toBe(false);
    expect(await state()).toEqual(before);

    // Base's side: what doesn't clash comes over all the same.
    const kept = await db.merge("branch", { take: take("target") });
    expect(kept).toMatchObject({ merged: true, tables: [{ deleted: 8, inserted: 0, table: "orders", updated: 1 }] });
    expect(await db.run("base", "SELECT status, total::int FROM orders WHERE id = 1")).toEqual([{ status: "cancelled", total: 11 }]);
    // Settled is settled: the next merge doesn't ask again.
    expect(await db.merge("branch")).toMatchObject({ conflicts: [], merged: true, tables: [] });
  });

  it("shows in which columns two new rows with the same key differ", async () => {
    const db = await shop("CREATE TABLE settings (name text PRIMARY KEY, value text, note text);");
    await db.run("branch", "INSERT INTO settings VALUES ('color', 'red', 'new'), ('size', 'big', NULL)");
    await db.run("base", "INSERT INTO settings VALUES ('color', 'blue', 'new'), ('size', 'big', NULL)");
    const { conflicts } = await db.plan("branch");
    expect(conflicts).toEqual([
      expect.objectContaining({
        key: ["color"],
        kind: "both-added",
        table: "settings",
        values: [{ column: "value", source: "red", start: null, target: "blue" }],
      }),
    ]);
  });

  it("takes the branch's side where that can be done", async () => {
    const db = await shop();
    await db.run(
      "branch",
      `UPDATE orders SET status = 'shipped' WHERE id = 1; UPDATE customers SET plan = 'pro' WHERE id = 6; DELETE FROM customers WHERE id = 7; DELETE FROM customers WHERE id = 4`
    );
    await db.run(
      "base",
      `UPDATE orders SET status = 'cancelled', total = 7 WHERE id = 1; DELETE FROM customers WHERE id = 6; UPDATE customers SET name = 'Seven' WHERE id = 7;
       INSERT INTO orders (customer_id, total) VALUES (4, 2222)`
    );
    const result = await db.merge("branch", { take: take("source") });
    expect(result.merged).toBe(true);
    expect(result.conflicts.map(({ kind, taken }) => `${kind} ${taken}`)).toEqual([
      "changed-deleted source",
      "deleted-changed source",
      "both-changed source",
      "still-used target",
    ]);
    expect(await db.run("base", "SELECT status, total::int FROM orders WHERE id = 1")).toEqual([{ status: "shipped", total: 7 }]);
    expect(await db.run("base", "SELECT id, plan FROM customers WHERE id IN (4, 6, 7) ORDER BY id")).toEqual([
      { id: 4, plan: "free" },
      { id: 6, plan: "pro" },
    ]);
  });

  it("counts the rows of a table without a key, and keeps the target's number when the two moved apart", async () => {
    const db = await shop(`
      CREATE TABLE clicks (order_id int REFERENCES orders ON DELETE CASCADE, what text); CREATE TABLE no_columns ();
      INSERT INTO clicks SELECT 1, 'tap' FROM generate_series(1, 3); INSERT INTO clicks VALUES (2, NULL);`);
    await db.run(
      "branch",
      "INSERT INTO clicks VALUES (1, 'tap'), (2, NULL), (3, 'new'), (40, 'late'); INSERT INTO no_columns DEFAULT VALUES"
    );
    await db.run("base", "DELETE FROM clicks WHERE ctid = (SELECT min(ctid) FROM clicks); DELETE FROM orders WHERE id = 40");
    expect((await db.plan("branch")).conflicts).toMatchObject([
      { kind: "both-changed", oneSided: true, table: "clicks", taken: null },
      { because: { columns: ["order_id"], table: "clicks" }, kind: "missing-parent", oneSided: true, values: [] },
    ]);
    const { conflicts, tables } = await db.merge("branch", { take: take("source") });
    expect(conflicts.map(({ taken }) => taken)).toEqual(["target", "target"]);
    expect(tables).toEqual([{ deleted: 0, inserted: 2, table: "clicks", updated: 0 }]);
    expect(await db.run("base", "SELECT order_id, what, count(*)::int FROM clicks GROUP BY 1, 2 ORDER BY 1")).toEqual([
      { count: 2, order_id: 1, what: "tap" },
      { count: 2, order_id: 2, what: null },
      { count: 1, order_id: 3, what: "new" },
    ]);
  });

  it("merges columns with the names of its own ones", async () => {
    const columns = "content int, target int, wanted int, rows int, number int, bucket int";
    const db = await shop(`CREATE TABLE odd (${columns}); INSERT INTO odd VALUES (1, 1, 1, 1, 1, 1), (2, 2, 2, 2, 2, 2);`);
    await db.run("branch", "INSERT INTO odd VALUES (1, 1, 1, 1, 1, 1), (3, 3, 3, 3, 3, 3); DELETE FROM odd WHERE wanted = 2");
    expect((await db.merge("branch")).tables).toEqual([{ deleted: 1, inserted: 2, table: "odd", updated: 0 }]);
    expect(await db.run("base", "SELECT string_agg(wanted::text, ' ' ORDER BY wanted) AS all FROM odd")).toEqual([{ all: "1 1 3" }]);
  });

  it("keeps what the branch changed in a row when that could not go in, also at the next merge the other way", async () => {
    const db = await shop();
    // From here on, only rows that base writes count as changed there.
    await db.run("base", "UPDATE products SET price = 5 WHERE name = 'P2'");
    await db.merge("base");
    await db.run("base", "INSERT INTO customers (email, name) VALUES ('same@x.dev', 'New')");
    await db.run("branch", "UPDATE customers SET email = 'same@x.dev', plan = 'pro' WHERE id = 1");
    const changed = { isNew: false, key: ["1"], reason: "its email is taken", table: "customers" };
    expect(await db.merge("branch", { take: take("target") })).toMatchObject({
      conflicts: [{ kind: "duplicate" }],
      merged: true,
      stayed: [changed],
      tables: [],
    });
    // For the same reason, base's row can't go into the branch.
    expect(await db.merge("base", { take: take("target") })).toMatchObject({
      conflicts: [{ key: ["11"], kind: "duplicate" }],
      merged: true,
      stayed: [{ isNew: true, key: ["11"], reason: "its email is taken", table: "customers" }],
      tables: [],
    });
    const first = "SELECT email, plan FROM customers WHERE id = 1";
    expect(await db.run("branch", first)).toEqual([{ email: "same@x.dev", plan: "pro" }]);
    // Once one of the two is changed, both come over without a question.
    await db.run("branch", "UPDATE customers SET email = 'other@x.dev' WHERE id = 1");
    expect(await db.merge("branch")).toMatchObject({ conflicts: [], stayed: [], tables: [{ table: "customers", updated: 1 }] });
    expect(await db.merge("base")).toMatchObject({ conflicts: [], stayed: [], tables: [{ inserted: 1, table: "customers" }] });
    const customers = "SELECT id, email, plan FROM customers ORDER BY id";
    expect(await db.run("branch", customers)).toEqual(await db.run("base", customers));
  });

  it("finds what altering a table did to its rows, which those rows don't tell", async () => {
    const db = await shop();
    await db.run("base", "UPDATE products SET name = 'First' WHERE name = 'P1'");
    await db.merge("base");
    await db.run("base", "ALTER TABLE products DROP price; ALTER TABLE products ADD price numeric DEFAULT 5");
    await db.merge("base");
    expect(await db.run("branch", "SELECT DISTINCT price::int FROM products")).toEqual([{ price: 5 }]);
  });

  it("finds what changed when two schemas swapped names, which no table tells", async () => {
    const db = await shop(`CREATE SCHEMA live; CREATE SCHEMA stage; CREATE TABLE live.pages (id int PRIMARY KEY, what text);
      CREATE TABLE stage.pages (id int PRIMARY KEY, what text); INSERT INTO live.pages VALUES (1, 'old'); INSERT INTO stage.pages VALUES (1, 'new');`);
    await db.run("branch", "ALTER SCHEMA live RENAME TO was; ALTER SCHEMA stage RENAME TO live; ALTER SCHEMA was RENAME TO stage");
    expect((await db.merge("branch")).tables).toEqual([
      { deleted: 0, inserted: 0, table: "live.pages", updated: 1 },
      { deleted: 0, inserted: 0, table: "stage.pages", updated: 1 },
    ]);
    expect(await db.run("base", "SELECT what FROM live.pages")).toEqual([{ what: "new" }]);
  });

  it("stops when a conflict appears that was not shown", async () => {
    const db = await shop();
    await db.run("branch", "UPDATE orders SET status = 'shipped' WHERE id = 1");
    const meanwhile = (): Promise<unknown> => db.run("base", "UPDATE orders SET status = 'cancelled' WHERE id = 1");
    const result = await db.merge("branch", { meanwhile, take: take("source") });
    expect(result).toMatchObject({ conflicts: [{ kind: "both-changed", taken: "source" }], merged: false });
    expect(await db.run("base", "SELECT status FROM orders WHERE id = 1")).toEqual([{ status: "cancelled" }]);
  });

  it("stops when another conflict appears than the one that was shown", async () => {
    const db = await shop();
    await db.run("branch", "UPDATE orders SET status = 'shipped' WHERE id < 3");
    await db.run("base", "UPDATE orders SET status = 'cancelled' WHERE id = 1");
    const meanwhile = (): Promise<unknown> => db.run("base", "UPDATE orders SET status = 'cancelled' WHERE id = 2");
    const result = await db.merge("branch", { meanwhile, take: take("source") });
    expect(result).toMatchObject({ conflicts: [{ key: ["1"] }, { key: ["2"] }], merged: false });
    expect(await db.run("base", "SELECT status FROM orders WHERE id < 3")).toEqual([{ status: "cancelled" }, { status: "cancelled" }]);
  });

  describe("the digest of a plan", () => {
    const WORK = `UPDATE orders SET status = 'shipped', total = 5 WHERE id = 1; DELETE FROM orders WHERE id = 2;
      INSERT INTO products VALUES ('00000000-0000-0000-0000-000000000001', 'New', NULL)`;
    const digest = async (db: MergeDatabases, from: MergeSide = "branch"): Promise<string> => (await db.plan(from)).digest;

    it.each<[what: string, which: MergeSide, sql: string]>([
      ["changes a row to another value", "branch", "UPDATE orders SET total = 6 WHERE id = 1"],
      ["changes another column of it", "branch", "UPDATE orders SET customer_id = 9 WHERE id = 1"],
      ["puts a value back", "branch", "UPDATE orders SET total = 10 WHERE id = 1"],
      ["deletes another row instead", "branch", "INSERT INTO orders VALUES (2, 3, 'new', 20); DELETE FROM orders WHERE id = 3"],
      ["changes a new row", "branch", "UPDATE products SET price = 1 WHERE name = 'New'"],
      ["empties a text, which was NULL", "branch", "UPDATE customers SET name = NULL WHERE id = 1"],
      ["makes the same change itself", "base", "UPDATE orders SET total = 5 WHERE id = 1"],
      ["changes a value that comes over", "base", "UPDATE orders SET total = 6 WHERE id = 1"],
      ["deletes a row that changes", "base", "DELETE FROM orders WHERE id = 1"],
    ])("is another one when a side %s", async (_what, which, sql) => {
      const db = await shop();
      await db.run("branch", WORK);
      const before = await digest(db);
      expect(await digest(db), "and the same when nothing does").toBe(before);
      await db.run(which, sql);
      expect(await digest(db)).not.toBe(before);
    });

    it("stays the same when base changes what the merge does not write to", async () => {
      const db = await shop();
      await db.run("branch", `${WORK}; UPDATE customers SET name = 'Ann', updated_at = '2030-01-01' WHERE id = 1`);
      const before = await digest(db);
      await db.run("base", "UPDATE orders SET customer_id = 9 WHERE id = 1; INSERT INTO customers (email) VALUES ('new@x.dev')");
      // As an ORM writes it, with a later time.
      await db.run("base", "UPDATE customers SET plan = 'pro', updated_at = '2031-01-01' WHERE id = 1");
      expect(await digest(db)).toBe(before);
    });

    it("tells a value that is there already from one that has to be written", async () => {
      const db = await shop();
      await db.run("branch", "UPDATE orders SET status = 'shipped', total = 5 WHERE id = 1");
      await db.run("base", "UPDATE orders SET total = 5 WHERE id = 1");
      const before = await db.plan("branch");
      await db.run("base", "UPDATE orders SET total = 10 WHERE id = 1");
      const after = await db.plan("branch");
      expect(after.tables).toEqual(before.tables);
      expect(after.digest).not.toBe(before.digest);
    });

    it("counts the rows of a table without a key", async () => {
      const db = await shop("CREATE TABLE clicks (what text); INSERT INTO clicks VALUES ('a'), ('a'), ('b');");
      await db.run("branch", "INSERT INTO clicks VALUES ('a')");
      const before = await digest(db);
      await db.run("branch", "INSERT INTO clicks VALUES ('a')");
      const two = await digest(db);
      expect(two).not.toBe(before);
      await db.run("branch", "DELETE FROM clicks WHERE what = 'b'");
      expect(await digest(db)).not.toBe(two);
    });

    it("says between which databases, and which way", async () => {
      const [one, other] = [await shop(), await shop()];
      await one.run("branch", WORK);
      await other.run("branch", WORK);
      expect(await digest(one)).not.toBe(await digest(other));
      expect(await digest(one)).not.toBe(await digest(one, "base"));
    });
  });

  describe("whether settling the conflicts brings up more", () => {
    const TAGS =
      "CREATE TABLE tags (id serial PRIMARY KEY, code text UNIQUE, label text); CREATE TABLE notes (id serial PRIMARY KEY, tag_id int);";
    /** Both sides call tag 1 something else. The branch gives it a code as well, or adds one that a note is about. */
    async function clash(ofBranch: string, ofBase: string): Promise<MergeDatabases> {
      const db = await shop(`${TAGS} INSERT INTO tags (label) VALUES ('one')`);
      await db.run("branch", `UPDATE tags SET label = 'branch' WHERE id = 1; ${ofBranch}`);
      await db.run("base", `UPDATE tags SET label = 'base' WHERE id = 1; ${ofBase}`);
      return db;
    }
    /** The same merge with its conflicts open, and settled for the branch. */
    const plans = async (db: MergeDatabases): Promise<[open: MergePlan, settled: MergePlan]> =>
      withMerge(await db.request("branch"), (merge) => merge.plan(takeNothing, take("source")));
    const CODE = "UPDATE tags SET code = 'x' WHERE id = 1";
    const NOTED = "INSERT INTO tags (id, code) VALUES (70, 'x'); INSERT INTO notes (tag_id) VALUES (70)";
    const TAKEN = "INSERT INTO tags (id, code) VALUES (50, 'x')";

    it("is so for a conflict that comes up only then", async () => {
      const [open, settled] = await plans(await clash(CODE, TAKEN));
      expect(open.conflicts).toMatchObject([{ key: ["1"], kind: "both-changed", taken: null }]);
      expect(settled.conflicts).toMatchObject([
        { key: ["1"], kind: "both-changed", taken: "source" },
        { key: ["1"], kind: "duplicate", taken: "target" },
      ]);
      expect(bringsUpMore(open, settled)).toBe(true);
    });

    it("is so for a warning about ids that comes up only then", async () => {
      const [open, settled] = await plans(await clash(NOTED, TAKEN));
      // The new tag stays behind once that is settled, and the note then points at nothing.
      const kinds = [open, settled].map(({ conflicts }) => conflicts.map(({ kind }) => kind));
      expect(kinds).toEqual([kinds[1], kinds[1]]);
      expect([open.loose, settled.loose]).toMatchObject([[], [{ column: "tag_id", example: "70", rows: 1, table: "notes" }]]);
      expect(bringsUpMore(open, settled)).toBe(true);
      // Not when the open plan warned of it too, whichever row it gave as the example.
      const warned = (change: Partial<(typeof settled.loose)[0]>): MergePlan => ({
        ...open,
        loose: settled.loose.map((loose) => ({ ...loose, ...change })),
      });
      expect(bringsUpMore(warned({ example: "71" }), settled)).toBe(false);
      expect(bringsUpMore(warned({ rows: 2 }), settled)).toBe(true);
    });

    it("is not so when the side that wins is all that is new", async () => {
      const db = await clash(CODE, "");
      const [open, settled] = await plans(db);
      expect([open, settled].map(({ conflicts }) => conflicts.map(({ taken }) => taken))).toEqual([[null], ["source"]]);
      expect(bringsUpMore(open, settled)).toBe(false);
      // Each of the two is what it would be alone.
      expect([open, settled]).toEqual([await db.plan("branch"), await db.plan("branch", { take: take("source") })]);
    });
  });

  describe("when it may do nothing else than what was shown", () => {
    const CHANGE = "UPDATE orders SET status = 'shipped', total = 5 WHERE id = 1";
    const NEW = "INSERT INTO customers (email) VALUES ('new@x.dev')";

    it.each([
      ["nothing is left to do", CHANGE, CHANGE],
      ["an app took the number of a new row", `${CHANGE}; ${NEW}`, NEW.replace("new", "app")],
      [
        "the target took a value back that both had",
        `${CHANGE}; UPDATE orders SET total = 7 WHERE id = 2`,
        "UPDATE orders SET total = 20 WHERE id = 2",
      ],
    ])("writes nothing when %s meanwhile", async (_what, work, meanwhile) => {
      const db = await shop();
      await db.run("branch", work);
      await db.run("base", "UPDATE orders SET total = 7 WHERE id = 2");
      const read = (): Promise<Row[]> => db.run("base", "SELECT * FROM orders WHERE id < 3 ORDER BY id");
      let before: Row[] = [];
      const others = async (): Promise<void> => {
        await db.run("base", meanwhile);
        before = await read();
      };
      expect(await db.merge("branch", { isExact: true, meanwhile: others })).toMatchObject({ merged: false });
      expect(await read()).toEqual(before);
      // Who did not look at it first gets what can be done now.
      expect(await db.merge("branch")).toMatchObject({ merged: true });
    });
  });

  /** What `merge` sends before it moves the counters, for what an earlier one left, and right after that. */
  const SETTLES = /DELETE FROM branchkit_merge\.reserving/;

  it.each(["branch", "base"] as const)(
    "brings a new row of the %s over after a merge that was killed when the counter had moved",
    async (from) => {
      const db = await shop(
        "CREATE SEQUENCE down INCREMENT -1; CREATE TABLE debts (id int PRIMARY KEY DEFAULT nextval('down'), name text);"
      );
      const into = from === "base" ? "branch" : "base";
      await db.run(
        from,
        "INSERT INTO customers (email, name) VALUES ('new@x.dev', 'New'), ('newer@x.dev', 'Newer'); INSERT INTO debts (name) VALUES ('rent')"
      );
      expect(await killedAt(SETTLES, 2, () => db.merge(from))).toBe(true);
      // An app goes on in the meantime.
      expect(await db.run(into, "INSERT INTO customers (email) VALUES ('app@x.dev') RETURNING id")).toEqual([{ id: 13 }]);
      expect(await db.plan(from)).toMatchObject({ stayed: [], tables: [{ inserted: 2 }, { inserted: 1 }] });
      // And that is known for good, also when the next merge is stopped too.
      expect(await killedAt(/setval/, 1, () => db.merge(from))).toBe(true);
      expect(await db.merge(from)).toMatchObject({ merged: true, stayed: [], tables: [{ inserted: 2 }, { inserted: 1 }] });
      expect(await db.run(into, "SELECT name FROM customers WHERE id > 10 ORDER BY id")).toEqual([
        { name: "New" },
        { name: "Newer" },
        { name: null },
      ]);
    }
  );

  it("leaves a new row behind when an app took its number after a merge that was killed before the counter moved", async () => {
    const db = await shop();
    await db.run("branch", "INSERT INTO customers (email) VALUES ('new@x.dev'), ('newer@x.dev'), ('newest@x.dev')");
    expect(await killedAt(/setval/, 1, () => db.merge("branch"))).toBe(true);
    expect(await db.run("base", "INSERT INTO customers (email) VALUES ('app@x.dev') RETURNING id")).toEqual([{ id: 11 }]);
    // Of the other two, no app has the number yet.
    expect(await db.merge("branch")).toMatchObject({
      merged: true,
      stayed: [{ key: ["11"], reason: "its number is taken" }],
      tables: [{ inserted: 2 }],
    });
    expect(await db.run("base", "SELECT email FROM customers WHERE id > 10 ORDER BY id")).toEqual(
      ["app", "newer", "newest"].map((name) => ({ email: `${name}@x.dev` }))
    );
  });

  it("brings a new row over when an app only drew its number, after a merge that was killed before the counter moved", async () => {
    const db = await shop();
    await db.run("branch", "INSERT INTO customers (email) VALUES ('new@x.dev')");
    expect(await killedAt(/setval/, 1, () => db.merge("branch"))).toBe(true);
    // Nothing tells that from the merge itself. No row has the number, so none is overwritten.
    await db.run("base", "BEGIN; INSERT INTO customers (email) VALUES ('undone@x.dev'); ROLLBACK");
    expect(await db.merge("branch")).toMatchObject({ stayed: [], tables: [{ inserted: 1 }] });
    expect(await db.run("base", "SELECT email FROM customers WHERE id = 11")).toEqual([{ email: "new@x.dev" }]);
  });

  it("leaves new rows behind when apps took one of the numbers and went past them all", async () => {
    const db = await shop();
    await db.run("branch", "INSERT INTO customers (email) VALUES ('new@x.dev'), ('newer@x.dev')");
    expect(await killedAt(/setval/, 1, () => db.merge("branch"))).toBe(true);
    await db.run("base", "INSERT INTO customers (email) VALUES ('app@x.dev'), ('gone@x.dev'); DELETE FROM customers WHERE id = 12");
    expect((await db.merge("branch")).stayed).toMatchObject([{ key: ["11"] }, { key: ["12"] }]);
  });

  it("forgets the ids of a merge that was killed when their table is gone", async () => {
    const db = await shop("CREATE TABLE plans (id serial PRIMARY KEY, name text);");
    await db.run("branch", "INSERT INTO plans (name) VALUES ('pro')");
    expect(await killedAt(SETTLES, 2, () => db.merge("branch"))).toBe(true);
    await db.run("all", "DROP TABLE plans");
    await db.run("branch", "INSERT INTO customers (email) VALUES ('new@x.dev')");
    expect(await db.merge("branch")).toMatchObject({ stayed: [], tables: [{ inserted: 1, table: "customers" }] });
    expect(await db.run("start", "SELECT side FROM branchkit_merge.reserving")).toEqual([]);
  });

  it.each(["branch", "base"] as const)("keeps the number of a new row of the %s when a conflict stops the merge", async (from) => {
    const db = await shop();
    await db.run(from, "INSERT INTO customers (email, name) VALUES ('new@x.dev', 'New'); UPDATE customers SET name = 'a' WHERE id = 1");
    const into = from === "base" ? "branch" : "base";
    await db.run(into, "UPDATE customers SET name = 'b' WHERE id = 1");
    expect(await db.merge(from)).toMatchObject({ conflicts: [{ key: ["1"] }], merged: false });
    // Its counter is past 11 now, and still that is the same row.
    expect(await db.run(into, "SELECT last_value::int AS last FROM customers_id_seq")).toEqual([{ last: 11 }]);
    expect(await db.merge(from, { take: take("source") })).toMatchObject({
      merged: true,
      stayed: [],
      tables: [{ inserted: 1, updated: 1 }],
    });
    expect(await db.run(into, "SELECT name FROM customers WHERE id IN (1, 11) ORDER BY id")).toEqual([{ name: "a" }, { name: "New" }]);
  });

  it("knows a row again that the branch deleted and base kept, when that comes back to the branch", async () => {
    const db = await shop();
    await db.run("branch", "DELETE FROM orders WHERE id = 5");
    await db.run("base", "UPDATE orders SET status = 'kept' WHERE id = 5");
    expect(await db.merge("branch", { take: take("target") })).toMatchObject({ conflicts: [{ kind: "deleted-changed" }], merged: true });
    expect(await db.merge("base")).toMatchObject({ conflicts: [], stayed: [], tables: [{ inserted: 1, table: "orders" }] });
    expect(await db.run("branch", "SELECT status FROM orders WHERE id = 5")).toEqual([{ status: "kept" }]);
  });

  it("names the values of its own rows when rules are broken in two tables", async () => {
    const db = await shop("CREATE TABLE coupons (id serial PRIMARY KEY, code text UNIQUE NOT NULL);");
    await db.run("branch", "INSERT INTO customers (email) VALUES ('same@x.dev'); INSERT INTO coupons (code) VALUES ('SAVE')");
    await db.run("base", "UPDATE customers SET email = 'same@x.dev' WHERE id = 2; INSERT INTO coupons (id, code) VALUES (100, 'SAVE')");
    expect((await db.plan("branch")).conflicts).toMatchObject([
      { key: ["11"], table: "customers", values: [{ column: "email", source: "same@x.dev" }] },
      { key: ["1"], table: "coupons", values: [{ column: "code", source: "SAVE" }] },
    ]);
  });

  it("does not take the column of a row that points at another one for that one's own", async () => {
    const db = await shop("CREATE TABLE profiles (email text PRIMARY KEY REFERENCES customers (email));");
    await db.run("branch", "DELETE FROM customers WHERE id = 4");
    await db.run("base", "INSERT INTO profiles VALUES ('c4@x.dev')");
    expect((await db.plan("branch")).conflicts).toMatchObject([
      { because: { columns: ["email"], table: "profiles" }, key: ["4"], kind: "still-used", values: [] },
    ]);
  });

  it("leaves out what needs a row that is left out, and says each conflict once", async () => {
    const db = await shop("CREATE TABLE coupons (id serial PRIMARY KEY, code text UNIQUE NOT NULL);");
    await db.run(
      "branch",
      `INSERT INTO customers (email) VALUES ('same@x.dev'); INSERT INTO orders (customer_id, total) VALUES (11, 500);
       INSERT INTO coupons (code) VALUES ('SAVE')`
    );
    await db.run("base", "UPDATE customers SET email = 'same@x.dev' WHERE id = 2; INSERT INTO coupons (id, code) VALUES (100, 'SAVE')");
    const { conflicts, tables } = await db.plan("branch", { take: ({ table }) => (table === "coupons" ? null : "target") });
    expect(conflicts.map(({ key, kind, table, taken }) => `${table} ${key} ${kind} ${taken}`)).toEqual([
      "customers 11 duplicate target",
      "coupons 1 duplicate null",
      "orders 41 missing-parent target",
    ]);
    // It says what would be written: the coupon, until somebody chooses.
    expect(tables).toEqual([{ deleted: 0, inserted: 1, table: "coupons", updated: 0 }]);
    expect(await db.merge("branch", { take: take("target") })).toMatchObject({ merged: true, tables: [] });
    expect(await db.run("base", "SELECT FROM orders WHERE id > 40 OR customer_id > 10")).toEqual([]);
  });

  it("does not add up two changes that came to the same", async () => {
    const db = await shop();
    await Promise.all(["base", "branch"].map((which) => db.run(which as MergeSide, "UPDATE orders SET total = total + 1 WHERE id = 1")));
    expect(await db.merge("branch")).toMatchObject({ conflicts: [], merged: true, tables: [] });
    expect(await db.run("base", "SELECT total::int FROM orders WHERE id = 1")).toEqual([{ total: 11 }]);
  });

  it("takes the later of two updated_at", async () => {
    const db = await shop();
    await db.run(
      "branch",
      "UPDATE customers SET plan = 'pro', updated_at = '2030-01-02' WHERE id = 1; UPDATE customers SET plan = 'pro', updated_at = '2030-01-02' WHERE id = 2"
    );
    await db.run(
      "base",
      "UPDATE customers SET name = 'One', updated_at = '2030-01-01' WHERE id = 1; UPDATE customers SET name = 'Two', updated_at = '2030-01-03' WHERE id = 2"
    );
    expect(await db.merge("branch")).toMatchObject({ conflicts: [], merged: true });
    expect(await db.run("base", "SELECT name, plan, updated_at::date::text AS at FROM customers WHERE id < 3 ORDER BY id")).toEqual([
      { at: "2030-01-02", name: "One", plan: "pro" },
      { at: "2030-01-03", name: "Two", plan: "pro" },
    ]);
  });

  it("brings only what is new at the next merge, in both directions", async () => {
    const db = await shop();
    await db.run("branch", "UPDATE orders SET status = 'paid' WHERE id = 1");
    await db.merge("branch");
    await db.run(
      "base",
      "UPDATE orders SET status = 'refunded' WHERE id = 1; INSERT INTO products (name, price) VALUES ('Only in base', 1)"
    );
    await db.run("branch", "UPDATE orders SET total = 5 WHERE id = 1; INSERT INTO products (name, price) VALUES ('Later', 1)");
    expect((await db.merge("branch")).tables).toEqual([
      { deleted: 0, inserted: 0, table: "orders", updated: 1 },
      { deleted: 0, inserted: 1, table: "products", updated: 0 },
    ]);
    expect(await db.run("base", "SELECT status, total::int FROM orders WHERE id = 1")).toEqual([{ status: "refunded", total: 5 }]);
    expect((await db.merge("base")).tables).toEqual([
      { deleted: 0, inserted: 0, table: "orders", updated: 1 },
      { deleted: 0, inserted: 1, table: "products", updated: 0 },
    ]);
    expect(await db.run("branch", "SELECT status, total::int FROM orders WHERE id = 1")).toEqual([{ status: "refunded", total: 5 }]);
    expect(await db.merge("branch")).toMatchObject({ conflicts: [], tables: [] });
  });

  it.each(["branch", "base"] as const)("looks at no row of the %s that is as old as the last merge", async (from) => {
    const db = await shop();
    await db.run(from, "UPDATE orders SET status = 'paid' WHERE id = 1");
    await db.merge(from);
    expect(await db.start()).toMatchObject({
      basePoint: expect.stringMatching(/^\d+\/\d+\/\d+/),
      branchPoint: expect.stringMatching(/^\d+\/\d+$/),
    });
    // Nothing else tells that it did not: with this, every row differs from what the branch began with.
    await db.run("start", "UPDATE products SET price = price + 1; UPDATE orders SET total = total + 1");
    expect(await db.plan(from)).toMatchObject({ conflicts: [], tables: [] });
    await db.forgetPoints();
    expect((await db.plan(from)).tables).toEqual([]);
  });

  it("notes on a database what was merged into it, and that it still is what it was", async () => {
    const db = await shop();
    await db.run("branch", "UPDATE orders SET status = 'paid' WHERE id = 1");
    await db.merge("branch");
    expect(await db.meta("base")).toMatchObject({ kind: "base", mergedFrom: db.names.branch });
    await db.run("base", "UPDATE orders SET status = 'refunded' WHERE id = 1");
    await db.merge("base");
    expect(await db.meta("branch")).toMatchObject({ kind: "branch", mergedFrom: db.names.base, start: "s" });
  });

  it("undoes the last merge, and can do it again", async () => {
    const db = await shop();
    await db.run(
      "branch",
      "DELETE FROM customers WHERE id = 4; UPDATE orders SET total = 0 WHERE id < 4; INSERT INTO products (name, price) VALUES ('X', 1)"
    );
    await db.run("base", "UPDATE orders SET status = 'kept' WHERE id = 2");
    const contents = (which: Which): Promise<unknown[]> =>
      Promise.all(
        ["customers", "orders", "products"].map((table) => db.run(which, `SELECT * FROM ${table} t WHERE t::text !~ 'later' ORDER BY id`))
      );
    const before = await Promise.all([contents("base"), contents("start")]);
    const { tables } = await db.merge("branch");
    expect(tables).toEqual([
      { deleted: 1, inserted: 0, table: "customers", updated: 0 },
      { deleted: 4, inserted: 0, table: "orders", updated: 2 },
      { deleted: 0, inserted: 1, table: "products", updated: 0 },
    ]);
    await db.run("base", "INSERT INTO products (name, price) VALUES ('later', 1)");
    expect(await db.undo("base")).toEqual([
      { deleted: 0, inserted: 1, table: "customers", updated: 0 },
      { deleted: 0, inserted: 4, table: "orders", updated: 2 },
      { deleted: 1, inserted: 0, table: "products", updated: 0 },
    ]);
    expect(await Promise.all([contents("base"), contents("start")])).toEqual(before);
    await expect(db.undo("base")).rejects.toMatchObject({ code: "UNDO_LOST", message: expect.stringMatching(/can't be undone any more/) });
    expect((await db.merge("branch")).tables).toEqual(tables);
  });

  it("can still undo a merge after one that found nothing new", async () => {
    const db = await shop();
    await db.run("branch", "INSERT INTO orders (customer_id, total) VALUES (1, 500); UPDATE customers SET plan = 'pro' WHERE id = 1");
    await db.run("base", "INSERT INTO orders (customer_id, total) VALUES (2, 700)");
    const { stayed, tables } = await db.merge("branch");
    expect(stayed).toHaveLength(1);
    expect(await db.merge("branch")).toMatchObject({ merged: true, stayed, tables: [] });
    expect(await db.undo("base")).toEqual(tables);
  });

  it("does not undo a merge once a later one noted that both changed the same", async () => {
    const db = await shop();
    await db.run("branch", "UPDATE customers SET plan = 'pro' WHERE id = 1");
    await db.merge("branch");
    const { mergedAt } = await db.meta("base");
    await Promise.all((["base", "branch"] as const).map((which) => db.run(which, "UPDATE orders SET total = 0 WHERE id = 1")));
    expect(await db.merge("branch")).toMatchObject({ merged: true, tables: [] });
    // Nothing was written to base, so that is still the last one into it.
    expect(await db.meta("base")).toMatchObject({ mergedAt });
    await expect(db.undo("base")).rejects.toThrow("can't be undone any more");
    // From here on it is a change of the branch alone.
    await db.run("branch", "UPDATE orders SET total = 5 WHERE id = 1");
    expect(await db.merge("branch")).toMatchObject({ conflicts: [], tables: [{ table: "orders", updated: 1 }] });
  });

  it("undoes a merge that only settled a conflict", async () => {
    const db = await shop();
    await db.run("branch", "UPDATE customers SET name = 'Branch' WHERE id = 1; UPDATE orders SET status = 'paid' WHERE id = 1");
    expect((await db.merge("branch")).merged).toBe(true);
    await db.run("base", "UPDATE customers SET name = 'Base' WHERE id = 1");
    await db.run("branch", "UPDATE customers SET name = 'Branch again' WHERE id = 1");
    expect(await db.merge("branch", { take: take("target") })).toMatchObject({
      conflicts: [{ taken: "target" }],
      merged: true,
      tables: [],
    });
    expect(await db.plan("base")).toMatchObject({ conflicts: [], tables: [{ table: "customers", updated: 1 }] });
    expect(await db.undo("base")).toEqual([]);
    expect(await db.plan("base")).toMatchObject({ conflicts: [{ kind: "both-changed", taken: null }] });
    expect(await db.run("base", "SELECT status FROM orders WHERE id = 1")).toEqual([{ status: "paid" }]);
  });

  it("undoes a merge in every copy that has it, and forgets from when on the others that began with one can differ", async () => {
    const db = await shop();
    await db.run("branch", "UPDATE orders SET total = 0 WHERE id = 1");
    const before = await db.start();
    await db.merge("branch");
    const { base, branch, start } = db.names;
    const mergedAt = String((await db.meta("base")).mergedAt);
    // What a fork and a checkpoint leave: they began with what the branch began with, the fork in a copy of its own.
    const [copy, fork, checkpoint] = ["copy", "fork", "checkpoint"].map((name) => `${start}_${name}`);
    const { startPoint } = await db.meta("branch");
    const comments = {
      [checkpoint]: { checkpointOf: branch, start: "s", startPoint },
      [copy]: await db.meta("start"),
      [fork]: { kind: "branch", start: "copy", startPoint },
    };
    const request = { branch, connectionString: server.url, mergedAt, others: [], target: base };
    const total = async (database: string): Promise<unknown> => {
      const client = await connect(server.url, database);
      const { rows } = await client.query("SELECT total::int FROM orders WHERE id = 1");
      await client.end();
      return rows;
    };
    const has = (database: string, merge = { mergedAt, target: base }): Promise<boolean> => hasMerge(server.url, database, merge);
    try {
      for (const [name, meta] of Object.entries(comments)) {
        await admin(`CREATE DATABASE ${name} TEMPLATE ${name === copy ? start : branch}`);
        await admin(`COMMENT ON DATABASE ${name} IS '${JSON.stringify(meta)}'`);
      }
      expect([await has(start), await has(copy), await has(fork)]).toEqual([true, true, false]);
      expect(await has(start, { mergedAt: "2026-01-01T00:00:00.000Z", target: base })).toBe(false);
      expect(await has(start, { mergedAt, target: branch })).toBe(false);

      // The copy of another branch doesn't say what this one began with.
      const others = [{ dbName: copy, usedBy: [fork] }];
      for (const starts of [[], others]) {
        await expect(undoMerge({ ...request, starts })).rejects.toThrow(`the last merge into ${base} can't be undone any more`);
      }
      expect([await total(base), await total(copy)]).toEqual([[{ total: 0 }], [{ total: 0 }]]);

      const undone = await undoMerge({ ...request, starts: [...others, { dbName: start, usedBy: [branch, checkpoint] }] });
      expect(undone).toEqual([{ deleted: 0, inserted: 0, table: "orders", updated: 1 }]);
      for (const database of [base, start, copy]) {
        expect(await total(database)).toEqual([{ total: 10 }]);
      }
      expect([await has(start), await has(copy)]).toEqual([false, false]);
      const said = await admin(
        `SELECT shobj_description(oid, 'pg_database') AS comment FROM pg_database WHERE datname IN ('${checkpoint}', '${fork}') ORDER BY datname`
      );
      expect(said.map(({ comment }) => parseDbMeta(String(comment)))).toEqual([
        { checkpointOf: branch, kind: "checkpoint", start: "s" },
        { kind: "branch", start: "copy" },
      ]);
      // Without the hash of the schema, which only says something about the snapshot.
      expect(await db.start()).toEqual({ ...before, basePoint: before.basePoint?.replace("/schema", "") });
    } finally {
      for (const name of Object.keys(comments)) {
        await admin(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
      }
    }
  });

  it("puts back only the values that the merge wrote, and keeps what was written since next to them", async () => {
    const db = await shop();
    await db.run(
      "branch",
      `UPDATE orders SET total = 0 WHERE id IN (1, 2, 3); UPDATE customers SET plan = 'pro' WHERE id <= 2;
        INSERT INTO customers (id, email) VALUES (70, 'new@x.dev'); DELETE FROM orders WHERE id IN (8, 9)`
    );
    await db.merge("branch");
    await db.run(
      "base",
      `UPDATE orders SET status = 'paid' WHERE id = 1; UPDATE orders SET total = 20 WHERE id = 2; DELETE FROM customers WHERE id = 70;
        UPDATE customers SET name = 'Later', updated_at = '2040-01-01' WHERE id = 1; INSERT INTO orders VALUES (9, 10, 'new', 90)`
    );
    // Order 2 has its total from before already, customer 70 is gone already, and order 9 is back already.
    expect(await db.undo("base")).toEqual([
      { deleted: 0, inserted: 0, table: "customers", updated: 2 },
      { deleted: 0, inserted: 1, table: "orders", updated: 2 },
    ]);
    const orders = "SELECT id, status, total::int FROM orders WHERE id IN (1, 2, 3, 8, 9) ORDER BY id";
    const now = [
      { id: 1, status: "paid", total: 10 },
      { id: 2, status: "new", total: 20 },
      { id: 3, status: "new", total: 30 },
      { id: 8, status: "new", total: 80 },
      { id: 9, status: "new", total: 90 },
    ];
    expect(await db.run("base", orders)).toEqual(now);
    const customers =
      "SELECT id, name, plan, extract(year FROM updated_at)::int > 2039 AS late FROM customers WHERE id IN (1, 2, 70) ORDER BY id";
    expect(await db.run("base", customers)).toEqual([
      { id: 1, late: true, name: "Later", plan: "free" },
      { id: 2, late: false, name: "Customer 2", plan: "free" },
    ]);

    // The branch still has its changes, which the next merge brings again. What base wrote is a change of base.
    const again = await db.merge("branch");
    expect(again).toMatchObject({
      conflicts: [],
      tables: [
        { deleted: 0, inserted: 1, table: "customers", updated: 2 },
        { deleted: 2, inserted: 0, table: "orders", updated: 3 },
      ],
    });
    await db.merge("base");
    for (const which of ["base", "branch"] as const) {
      expect(await db.run(which, orders)).toEqual([
        { id: 1, status: "paid", total: 0 },
        { id: 2, status: "new", total: 0 },
        { id: 3, status: "new", total: 0 },
      ]);
      expect(await db.run(which, "SELECT name, plan FROM customers WHERE id = 1")).toEqual([{ name: "Later", plan: "pro" }]);
    }
  });

  it("undoes a merge into the branch in the same way", async () => {
    const db = await shop();
    await db.run("base", "UPDATE orders SET total = 0 WHERE id = 1");
    await db.merge("base");
    await db.run("branch", "UPDATE orders SET status = 'paid' WHERE id = 1");
    expect(await db.undo("branch")).toEqual([{ deleted: 0, inserted: 0, table: "orders", updated: 1 }]);
    expect(await db.run("branch", "SELECT status, total::int FROM orders WHERE id = 1")).toEqual([{ status: "paid", total: 10 }]);
    expect((await db.merge("branch")).tables).toEqual([{ deleted: 0, inserted: 0, table: "orders", updated: 1 }]);
    expect((await db.merge("base")).tables).toEqual([{ deleted: 0, inserted: 0, table: "orders", updated: 1 }]);
    for (const which of ["base", "branch"] as const) {
      expect(await db.run(which, "SELECT status, total::int FROM orders WHERE id = 1")).toEqual([{ status: "paid", total: 0 }]);
    }
  });

  it("does not undo a merge when a value that it wrote changed again, and says which", async () => {
    const db = await shop("CREATE TABLE lines (line text); INSERT INTO lines VALUES ('one'), ('one'), ('two');");
    await db.run(
      "branch",
      `UPDATE orders SET total = 0, status = 'paid' WHERE id < 5; DELETE FROM orders WHERE id = 9;
        INSERT INTO customers (id, email, name) VALUES (70, 'new@x.dev', 'New'); INSERT INTO lines VALUES ('one'), ('three'); DELETE FROM lines WHERE line = 'two'`
    );
    await db.merge("branch");
    const refusal = (what: string): object => ({
      code: "CHANGED_SINCE_MERGE",
      message: `what the merge wrote changed again after it, so undoing it would lose that: ${what}`,
    });
    const steps: Array<[since: string, what: string, back: string]> = [
      ["UPDATE orders SET total = 123 WHERE id = 2", "orders 2 (total)", "UPDATE orders SET total = 0 WHERE id = 2"],
      [
        "UPDATE orders SET total = 1, status = 'x' WHERE id = 3",
        "orders 3 (status, total)",
        "UPDATE orders SET total = 0, status = 'paid' WHERE id = 3",
      ],
      ["DELETE FROM orders WHERE id = 4", "orders 4 (deleted)", "INSERT INTO orders VALUES (4, 5, 'paid', 0)"],
      ["INSERT INTO orders VALUES (9, 1, 'new', 7)", "orders 9 (added)", "DELETE FROM orders WHERE id = 9"],
      ["UPDATE customers SET name = 'Newer' WHERE id = 70", "customers 70 (name)", "UPDATE customers SET name = 'New' WHERE id = 70"],
      // Without a key, what changed is how many there are.
      [
        "INSERT INTO lines VALUES ('one')",
        "lines (one)",
        "DELETE FROM lines WHERE ctid = (SELECT max(ctid) FROM lines WHERE line = 'one')",
      ],
      ["DELETE FROM lines WHERE line = 'one'", "lines (one)", "INSERT INTO lines VALUES ('one'), ('one'), ('one')"],
      ["INSERT INTO lines VALUES ('two'), ('two')", "lines (two)", "DELETE FROM lines WHERE line = 'two'"],
    ];
    const contents = (): Promise<unknown[]> =>
      Promise.all(["customers", "orders", "lines"].map((table) => db.run("base", `SELECT * FROM ${table} ORDER BY 1`)));
    const merged = await contents();
    for (const [since, what, back] of steps) {
      await db.run("base", since);
      const before = await contents();
      await expect(db.undo("base"), what).rejects.toMatchObject(refusal(what));
      expect(await contents(), what).toEqual(before);
      await db.run("base", back);
      expect(await contents(), back).toEqual(merged);
    }
    await db.run("base", "UPDATE orders SET total = 5 WHERE id = 1; UPDATE customers SET name = 'Newer' WHERE id = 70");
    await expect(db.undo("base")).rejects.toMatchObject(refusal("customers 70 (name), orders 1 (total)"));
  });

  it("does not undo a merge when a row that it wrote in a table without a key can be another one now", async () => {
    const db = await shop("CREATE TABLE lines (line text); INSERT INTO lines VALUES ('one'), ('two');");
    const lines = async (): Promise<unknown[]> => (await db.run("base", "SELECT line FROM lines ORDER BY line")).map(({ line }) => line);
    await db.run("branch", "UPDATE lines SET line = 'three' WHERE line = 'two'; INSERT INTO lines VALUES ('added')");
    await db.merge("branch");
    const steps: Array<[since: string, what: string, back: string]> = [
      // As many of them as before the merge, but undoing that would give one row too many.
      ["UPDATE lines SET line = 'four' WHERE line = 'three'", "lines (three)", "UPDATE lines SET line = 'three' WHERE line = 'four'"],
      ["UPDATE lines SET line = 'more' WHERE line = 'added'", "lines (added)", "UPDATE lines SET line = 'added' WHERE line = 'more'"],
      // Put back by hand looks the same as these.
      [
        "UPDATE lines SET line = 'two' WHERE line = 'three'",
        "lines (three), lines (two)",
        "UPDATE lines SET line = 'three' WHERE line = 'two'",
      ],
      ["DELETE FROM lines WHERE line = 'added'", "lines (added)", "INSERT INTO lines VALUES ('added')"],
    ];
    for (const [since, what, back] of steps) {
      await db.run("base", since);
      const before = await lines();
      await expect(db.undo("base"), since).rejects.toMatchObject({
        code: "CHANGED_SINCE_MERGE",
        message: `what the merge wrote changed again after it, so undoing it would lose that: ${what}`,
      });
      expect(await lines(), since).toEqual(before);
      await db.run("base", back);
    }
    await db.run("base", "UPDATE lines SET line = 'other' WHERE line = 'one'");
    expect(await db.undo("base")).toEqual([{ deleted: 2, inserted: 1, table: "lines", updated: 0 }]);
    expect(await lines()).toEqual(["other", "two"]);
  });

  it("does not undo a merge when a row that it puts back or takes out would then break a rule", async () => {
    const db =
      await shop(`CREATE TABLE seats (id int PRIMARY KEY, code text UNIQUE, low int DEFAULT 1, high int DEFAULT 9, CONSTRAINT in_order CHECK (low < high), holder text);
      CREATE UNIQUE INDEX one_holder ON seats (lower(holder)); INSERT INTO seats (id, code, holder) VALUES (1, 'a', 'Ann'), (2, 'b', 'Bob');`);
    await db.run(
      "branch",
      `INSERT INTO customers (id, email) VALUES (70, 'new@x.dev'); UPDATE orders SET customer_id = 1 WHERE id = 9; DELETE FROM customers WHERE id = 10;
        UPDATE seats SET code = 'c', low = 0, holder = NULL WHERE id = 1`
    );
    await db.merge("branch");
    const steps: Array<[since: string, what: RegExp | string, back: string]> = [
      [
        "INSERT INTO orders (id, customer_id) VALUES (90, 70)",
        "customers 70 (orders.customer_id points at it)",
        "DELETE FROM orders WHERE id = 90",
      ],
      ["INSERT INTO seats (id, code) VALUES (3, 'a')", "seats 1 (its code is taken)", "DELETE FROM seats WHERE id = 3"],
      ["UPDATE seats SET high = 1 WHERE id = 1", "seats 1 (it breaks the rule in_order)", "UPDATE seats SET high = 9 WHERE id = 1"],
      [
        "INSERT INTO seats (id, holder) VALUES (3, 'ANN')",
        /one_holder of seats.* Key \(lower\(holder\)\)=\(ann\) already exists/,
        "DELETE FROM seats WHERE id = 3",
      ],
    ];
    const contents = (): Promise<unknown[]> =>
      Promise.all(["customers", "orders", "seats"].map((table) => db.run("base", `SELECT * FROM ${table} ORDER BY 1`)));
    for (const [since, what, back] of steps) {
      await db.run("base", since);
      const before = await contents();
      await expect(db.undo("base"), since).rejects.toMatchObject({
        code: "CHANGED_SINCE_MERGE",
        message:
          typeof what === "string"
            ? `undoing the merge would break a rule of the tables, by what was written after it: ${what}`
            : expect.stringMatching(what),
      });
      expect(await contents(), since).toEqual(before);
      await db.run("base", back);
    }
    expect((await db.undo("base")).map(({ table }) => table)).toEqual(["customers", "orders", "seats"]);
  });

  it("does not undo a merge when a table that it did not touch points at what would go", async () => {
    const db = await shop();
    await db.run("branch", "INSERT INTO customers (id, email) VALUES (70, 'new@x.dev')");
    await db.merge("branch");
    await db.run("base", "INSERT INTO orders (id, customer_id) VALUES (90, 70)");
    const refusal = "undoing the merge would break a rule of the tables, by what was written after it: ";
    await expect(db.undo("base")).rejects.toThrow(`${refusal}customers 70 (orders.customer_id points at it)`);
    expect(await db.run("base", "SELECT id FROM customers WHERE id = 70")).toEqual([{ id: 70 }]);
    await db.run("base", "DELETE FROM orders WHERE id = 90");
    expect(await db.undo("base")).toEqual([{ deleted: 1, inserted: 0, table: "customers", updated: 0 }]);
  });

  it("does not undo a merge when what a row pointed at before is gone since, from a table that the merge did not touch", async () => {
    const db = await shop(
      "INSERT INTO customers (id, email) VALUES (50, 'c50@x.dev'); INSERT INTO orders (id, customer_id) VALUES (50, 50);"
    );
    await db.run("branch", "UPDATE orders SET customer_id = 1 WHERE id = 50");
    await db.merge("branch");
    await db.run("base", "DELETE FROM customers WHERE id = 50");
    await expect(db.undo("base")).rejects.toMatchObject({
      code: "CHANGED_SINCE_MERGE",
      message:
        "undoing the merge would break a rule of the tables, by what was written after it: orders 50 (its customer_id points at a row that is not there)",
    });
    expect(await db.run("base", "SELECT customer_id FROM orders WHERE id = 50")).toEqual([{ customer_id: 1 }]);
  });

  it("changes nothing when something else goes wrong while it undoes a merge, and passes that on", async () => {
    const db = await shop();
    await db.run("branch", "UPDATE customers SET plan = 'pro' WHERE id = 1; UPDATE orders SET total = 0 WHERE id = 1");
    await db.merge("branch");
    await db.run(
      "base",
      `CREATE FUNCTION closed() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE 'the books are closed'; END $$;
        CREATE TRIGGER closed BEFORE INSERT OR UPDATE OR DELETE ON orders FOR EACH ROW EXECUTE FUNCTION closed(); ALTER TABLE orders ENABLE ALWAYS TRIGGER closed`
    );
    await expect(db.undo("base")).rejects.toThrow(/^the books are closed$/);
    expect(await db.run("base", "SELECT plan FROM customers WHERE id = 1")).toEqual([{ plan: "pro" }]);
    await db.run("base", "DROP TRIGGER closed ON orders");
    expect((await db.undo("base")).map(({ table }) => table)).toEqual(["customers", "orders"]);
  });

  it("names the first of many rows that an undo would lose", async () => {
    const db = await shop();
    await db.run("branch", "UPDATE orders SET total = 0");
    await db.merge("branch");
    await db.run("base", "UPDATE orders SET total = 1");
    await expect(db.undo("base")).rejects.toThrow(/orders 1 \(total\), orders 2 \(total\), .*orders 10 \(total\), and 30 more$/);
    await db.run("base", "UPDATE orders SET total = 0 WHERE id > 10");
    await expect(db.undo("base")).rejects.toThrow(/orders 1 \(total\), .*orders 9 \(total\), orders 10 \(total\)$/);
  });

  it("undoes the merge that was asked about, also when another branch was merged after it", async () => {
    const db = await shop();
    const other = await db.sibling();
    const { base, branch } = db.names;
    await db.run("branch", "UPDATE orders SET total = 0 WHERE id = 1");
    await db.merge("branch");
    const [{ mergedAt }] = await db.kept();
    await other.run("branch", "UPDATE orders SET total = 0 WHERE id = 2; UPDATE orders SET status = 'paid' WHERE id = 1");
    await other.merge("branch");
    const last = await db.meta("base");
    expect(last.mergedFrom).toBe(other.names.branch);
    // Not the one of this branch, when it is the other one that is asked about.
    await expect(db.undo("base")).rejects.toMatchObject({
      code: "UNDO_LOST",
      message: expect.stringContaining(`the last merge into ${base} can't be undone any more`),
    });
    const changed = (updated: number): object => ({ deleted: 0, inserted: 0, table: "orders", updated });
    const [first, second] = [
      { from: branch, into: base, mergedAt, tables: [changed(1)] },
      { from: other.names.branch, into: base, mergedAt: last.mergedAt, tables: [changed(2)] },
    ];
    expect(await db.keptOfAll()).toEqual([second, first]);
    expect(await db.undo("base", mergedAt)).toEqual([changed(1)]);
    expect(await db.run("base", "SELECT status, total::int FROM orders WHERE id < 3 ORDER BY id")).toEqual([
      { status: "paid", total: 10 },
      { status: "new", total: 0 },
    ]);
    // Base still has the other one.
    expect(await db.meta("base")).toEqual({ ...last, merges: last.mergedAt });
    expect(await db.keptOfAll()).toEqual([second]);
    await expect(db.undo("base", mergedAt)).rejects.toMatchObject({ code: "UNDO_LOST" });
    expect(await other.undo("base")).toEqual([changed(2)]);
    expect(await db.meta("base")).toEqual({ kind: "base" });
  });

  it("knows the last merge of a branch, for as long as it can be undone", async () => {
    const db = await shop();
    const { base, branch } = db.names;
    const merges = async (users?: string[]): Promise<unknown[]> =>
      (await db.kept(users)).map(({ from, into, tables }) => [from, into, tables.map(({ table }) => table).join(",")]);
    expect(await merges()).toEqual([]);
    await db.run("branch", "UPDATE orders SET total = 0 WHERE id = 1");
    await db.merge("branch");
    expect(await merges()).toEqual([[branch, base, "orders"]]);
    // A fork of the branch has a copy of the start, and was not merged itself.
    expect(await merges(["a_fork"])).toEqual([]);

    await db.run("base", "UPDATE customers SET plan = 'pro' WHERE id = 1; UPDATE orders SET total = 1 WHERE id = 2");
    await db.merge("base");
    expect(await merges()).toEqual([[base, branch, "customers,orders"]]);
    // One that finds nothing to bring leaves it. One that only says who wins takes its place, and can be undone.
    await db.merge("branch");
    expect(await merges()).toEqual([[base, branch, "customers,orders"]]);
    await db.run("branch", "UPDATE orders SET total = 5 WHERE id = 4");
    await db.run("base", "UPDATE orders SET total = 6 WHERE id = 4");
    await db.merge("branch", { take: take("target") });
    expect(await merges()).toEqual([[branch, base, ""]]);

    await db.run("branch", "DELETE FROM orders WHERE id = 3");
    await db.merge("branch");
    const [{ mergedAt }] = await db.kept();
    await db.replaceBase();
    expect(await merges()).toEqual([]);
    await expect(db.undo("base", mergedAt)).rejects.toMatchObject({
      code: "UNDO_LOST",
      message: `${base} was replaced since the merge or got another comment, so that can't be undone any more`,
    });
  });

  it("does not undo a merge when nothing says any more what a later one brought", async () => {
    const db = await shop();
    const other = await db.sibling();
    for (const one of [db, other]) {
      await one.run("branch", "UPDATE orders SET total = 0 WHERE id = 1");
    }
    await db.merge("branch");
    const { mergedAt, mergedFrom } = await db.meta("base");
    // This one finds nothing to write, so the one before it is still the last that did.
    await other.merge("branch");
    expect(await db.meta("base")).toMatchObject({ mergedAt, mergedFrom });
    const kept = await db.keptOfAll();
    expect(kept.map(({ from, tables }) => [from, tables.length])).toEqual([
      [other.names.branch, 0],
      [db.names.branch, 1],
    ]);
    // Bringing base's changes into the branch takes the place of what it kept of that merge.
    await db.run("base", "UPDATE orders SET total = 7 WHERE id = 2");
    await other.merge("base");
    expect((await db.keptOfAll()).map(({ from, into }) => [from, into])).toEqual([[db.names.base, other.names.branch]]);
    await expect(db.undo("base")).rejects.toMatchObject({
      code: "UNDO_LOST",
      message: `a later merge into ${db.names.base} can't be undone any more. Whether it changed the same can't be told, so this one can't be undone either`,
    });
    expect(await db.run("base", "SELECT total::int FROM orders WHERE id < 3 ORDER BY id")).toEqual([{ total: 0 }, { total: 7 }]);
  });

  it("notes the last fifty merges into a database", async () => {
    const db = await shop();
    const times = Array.from({ length: 50 }, (_, day) => new Date(Date.UTC(2026, 0, day + 1)).toISOString());
    await db.admin(`COMMENT ON DATABASE ${db.names.base} IS '${JSON.stringify({ kind: "base", merges: times.join(" ") })}'`);
    await db.run("branch", "UPDATE orders SET total = 0 WHERE id = 1");
    await db.merge("branch");
    const { mergedAt, merges } = await db.meta("base");
    expect(merges?.split(" ")).toEqual([...times.slice(1), mergedAt]);
    expect(await db.keptOfAll()).toHaveLength(1);
    await db.undo("base");
    expect(await db.meta("base")).toEqual({ kind: "base", merges: times.slice(1).join(" ") });
  });

  it("does not undo a merge when a later one of another branch changed the same, until that is undone", async () => {
    const db = await shop(
      "CREATE TABLE lines (line text); INSERT INTO lines VALUES ('one'), ('two'); CREATE TABLE tags (name text PRIMARY KEY);"
    );
    const other = await db.sibling();
    const last = async (one: MergeDatabases): Promise<string> => String((await one.kept())[0]?.mergedAt);
    const read = (which: Which = "base"): Promise<Row[]> =>
      db.run(
        which,
        `SELECT 'order ' || id AS id, total::int::text AS value FROM orders WHERE id IN (1, 5, 6) UNION ALL
          SELECT 'customer ' || id, name FROM customers WHERE id = 3 UNION ALL SELECT 'line', line FROM lines UNION ALL SELECT 'tag', name FROM tags ORDER BY 1, 2`
      );
    const began = await read();
    const same: Array<[both: string, what: string]> = [
      ["UPDATE orders SET total = 20 WHERE id = 1", "orders 1 (total)"],
      ["DELETE FROM orders WHERE id = 5", "orders 5 (deleted)"],
      ["INSERT INTO tags VALUES ('new')", "tags new (added)"],
      ["INSERT INTO lines VALUES ('three')", "lines (three)"],
      ["DELETE FROM lines WHERE line = 'two'", "lines (two)"],
    ];
    for (const [both, what] of same) {
      await db.reset();
      await db.run("branch", `${both}; UPDATE customers SET name = 'Of one' WHERE id = 3`);
      await other.run("branch", `${both}; UPDATE orders SET total = 61 WHERE id = 6`);
      await db.merge("branch");
      const first = await last(db);
      await other.merge("branch");
      const merged = await read();
      await expect(db.undo("base", first), what).rejects.toMatchObject({
        code: "CHANGED_SINCE_MERGE",
        message: `${other.names.branch} was merged after it and changed the same, so undoing this merge would lose that: ${what}. Undo that merge first`,
      });
      expect(await read(), what).toEqual(merged);

      await other.undo("base", await last(other));
      await db.undo("base", first);
      expect(await read(), what).toEqual(began);
      // Both still have it as a change of their own.
      await other.merge("branch");
      expect(await db.merge("branch")).toMatchObject({ conflicts: [], merged: true });
      expect(await read(), what).toEqual(merged);
    }
  });

  it("lists no merge by a Branchkit that did not note yet where it came from, and still undoes it", async () => {
    const db = await shop();
    await db.run("branch", "UPDATE orders SET total = 0 WHERE id = 1");
    await db.merge("branch");
    await db.run("start", "UPDATE branchkit_undo.merge SET record = record - 'source' - 'database'");
    const { merges: _, ...noted } = await db.meta("base");
    await db.admin(`COMMENT ON DATABASE ${db.names.base} IS '${JSON.stringify(noted)}'`);
    expect(await db.kept()).toEqual([]);
    expect(await db.undo("base")).toEqual([{ deleted: 0, inserted: 0, table: "orders", updated: 1 }]);
    expect(await db.meta("base")).toEqual({ kind: "base" });
  });

  describe("when base was replaced since the branch was merged into it", () => {
    const missing = (db: MergeDatabases): string =>
      `${db.names.base} was replaced since ${db.names.branch} was merged into it, so what came over then can be missing there`;
    const asked = (db: MergeDatabases): string =>
      `${db.names.base} was replaced since ${db.names.branch} was merged into it, so it can be older: what it changed or lacks is a conflict`;
    const LOG = "CREATE TABLE lines (line text); INSERT INTO lines VALUES ('one'), ('two');";
    const mine = (db: MergeDatabases): Promise<Row[]> =>
      db.run("branch", "SELECT id, name, plan FROM customers WHERE id IN (2, 3, 11) ORDER BY id");

    /** A shop with work of the branch that base got, and lost again. */
    async function replaced(): Promise<MergeDatabases> {
      const db = await shop(LOG);
      await db.run(
        "branch",
        `INSERT INTO customers (email, name) VALUES ('mine@x.dev', 'Mine'); UPDATE customers SET name = 'My edit' WHERE id = 2;
          DELETE FROM orders WHERE id = 7; INSERT INTO lines VALUES ('mine')`
      );
      await db.merge("branch");
      await db.replaceBase();
      return db;
    }

    it("does not take the work of the branch away again without asking", async () => {
      const db = await replaced();
      await db.run("branch", "UPDATE customers SET plan = 'pro' WHERE id = 3");
      await db.run("base", "UPDATE customers SET name = 'Renamed' WHERE id = 3; INSERT INTO products (name) VALUES ('New in base')");
      const before = await mine(db);
      const { conflicts, merged, warnings } = await db.merge("base");
      expect({ merged, warnings }).toEqual({ merged: false, warnings: [asked(db)] });
      expect(conflicts).toMatchObject([
        { key: ["2"], kind: "replaced-changed", values: [{ column: "name", source: "Customer 2", start: "My edit", target: "My edit" }] },
        { key: ["3"], kind: "both-changed", values: [{ column: "name", source: "Renamed", start: "Customer 3", target: "Customer 3" }] },
        { key: ["11"], kind: "replaced-deleted", values: [] },
        { key: ["(mine)"], kind: "replaced-deleted", oneSided: true },
      ]);
      expect(await mine(db)).toEqual(before);

      // The order that the branch deleted is back in base, and stays there.
      expect(await db.merge("base", { take: take("target") })).toMatchObject({
        merged: true,
        stayed: [{ key: ["7"], table: "orders" }],
        tables: [{ deleted: 0, inserted: 1, table: "products", updated: 0 }],
      });
      expect(await mine(db)).toEqual(before);

      // Now it is the branch that has something new, and base's next edits are edits like any other.
      expect(await db.merge("branch")).toMatchObject({
        conflicts: [],
        tables: [
          { deleted: 0, inserted: 1, table: "customers", updated: 2 },
          { inserted: 1, table: "lines" },
        ],
        warnings: [],
      });
      await db.run("base", "UPDATE customers SET plan = 'team' WHERE id = 2; DELETE FROM customers WHERE id = 11");
      expect(await db.merge("base")).toMatchObject({ conflicts: [], tables: [{ deleted: 1, updated: 1 }], warnings: [] });
    });

    it("follows base when that is what one asks for", async () => {
      const db = await replaced();
      await db.run("branch", "UPDATE customers SET plan = 'pro' WHERE id = 2");
      expect(await db.merge("base", { take: take("source") })).toMatchObject({ merged: true });
      expect(await mine(db)).toEqual([
        { id: 2, name: "Customer 2", plan: "pro" },
        { id: 3, name: "Customer 3", plan: "free" },
      ]);
      expect(await db.run("branch", "SELECT line FROM lines ORDER BY line")).toEqual([{ line: "mine" }, { line: "one" }, { line: "two" }]);
    });

    it("keeps asking after another merge into base, and after an undo", async () => {
      const db = await replaced();
      await db.run("branch", "UPDATE customers SET plan = 'pro' WHERE id = 3");
      expect(await db.merge("branch")).toMatchObject({ conflicts: [], tables: [{ updated: 1 }], warnings: [missing(db)] });
      expect((await db.plan("base")).conflicts).toHaveLength(3);
      await db.merge("base", { take: take("target") });
      await db.undo("branch");
      expect((await db.plan("base")).conflicts).toHaveLength(3);
      // Of a table that was left alone, nothing was settled.
      await db.merge("base", { skip: ["customers"], take: take("target") });
      expect((await db.plan("base")).conflicts).toMatchObject([{ key: ["2"] }, { key: ["11"] }]);
    });

    it("asks only about the tables that the branch brought something to", async () => {
      const db = await shop();
      await db.run(
        "branch",
        "INSERT INTO customers (email) VALUES ('mine@x.dev'); UPDATE orders SET total = 0 WHERE id = 1; UPDATE products SET price = 7 WHERE name = 'P7'"
      );
      await db.run("base", "INSERT INTO customers (email) VALUES ('other@x.dev')");
      // All that it changed in customers stays behind.
      expect(await db.merge("branch")).toMatchObject({ stayed: [{ key: ["11"], table: "customers" }], tables: [{ table: "orders" }] });
      await db.replaceBase();
      await db.run("base", "UPDATE customers SET name = 'Renamed' WHERE id = 2; UPDATE products SET price = 99 WHERE name = 'P1'");
      const { conflicts, tables, warnings } = await db.plan("base");
      expect(conflicts).toMatchObject([{ key: ["1"], kind: "replaced-changed", table: "orders" }]);
      expect(tables.map(({ table, updated }) => `${table} ${updated}`)).toEqual(["customers 1", "products 1"]);
      expect(warnings).toEqual([asked(db)]);
      expect(await db.plan("base", { skip: ["orders"] })).toMatchObject({ conflicts: [], warnings: [] });
    });

    it("does not ask when base never got anything from the branch, or has it all", async () => {
      const db = await shop(LOG);
      await db.run("branch", "UPDATE customers SET plan = 'pro' WHERE id = 3");
      await db.replaceBase();
      await db.run("base", "UPDATE customers SET name = 'Renamed' WHERE id = 2; DELETE FROM orders WHERE id = 7");
      expect(await db.merge("base")).toMatchObject({ conflicts: [], tables: [{ updated: 1 }, { deleted: 1 }], warnings: [] });

      await db.merge("branch");
      await db.replaceBase();
      await db.run(
        "base",
        "UPDATE customers SET name = 'Renamed' WHERE id = 2; UPDATE customers SET plan = 'pro' WHERE id = 3; DELETE FROM orders WHERE id = 7"
      );
      expect(await db.merge("base")).toMatchObject({ conflicts: [], tables: [], warnings: [] });
      await db.run("base", "UPDATE customers SET name = 'Renamed again' WHERE id = 2");
      expect(await db.merge("base")).toMatchObject({ conflicts: [], tables: [{ updated: 1 }], warnings: [] });
    });

    it("does not know a number again that the new base gave to another row", async () => {
      const db = await shop();
      await db.run(
        "branch",
        "INSERT INTO customers (email, name) VALUES ('mine@x.dev', 'Mine'); UPDATE customers SET name = 'a' WHERE id = 1"
      );
      await db.run("base", "UPDATE customers SET name = 'b' WHERE id = 1");
      // It is refused, but number 11 is set apart for it in base.
      expect(await db.merge("branch")).toMatchObject({ merged: false });
      await db.replaceBase();
      await db.run("base", "INSERT INTO customers (email, name) VALUES ('other@x.dev', 'Of base')");
      expect(await db.merge("branch")).toMatchObject({ conflicts: [], stayed: [{ key: ["11"], table: "customers" }] });
    });

    it("does not know the number of a row that the new base never had", async () => {
      const db = await replaced();
      await db.merge("base", { take: take("target") });
      await db.run("base", "INSERT INTO customers (email, name) VALUES ('other@x.dev', 'Of base')");
      expect(await db.merge("branch")).toMatchObject({ conflicts: [], stayed: [{ key: ["11"], table: "customers" }] });
    });
  });

  it("does not take two new rows that look the same for one, when something else belongs to them", async () => {
    const db = await shop(`CREATE TABLE chats (id serial PRIMARY KEY, customer_id int);
      CREATE TABLE messages (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), chat_id int REFERENCES chats, body text);`);
    await db.run(
      "branch",
      "INSERT INTO chats (customer_id) VALUES (1), (2); INSERT INTO messages (chat_id, body) VALUES (1, 'of the branch')"
    );
    await db.run("base", "INSERT INTO chats (customer_id) VALUES (1), (2); INSERT INTO messages (chat_id, body) VALUES (1, 'of base')");
    for (let time = 0; time < 2; time++) {
      const { conflicts, stayed } = await db.merge("branch");
      expect(conflicts).toEqual([]);
      expect(stayed.map(({ key, reason, table }) => [table, key[0].slice(0, 36).length === 36 ? "a uuid" : key[0], reason])).toEqual([
        ["chats", "1", "its number is taken"],
        ["messages", "a uuid", "it points at chats"],
      ]);
      expect(await db.run("base", "SELECT chat_id, body FROM messages")).toEqual([{ body: "of base", chat_id: 1 }]);
    }
  });

  it("takes a counted column that is a foreign key for that, not for the number of the row", async () => {
    const db = await shop(`CREATE TABLE tags (id serial PRIMARY KEY, name text); INSERT INTO tags (name) VALUES ('a'), ('b'), ('c');
      CREATE TABLE order_tags (order_id serial REFERENCES orders, tag_id serial REFERENCES tags, PRIMARY KEY (order_id, tag_id));
      INSERT INTO order_tags VALUES (1, 1); SELECT setval('order_tags_order_id_seq', 9);`);
    await db.run("branch", "INSERT INTO order_tags VALUES (2, 1)");
    await db.run("base", "INSERT INTO order_tags VALUES (2, 2)");
    expect(await db.merge("branch")).toMatchObject({ stayed: [], tables: [{ inserted: 1, table: "order_tags" }] });
  });

  it("knows a number whose type is a domain", async () => {
    const db = await shop(`CREATE DOMAIN number AS bigint; CREATE SEQUENCE tickets_id_seq;
      CREATE TABLE tickets (id number PRIMARY KEY DEFAULT nextval('tickets_id_seq'), title text);`);
    await db.run("branch", "INSERT INTO tickets (title) VALUES ('of the branch')");
    await db.run("base", "INSERT INTO tickets (title) VALUES ('of base')");
    expect(await db.merge("branch")).toMatchObject({ conflicts: [], stayed: [{ key: ["1"], table: "tickets" }], tables: [] });
  });

  it("lets a row that pointed at nothing already change in another column", async () => {
    const db =
      await shop(`CREATE TABLE visits (id int PRIMARY KEY, customer_id int, note text); INSERT INTO visits VALUES (1, 77), (2, 1), (3, 77);
      ALTER TABLE visits ADD FOREIGN KEY (customer_id) REFERENCES customers NOT VALID;`);
    const unchecked = (sql: string): string => `SET session_replication_role = replica; ${sql}`;
    await db.run("branch", unchecked("UPDATE visits SET note = 'x' WHERE id = 1; UPDATE visits SET customer_id = 78 WHERE id = 2"));
    expect(await db.merge("branch", { take: take("target") })).toMatchObject({
      conflicts: [{ key: ["2"], kind: "missing-parent" }],
      merged: true,
      tables: [{ table: "visits", updated: 1 }],
    });
    expect(await db.run("base", "SELECT note FROM visits ORDER BY id")).toEqual([{ note: "x" }, { note: null }, { note: null }]);
  });

  it("finds a key that is empty in part, which MATCH FULL does not allow", async () => {
    const db = await shop(`CREATE TABLE seats (hall int, seat int, PRIMARY KEY (hall, seat)); INSERT INTO seats VALUES (1, 1), (1, 2);
      CREATE TABLE bookings (id int PRIMARY KEY, hall int, seat int, FOREIGN KEY (hall, seat) REFERENCES seats MATCH FULL); INSERT INTO bookings VALUES (1, 1, 1);`);
    await db.run("branch", "UPDATE bookings SET hall = NULL, seat = NULL");
    await db.run("base", "UPDATE bookings SET seat = 2");
    const { conflicts, merged } = await db.merge("branch", { take: take("target") });
    expect({ kinds: conflicts.map(({ kind }) => kind), merged }).toEqual({ kinds: ["both-changed", "missing-parent"], merged: true });
    expect(await db.run("base", "SELECT hall, seat FROM bookings")).toEqual([{ hall: 1, seat: 2 }]);
  });

  it("tells rows apart by a rule that says NULLS NOT DISTINCT about a column that is never empty", async (context) => {
    const [{ version }] = await admin("SELECT current_setting('server_version_num')::int AS version");
    if (Number(version) < 150_000) {
      context.skip();
    }
    const db = await shop(
      "CREATE TABLE seats (email text NOT NULL, n int); CREATE UNIQUE INDEX ON seats (email) NULLS NOT DISTINCT; INSERT INTO seats VALUES ('a', 1), ('b', 1);"
    );
    await db.run("branch", "UPDATE seats SET n = 2 WHERE email = 'a'; INSERT INTO seats VALUES ('c', 3)");
    expect((await db.merge("branch")).tables).toEqual([{ deleted: 0, inserted: 1, table: "seats", updated: 1 }]);
  });

  it("finds a second row without a value where only one may be without it", async (context) => {
    const db = await shop();
    const [{ version }] = await db.admin("SELECT current_setting('server_version_num')::int AS version");
    if (Number(version) < 150_000) {
      context.skip();
    }
    await db.run("all", "CREATE TABLE roles (id uuid PRIMARY KEY, team int, name text, UNIQUE NULLS NOT DISTINCT (team, name) DEFERRABLE)");
    await db.run("branch", `INSERT INTO roles VALUES ('${"1".repeat(32)}', NULL, 'admin')`);
    await db.run("base", `INSERT INTO roles VALUES ('${"2".repeat(32)}', NULL, 'admin')`);
    expect(await db.plan("branch")).toMatchObject({ conflicts: [{ because: { columns: ["team", "name"] }, kind: "duplicate" }] });
  });

  it("writes a hundred thousand rows, or leaves them behind", { timeout: 60_000 }, async () => {
    const db = await shop(
      "CREATE TABLE logs (id serial PRIMARY KEY, code text UNIQUE, seen boolean); INSERT INTO logs (code) SELECT 'l' || g FROM generate_series(1, 30000) g;"
    );
    const add = (who: string): string => `INSERT INTO logs (code) SELECT '${who}' || g FROM generate_series(1, 130000) g`;
    await db.run("branch", `UPDATE logs SET seen = true; ${add("branch")}`);
    expect((await db.merge("branch")).tables).toEqual([{ deleted: 0, inserted: 130_000, table: "logs", updated: 30_000 }]);
    await db.run("base", add("base"));
    await db.run("branch", add("again"));
    expect((await db.plan("base")).stayed).toHaveLength(130_000);
  });

  it("names the first of a hundred thousand rows that an undo would lose", { timeout: 60_000 }, async () => {
    const db = await shop("CREATE TABLE logs (id int PRIMARY KEY, code text);");
    await db.run("branch", "INSERT INTO logs SELECT g, 'branch' FROM generate_series(1, 130000) g");
    await db.merge("branch");
    await db.run("base", "UPDATE logs SET code = 'later'");
    await expect(db.undo("base")).rejects.toMatchObject({
      code: "CHANGED_SINCE_MERGE",
      message: expect.stringMatching(/logs 1 \(code\), .*, and 129990 more$/),
    });
  });

  // Far more time than it takes, unless each row is compared with all others: then it is a minute on Postgres 13.
  it("leaves a hundred thousand rows behind that can't come over next to others", { timeout: 30_000 }, async () => {
    const db = await shop("CREATE TABLE logs (id int PRIMARY KEY, code int UNIQUE);");
    await db.run("base", "INSERT INTO logs SELECT g, g FROM generate_series(1, 130000) g");
    await db.run("branch", "INSERT INTO logs SELECT 130000 + g, g FROM generate_series(1, 130000) g");
    expect((await db.plan("branch", { take: () => "target" })).stayed).toHaveLength(130_000);
  });

  it("brings a hundred thousand rows over after a merge that was killed when the counter had moved", { timeout: 60_000 }, async () => {
    const db = await shop("CREATE TABLE logs (id serial PRIMARY KEY, code text);");
    await db.run("branch", "INSERT INTO logs (code) SELECT 'branch' FROM generate_series(1, 130000)");
    expect(await killedAt(SETTLES, 2, () => db.merge("branch"))).toBe(true);
    expect(await db.plan("branch")).toMatchObject({ stayed: [], tables: [{ inserted: 130_000 }] });
  });

  it("does not wake up an event trigger with its own work", async () => {
    const db = await shop(`CREATE TABLE changes (tag text); CREATE FUNCTION log_change() RETURNS event_trigger LANGUAGE plpgsql AS
      $$ BEGIN INSERT INTO public.changes VALUES (tg_tag); END $$; CREATE EVENT TRIGGER log_change ON ddl_command_end EXECUTE FUNCTION log_change();`);
    await db.run("branch", "UPDATE orders SET total = 0 WHERE id = 1");
    expect(await db.merge("branch")).toMatchObject({ merged: true, tables: [{ table: "orders" }] });
    await db.undo("base");
    for (const which of ["base", "branch", "start"] as const) {
      expect(await db.run(which, "SELECT * FROM changes"), which).toEqual([]);
    }
  });

  describe("what it can't do", () => {
    it("stops at a table with a trigger that always fires, unless that is skipped", async () => {
      const db = await shop(`
        CREATE FUNCTION nothing() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RETURN NEW; END $$;
        CREATE TRIGGER always AFTER INSERT ON orders FOR EACH ROW EXECUTE FUNCTION nothing();
        ALTER TABLE orders ENABLE ALWAYS TRIGGER always;`);
      await db.run("branch", "UPDATE customers SET plan = 'pro' WHERE id = 1");
      expect((await db.merge("branch")).merged).toBe(true);
      await db.run("branch", "UPDATE orders SET total = 0 WHERE id = 1; UPDATE customers SET plan = 'max' WHERE id = 1");
      await expect(db.merge("branch")).rejects.toThrow(
        "orders has changes, but it has a trigger that always fires, so they can't be merged. --skip orders leaves it alone"
      );
      expect((await db.merge("branch", { skip: ["orders"] })).tables).toEqual([
        { deleted: 0, inserted: 0, table: "customers", updated: 1 },
      ]);
      // What was skipped is still a change.
      await db.run("all", "ALTER TABLE orders DISABLE TRIGGER always");
      expect((await db.merge("branch")).tables).toEqual([{ deleted: 0, inserted: 0, table: "orders", updated: 1 }]);
    });

    it("stops at a foreign key of a single partition, which it would not check", async () => {
      const schema = `CREATE TABLE events (id int, at int, customer_id int, PRIMARY KEY (id, at)) PARTITION BY RANGE (at);
        CREATE TABLE events_1 PARTITION OF events FOR VALUES FROM (0) TO (10); CREATE TABLE marks (event_id int, at int);`;
      const db = await shop(`${schema} ALTER TABLE events_1 ADD FOREIGN KEY (customer_id) REFERENCES customers;`);
      await db.run("branch", "INSERT INTO events VALUES (1, 1, 10)");
      await db.run("base", "DELETE FROM customers WHERE id = 10");
      const says = (table: string): string =>
        `${table} has changes, but it has a foreign key from or to a single partition, so they can't be merged`;
      await expect(db.plan("branch")).rejects.toThrow(says("events"));
      await expect(db.plan("base")).rejects.toThrow(says("customers"));

      const other = await shop(`${schema} ALTER TABLE marks ADD FOREIGN KEY (event_id, at) REFERENCES events_1;`);
      await other.run("branch", "INSERT INTO events VALUES (1, 1, 10); INSERT INTO marks VALUES (1, 1)");
      await expect(other.plan("branch", { skip: ["events"] })).rejects.toThrow(says("marks"));
    });

    it("stops at a trigger of a single partition and at a rule, when they always fire", async () => {
      const db = await shop(`CREATE TABLE events (id int, at int, PRIMARY KEY (id, at)) PARTITION BY RANGE (at);
        CREATE TABLE events_1 PARTITION OF events FOR VALUES FROM (0) TO (100); CREATE TABLE notes (id int PRIMARY KEY);
        CREATE FUNCTION noop() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RETURN NEW; END $$;
        CREATE TRIGGER always BEFORE INSERT ON events_1 FOR EACH ROW EXECUTE FUNCTION noop(); ALTER TABLE events_1 ENABLE ALWAYS TRIGGER always;
        CREATE RULE also AS ON DELETE TO notes DO ALSO NOTIFY notes; ALTER TABLE notes ENABLE ALWAYS RULE also;`);
      await db.run("branch", "INSERT INTO events VALUES (1, 1)");
      await expect(db.plan("branch")).rejects.toMatchObject({
        code: "TABLE_NOT_MERGEABLE",
        message: expect.stringContaining("events has changes, but it has a trigger that always fires"),
      });
      await db.run("branch", "DELETE FROM events; INSERT INTO notes VALUES (1)");
      await expect(db.plan("branch")).rejects.toMatchObject({
        code: "TABLE_NOT_MERGEABLE",
        message: expect.stringContaining("notes has changes, but it has a rule that always fires"),
      });
    });

    it("stops when the tables change while somebody thinks about the plan", async () => {
      const db = await shop();
      await db.run("branch", "UPDATE orders SET total = 0 WHERE id = 1");
      const alter = "ALTER TABLE orders ADD COLUMN phone text; UPDATE orders SET phone = '06'";
      await expect(db.merge("branch", { meanwhile: () => db.run("base", alter) })).rejects.toThrow(
        /the tables of .*_base changed just now/
      );
      expect(await db.run("base", "SELECT total::int, phone FROM orders WHERE id = 1")).toEqual([{ phone: "06", total: 10 }]);
      await db.run("base", "ALTER TABLE orders DROP COLUMN phone");
      const refer = "ALTER TABLE products ADD COLUMN order_id int REFERENCES orders; ALTER TABLE products DROP COLUMN order_id";
      expect((await db.merge("branch", { meanwhile: () => db.run("base", refer) })).merged).toBe(true);
      await db.run("branch", "UPDATE orders SET total = 1 WHERE id = 1");
      await expect(db.merge("branch", { meanwhile: () => db.run("base", "DROP TABLE orders") })).rejects.toThrow(
        'relation "public.orders" does not exist'
      );
    });

    it("stops when a table is made while it looks at what is there", async () => {
      const db = await shop();
      const create = "CREATE TABLE extra (id int PRIMARY KEY)";
      await db.run("base", create);
      const app = await db.connect("branch");
      await app.query(`BEGIN; LOCK TABLE products IN ACCESS EXCLUSIVE MODE; ${create}`);
      const refused = expect(db.plan("branch")).rejects.toMatchObject({
        code: "CHANGED_MEANWHILE",
        message: expect.stringContaining("tables were created or dropped just now. Try again"),
      });
      await waiting(db, "branch");
      await app.query("COMMIT");
      await refused;
      await app.end();
    });

    it("checks its own work, as nothing else does while it writes", async () => {
      const db = await shop();
      const target = await db.connect("base");
      try {
        await keepQuiet(target);
        const catalog = await readCatalog(target);
        const change = changeOf(findTable(catalog, "orders"), 0);
        const { added, gone, table } = change;
        await createRows(target, table, [gone, added]);
        await target.query(`ALTER TABLE ${gone} ADD COLUMN ${NUMBER} serial; ALTER TABLE ${added} ADD COLUMN ${NUMBER} serial`);
        const check = { catalog, changes: new Map([[table.name, change]]), target };

        await target.query(`INSERT INTO ${gone} (id, customer_id) VALUES (1, 2), (999, 1)`);
        await expect(writeRows(target, change)).rejects.toThrow(
          "orders: took out 1 rows and put in 0, instead of 2 and 0. Nothing was changed"
        );
        await target.query(`TRUNCATE ${gone}; INSERT INTO ${added} (id, customer_id) VALUES (999, 1)`);
        await target.query(
          "BEGIN; CREATE RULE nowhere AS ON INSERT TO orders DO INSTEAD NOTHING; ALTER TABLE orders ENABLE ALWAYS RULE nowhere"
        );
        await expect(writeRows(target, change)).rejects.toThrow("orders: took out 0 rows and put in 0, instead of 0 and 1.");
        await target.query("ROLLBACK");
        await writeRows(target, change);
        await assertReferences(check);
        await target.query("DELETE FROM customers WHERE id = 1");
        await expect(assertReferences(check)).rejects.toMatchObject({
          code: "MERGE_FAILED",
          message: expect.stringContaining("the merge would leave 1 rows that point at nothing. Nothing was changed"),
        });
      } finally {
        await target.end();
      }
    });

    it("passes on an error that it has no words for", async () => {
      const db = await shop();
      await db.run("start", "CREATE INDEX ON orders ((100 / (total - 5)))");
      await db.run("branch", "UPDATE orders SET total = 5 WHERE id = 1");
      await expect(db.merge("branch")).rejects.toThrow(/^division by zero$/);
      expect(await db.run("base", "SELECT total::int FROM orders WHERE id = 1")).toEqual([{ total: 10 }]);
      const bug = new TypeError("a mistake");
      expect(() =>
        known(["orders"], () => {
          throw bug;
        })
      ).toThrow(bug);
    });

    it("says so when it wrote the changes, but not what the next merge needs to know", async () => {
      const db = await shop();
      await db.run("branch", "UPDATE orders SET total = 0 WHERE id = 1");
      const other = await connect(server.url, "postgres");
      const meanwhile = async (): Promise<void> => {
        await other.query(`BEGIN; COMMENT ON DATABASE ${db.names.branch} IS '{"start": "s"}'`);
      };
      await expect(db.merge("branch", { meanwhile })).rejects.toMatchObject({
        code: "MERGE_NOT_NOTED",
        message: expect.stringMatching(/_base has the changes, but .* Merge once more/),
      });
      await other.end();
      expect(await db.run("base", "SELECT total::int FROM orders WHERE id = 1")).toEqual([{ total: 0 }]);
      expect(await db.merge("branch")).toMatchObject({ conflicts: [], merged: true, tables: [] });
      expect(await db.run("start", "SELECT total::int FROM orders WHERE id = 1")).toEqual([{ total: 0 }]);
    });

    it("names the rows when the data the branch began with can't take a change over", async () => {
      const db =
        await shop(`CREATE TABLE carts (id int PRIMARY KEY, order_id int REFERENCES orders, name text, ordered boolean DEFAULT false,
        CONSTRAINT both_set CHECK (ordered = (order_id IS NOT NULL))); INSERT INTO carts VALUES (1), (2);`);
      await db.run(
        "branch",
        "INSERT INTO orders (customer_id) VALUES (1); UPDATE carts SET order_id = 41, ordered = true WHERE id = 1; UPDATE carts SET name = 'x' WHERE id = 2"
      );
      await db.run("base", "INSERT INTO orders (customer_id) VALUES (2); UPDATE carts SET order_id = 1, ordered = true WHERE id = 1");
      await expect(db.merge("branch", { take: take("target") })).rejects.toMatchObject({
        code: "BREAKS_RULE",
        message: expect.stringMatching(/carts .*both_set.* --skip carts leaves the table alone/),
      });
    });

    it("sees that a value of an enum got another name, which changes rows without saying so in them", async () => {
      const db = await shop(`
        CREATE TYPE size AS ENUM ('small', 'big'); CREATE DOMAIN fit AS size;
        CREATE TABLE shirts (id serial PRIMARY KEY, size size, also size[], fit fit);
        INSERT INTO shirts (size, also, fit) VALUES ('small', '{big}', 'small');`);
      const rename = "ALTER TYPE size RENAME VALUE 'small' TO 's'";
      await db.run("branch", rename);
      await expect(db.plan("branch")).rejects.toMatchObject({
        code: "TABLES_DIFFER",
        message: expect.stringContaining("shirts.size is public.size (big, small) in"),
      });
      await db.run("base", rename);
      const why = "the tables changed since .* began, in a way that no migration tells";
      await expect(db.plan("branch")).rejects.toThrow(new RegExp(`${why}.*shirts.size .*; shirts.also .*; shirts.fit `));
      await db.run("start", rename);
      expect((await db.plan("branch")).tables).toEqual([]);
    });

    it("does not match the rows of tables with another key, or undo a merge in tables that changed", async () => {
      const db = await shop();
      await db.run("branch", "UPDATE products SET price = 0");
      await db.merge("branch");
      await db.run("base", "ALTER TABLE products ADD COLUMN stock int");
      await expect(db.undo("base")).rejects.toMatchObject({
        code: "TABLES_DIFFER",
        message: expect.stringContaining("so it can't be undone: products.stock is only in"),
      });
      await db.run("branch", "ALTER TABLE products ADD COLUMN stock int, DROP CONSTRAINT products_pkey, ADD PRIMARY KEY (id, name)");
      await expect(db.plan("branch")).rejects.toThrow(
        `the key of products is (id) in ${db.names.base}, and (id, name) in ${db.names.branch}`
      );
    });

    it("needs a superuser, or a role with a grant from one", async () => {
      const role = `merge_plain_${process.pid}`;
      const url = new URL(server.url);
      url.username = role;
      url.password = "plain";
      const db = await shop();
      await db.admin(`CREATE ROLE ${role} LOGIN CREATEDB PASSWORD 'plain'`);
      const [{ version }] = await db.admin("SELECT current_setting('server_version_num')::int AS version");
      const refusal = cantMerge(role, version as number);
      let own: MergeDatabases | null = null;
      try {
        await expect(assertCanMerge(url.toString(), db.names.base)).rejects.toMatchObject({ code: "MISSING_RIGHTS", message: refusal });
        await assertCanMerge(server.url, db.names.base);
        if ((version as number) < 150_000) {
          return;
        }
        await db.admin(`GRANT SET ON PARAMETER session_replication_role TO ${role}`);
        await expect(assertCanMerge(url.toString(), db.names.base)).rejects.toThrow(refusal);
        await db.admin(refusal.slice(refusal.indexOf("GRANT")));
        own = await MergeDatabases.create(url.toString(), `plain_${process.pid}`, SHOP);
        const orders = "SELECT id, total::int FROM orders ORDER BY id";
        const before = await own.run("base", orders);
        await own.run("branch", "UPDATE orders SET total = 0 WHERE id = 1; DELETE FROM customers WHERE id = 10");
        await own.run("base", "INSERT INTO customers (email) VALUES ('base@x.dev')");
        expect(await own.merge("base")).toMatchObject({ merged: true, tables: [{ inserted: 1 }] });
        expect(await own.merge("branch")).toMatchObject({ merged: true, stayed: [] });
        await own.undo("base");
        expect(await own.run("base", orders)).toEqual(before);
      } finally {
        await own?.drop();
        await db.admin(`DROP OWNED BY ${role}`);
        await db.admin(`DROP ROLE ${role}`);
      }
    });

    it("names what to grant, where Postgres can", () => {
      expect(cantMerge('"My role"', 150_000)).toBe(
        'a merge writes with triggers and foreign keys switched off, which "My role" may not do. Let a superuser run: GRANT SET ON PARAMETER session_replication_role, deadlock_timeout TO "My role"'
      );
      expect(cantMerge("me", 140_000)).toBe(
        "a merge writes with triggers and foreign keys switched off, which only a superuser may do before Postgres 15"
      );
    });

    it("leaves a rule that only Postgres can check to Postgres, and says what broke it", async () => {
      const db = await shop("CREATE UNIQUE INDEX one_open ON orders (customer_id) WHERE status = 'open';");
      await db.run("branch", "UPDATE orders SET status = 'open' WHERE id = 1");
      await db.run("base", "UPDATE orders SET status = 'open' WHERE id = 11");
      await expect(db.merge("branch")).rejects.toThrow(
        /the merged rows of orders would break one_open in merge_\w+_base, so nothing was changed. Key \(customer_id\)=\(2\) already exists. Change one/
      );
      expect(await db.run("base", "SELECT id FROM orders WHERE status = 'open'")).toEqual([{ id: 11 }]);
      await db.run("base", "UPDATE orders SET status = 'paid' WHERE id = 11");
      expect((await db.merge("branch")).tables).toEqual([{ deleted: 0, inserted: 0, table: "orders", updated: 1 }]);

      // For an exclusion constraint it says which rows, too.
      const rooms = await shop("CREATE TABLE stays (id int PRIMARY KEY, days int4range, EXCLUDE USING gist (days WITH &&));");
      await rooms.run("branch", "INSERT INTO stays VALUES (1, '[1,5)')");
      await rooms.run("base", "INSERT INTO stays VALUES (2, '[4,9)')");
      await expect(rooms.merge("branch")).rejects.toThrow(
        /the merged rows of stays would break stays_days_excl in \w+, so nothing was changed. Key \(days\)=\(\[1,5\)\) conflicts with existing key .* Change/
      );

      // Rules that only one of the two has: no migration says so.
      for (const computed of ["", "ALTER TABLE orders ADD open boolean GENERATED ALWAYS AS (status = 'open') STORED;"]) {
        const other = await shop(computed);
        await other.run("branch", "UPDATE orders SET status = NULL WHERE id = 2");
        await other.run("base", "ALTER TABLE orders ALTER status SET NOT NULL");
        await expect(other.merge("branch")).rejects.toThrow(
          /the merged rows of orders would break the rule that status is not empty in \w+, so nothing was changed. Change one/
        );
      }
    });

    it("stops at rows that fit none of the partitions", async () => {
      const db = await shop(`CREATE TABLE days (day date PRIMARY KEY) PARTITION BY RANGE (day);
        CREATE TABLE days_a PARTITION OF days FOR VALUES FROM ('2026-01-01') TO ('2026-07-01');`);
      await db.run(
        "branch",
        "CREATE TABLE days_b PARTITION OF days FOR VALUES FROM ('2026-07-01') TO ('2027-01-01'); INSERT INTO days VALUES ('2026-08-01')"
      );
      await expect(db.merge("branch")).rejects.toThrow("the merged rows of days would break the ranges of its partitions in");
    });

    it("compares the rows of a key WITHOUT OVERLAPS whole, and leaves foreign keys over a period alone", async (context) => {
      const [{ version }] = await admin("SELECT current_setting('server_version_num')::int AS version");
      if (Number(version) < 180_000) {
        context.skip();
      }
      const db = await shop(`CREATE EXTENSION btree_gist;
        CREATE TABLE stays (room int, during daterange, guest text, PRIMARY KEY (room, during WITHOUT OVERLAPS));
        INSERT INTO stays VALUES (1, '[2026-01-01,2026-01-10)', 'Ann'), (2, '[2026-01-01,2026-01-10)', 'Bo');`);
      await db.run(
        "branch",
        "UPDATE stays SET during = '[2026-01-02,2026-01-08)' WHERE room = 1; INSERT INTO stays VALUES (1, '[2026-01-08,2026-01-09)', 'Cy')"
      );
      expect((await db.merge("branch")).tables).toEqual([{ deleted: 1, inserted: 2, table: "stays", updated: 0 }]);
      await db.run(
        "all",
        "CREATE TABLE meals (id uuid PRIMARY KEY, room int, during daterange, FOREIGN KEY (room, PERIOD during) REFERENCES stays)"
      );
      await db.run("branch", "UPDATE stays SET guest = 'Di' WHERE room = 2");
      await expect(db.merge("branch")).rejects.toThrow("stays has changes, but it has a foreign key over a period");
    });

    it("does not ask for what a foreign key that is NOT ENFORCED points at", async (context) => {
      const [{ version }] = await admin("SELECT current_setting('server_version_num')::int AS version");
      if (Number(version) < 180_000) {
        context.skip();
      }
      const db = await shop("CREATE TABLE visits (id serial PRIMARY KEY, customer_id int REFERENCES customers NOT ENFORCED);");
      await db.run("branch", "INSERT INTO visits (customer_id) VALUES (99)");
      expect(await db.merge("branch")).toMatchObject({ conflicts: [], merged: true, tables: [{ inserted: 1, table: "visits" }] });
      // What it points at is followed as before: number 11 is another customer in base.
      await db.run("branch", "INSERT INTO customers (email) VALUES ('branch@x.dev'); INSERT INTO visits (customer_id) VALUES (11)");
      await db.run("base", "INSERT INTO customers (email) VALUES ('base@x.dev')");
      expect((await db.merge("branch")).stayed).toMatchObject([
        { key: ["11"], table: "customers" },
        { key: ["2"], table: "visits" },
      ]);
    });

    it("stops at a key WITHOUT OVERLAPS that is deferrable, which nothing checks while it writes", async (context) => {
      const [{ version }] = await admin("SELECT current_setting('server_version_num')::int AS version");
      if (Number(version) < 180_000) {
        context.skip();
      }
      const db = await shop(`CREATE EXTENSION btree_gist;
        CREATE TABLE stays (room int, during daterange, PRIMARY KEY (room, during WITHOUT OVERLAPS) DEFERRABLE);
        CREATE TABLE places (id int PRIMARY KEY DEFERRABLE, name text);`);
      await db.run("branch", "INSERT INTO places VALUES (1, 'one')");
      expect((await db.merge("branch")).tables).toMatchObject([{ inserted: 1, table: "places" }]);
      await db.run("branch", "INSERT INTO stays VALUES (1, '[2026-01-01,2026-01-10)')");
      await db.run("base", "INSERT INTO stays VALUES (1, '[2026-01-05,2026-01-12)')");
      await expect(db.merge("branch")).rejects.toThrow("stays has changes, but it has an exclusion constraint that is deferrable");
    });

    it("refuses a change that needs a row that stays behind to make sense", async () => {
      const db = await shop(`
        CREATE TABLE profiles (id serial PRIMARY KEY, customer_id int UNIQUE REFERENCES customers);
        INSERT INTO profiles (customer_id) VALUES (1), (2);
        CREATE TABLE visits (id serial, day date, customer_id int REFERENCES customers, PRIMARY KEY (day, id));
        INSERT INTO visits (day, customer_id) VALUES ('2030-01-01', 1);`);
      await db.run("branch", "INSERT INTO customers (email) VALUES ('branch@x.dev')");
      await db.run("base", "INSERT INTO customers (email) VALUES ('base@x.dev')");
      await db.run("branch", "UPDATE visits SET day = '2030-01-02', customer_id = 11");
      await expect(db.merge("branch")).rejects.toThrow(
        "visits 2030-01-02/1 got another key, and points at a row of customers that can't come over"
      );
      await db.run(
        "branch",
        "UPDATE visits SET customer_id = 1; UPDATE profiles SET customer_id = 11 WHERE id = 1; UPDATE profiles SET customer_id = 1 WHERE id = 2"
      );
      // In base that number is free, but not in what the branch began with.
      await db.run("base", "UPDATE profiles SET customer_id = 5 WHERE id = 1");
      await expect(db.merge("branch", { take: take("target") })).rejects.toThrow(
        "a row of profiles took over a value that has to be unique, from a row that can't give it up: that one, or what it points at now, stays behind. Key (customer_id)=(1) already exists."
      );
      expect((await db.merge("branch", { skip: ["profiles"] })).tables).toEqual([{ deleted: 1, inserted: 1, table: "visits", updated: 0 }]);
    });

    it("warns that large objects are not merged", async () => {
      const db = await shop();
      await db.run("branch", "SELECT lo_create(0)");
      expect((await db.plan("branch")).warnings).toEqual([`${db.names.branch} has large objects. Those are not merged`]);
    });

    it("waits for a transaction that is writing to a table, for a while", async () => {
      const db = await shop();
      await db.run("branch", "UPDATE orders SET total = 0 WHERE id = 1");
      const app = await db.connect("base");
      await app.query("BEGIN; UPDATE orders SET total = 5 WHERE id = 2");
      await expect(db.merge("branch")).rejects.toMatchObject({
        code: "IN_USE",
        message: expect.stringContaining("the tables to write to stay in use by another transaction"),
      });
      const merging = db.merge("branch");
      setTimeout(() => app.query("COMMIT"), 1200);
      expect((await merging).merged).toBe(true);
      await app.end();
    });

    it("changes nothing when the connection is lost while it writes", async () => {
      const db = await shop();
      await db.run("branch", "UPDATE orders SET total = 0 WHERE id = 1; UPDATE products SET price = 0 WHERE name = 'P1'");
      const app = await db.connect("base");
      await app.query("BEGIN; UPDATE products SET price = 5 WHERE name = 'P2'");
      const merging = db.merge("branch");
      const outcome = expect(merging).rejects.toThrow(/terminating connection|Connection terminated/);
      await waiting(db, "base");
      await admin(
        `SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname IN ('${db.names.base}', '${db.names.start}') AND pid <> ${(app as unknown as { processID: number }).processID}`
      );
      await outcome;
      await app.query("COMMIT");
      await app.end();
      expect(await db.run("base", "SELECT FROM orders WHERE total = 0 UNION ALL SELECT FROM products WHERE price = 0")).toEqual([]);
      expect(await db.merge("branch")).toMatchObject({ merged: true, tables: [{ table: "orders" }, { table: "products" }] });
    });

    it("waits too for one that is writing to a table that its rows point at", async () => {
      // Deleting a team only reads the members, so nothing else than a lock on the teams keeps the two apart.
      const db = await shop(`CREATE TABLE teams (id serial PRIMARY KEY, name text); INSERT INTO teams (name) VALUES ('support');
        CREATE TABLE members (id serial PRIMARY KEY, team_id int NOT NULL REFERENCES teams);`);
      await db.run("branch", "INSERT INTO members (team_id) VALUES (1)");
      const app = await db.connect("base");
      await app.query("BEGIN");
      const merging = db.merge("branch", { meanwhile: () => app.query("DELETE FROM teams WHERE id = 1") });
      await waiting(db, "base");
      await app.query("COMMIT");
      expect(await merging).toMatchObject({ conflicts: [{ key: ["1"], kind: "missing-parent" }], merged: false });
      await app.end();
      expect(await db.run("base", "SELECT FROM members")).toEqual([]);
    });

    it("does not wait for an autovacuum, which can take hours", async () => {
      const db = await shop(`CREATE TABLE big (id int PRIMARY KEY, x text) WITH (autovacuum_enabled = false);
        INSERT INTO big SELECT g, repeat('x', 500) FROM generate_series(1, 20000) g;`);
      await db.run("branch", "UPDATE big SET x = 'new' WHERE id = 1");
      await admin("ALTER SYSTEM SET autovacuum_naptime = '1s'");
      await admin("SELECT pg_reload_conf()");
      try {
        await db.run(
          "base",
          `ALTER TABLE big SET (autovacuum_enabled = true, autovacuum_vacuum_threshold = 1, autovacuum_vacuum_scale_factor = 0,
            autovacuum_vacuum_cost_limit = 1, autovacuum_vacuum_cost_delay = 100)`
        );
        await db.run("base", "UPDATE big SET x = x || 'y' WHERE id > 10000");
        const workers = `SELECT FROM pg_stat_activity WHERE backend_type = 'autovacuum worker' AND datname = '${db.names.base}' AND query LIKE '%public.big'`;
        await vi.waitFor(async () => expect(await admin(workers)).toHaveLength(1), { interval: 100, timeout: 40_000 });
        expect(await db.merge("branch")).toMatchObject({ merged: true, tables: [{ table: "big", updated: 1 }] });
      } finally {
        await admin("ALTER SYSTEM RESET autovacuum_naptime");
        await admin("SELECT pg_reload_conf()");
      }
    });

    it("does not take a table that is being filled again for an empty one", async () => {
      const db = await shop();
      const app = await db.connect("branch");
      await app.query("BEGIN; TRUNCATE products; INSERT INTO products (name) VALUES ('Mug')");
      const planning = db.plan("branch");
      setTimeout(() => app.query("COMMIT"), 1200);
      expect((await planning).tables).toEqual([{ deleted: 5, inserted: 1, table: "products", updated: 0 }]);
      await app.end();
    });

    it("leaves a comment that somebody else put on the database alone, and can't undo then", async () => {
      const db = await shop();
      await db.admin(`COMMENT ON DATABASE ${db.names.base} IS 'The good one'`);
      await db.run("branch", "UPDATE orders SET total = 0 WHERE id = 1");
      const warning = `${db.names.base} has a comment of its own, which branchkit leaves alone, so this can't be undone`;
      expect(await db.merge("branch")).toMatchObject({ merged: true, warnings: [warning] });
      const [{ comment }] = await db.admin(
        `SELECT shobj_description(oid, 'pg_database') AS comment FROM pg_database WHERE datname = '${db.names.base}'`
      );
      expect(comment).toBe("The good one");
      expect(await db.keptOfAll()).toEqual([]);
      const [{ at }] = await db.run("start", "SELECT record->>'mergedAt' AS at FROM branchkit_undo.merge");
      await expect(db.undo("base", String(at))).rejects.toMatchObject({
        code: "UNDO_LOST",
        message: `${db.names.base} was replaced since the merge or got another comment, so that can't be undone any more`,
      });
      expect(await db.run("base", "SELECT total::int FROM orders WHERE id = 1")).toEqual([{ total: 0 }]);
    });
  });

  it("compares every row when it can't tell from when on they can differ", async () => {
    const db = await shop();
    await db.run("branch", "UPDATE orders SET total = 0 WHERE id = 1; DELETE FROM orders WHERE id = 2");
    await db.run("base", "UPDATE orders SET total = 0 WHERE id = 3");
    const updated = [{ deleted: 1, inserted: 0, table: "orders", updated: 1 }];
    expect((await db.plan("branch", { start: { dbName: db.names.start } })).tables).toEqual(updated);
    // Another server, and another database with base's name: a later transaction there says nothing here.
    const [{ xid }] = await db.run("base", "SELECT pg_current_xact_id()::text AS xid");
    const start = { basePoint: `1/1/${xid}/schema`, branchPoint: `1/${xid}`, dbName: db.names.start };
    expect((await db.merge("branch", { start })).tables).toEqual(updated);
    expect((await db.merge("base")).tables).toEqual([{ deleted: 0, inserted: 0, table: "orders", updated: 1 }]);
  });
});
