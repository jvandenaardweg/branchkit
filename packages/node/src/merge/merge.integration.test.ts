/** Runs {@link ./merge} on a real Postgres, on a small shop. Skipped without Docker. */
import { Client } from "pg";
import { describe, expect, it, vi } from "vitest";

import { hasServer, killedAt, type MergeDatabases, type Row, take, takeNothing, type Which } from "../testing/merge-databases";
import { SETTLES, useShops } from "../testing/merge-shop";
import { bringsUpMore, type MergePlan, withMerge } from "./merge";
import type { MergeSide } from "./state";

const suite = hasServer() ? describe : describe.skip;

// Each case makes databases of its own.
vi.setConfig({ testTimeout: 60_000 });

suite("a merge on a real Postgres", () => {
  const { admin, shop } = useShops();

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

  it("computes a column as the app does, whose sessions have the settings of the server", async () => {
    const db = await shop(`
      CREATE FUNCTION slashes(name text) RETURNS text IMMUTABLE LANGUAGE plpgsql AS $$ BEGIN RETURN replace(name, '\\\\', '/'); END $$;
      ALTER TABLE products ADD path text GENERATED ALWAYS AS (slashes(name)) STORED;`);

    const app = new Client({ connectionString: Object.assign(new URL(db.url), { pathname: `/${db.names.base}` }).toString() });

    await db.run("branch", "INSERT INTO products (name) VALUES (E'a\\\\b\\\\\\\\c')");
    await db.merge("branch");
    await app.connect();

    try {
      expect((await app.query("SELECT path = slashes(name) AS same FROM products WHERE name LIKE 'a%c'")).rows).toEqual([{ same: true }]);
    } finally {
      await app.end();
    }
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

  it("stops before the next table once it is not wanted any more", async () => {
    const db = await shop();
    const signal = AbortSignal.abort(new Error("not any more"));

    await expect(withMerge({ ...(await db.request("branch")), signal }, (merge) => Promise.resolve(merge))).rejects.toThrow("not any more");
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
});
