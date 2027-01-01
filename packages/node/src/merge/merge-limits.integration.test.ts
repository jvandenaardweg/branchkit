/** Runs {@link ./merge} on a real Postgres with rows and schemas that are hard to merge, or that it can't. Skipped without Docker. */
import { describe, expect, it, vi } from "vitest";

import { connect, hasServer, killedAt, MergeDatabases, take, type Which } from "../testing/merge-databases";
import { SETTLES, SHOP, useShops } from "../testing/merge-shop";
import { findTable, readCatalog } from "./catalog";
import { changeOf, createRows } from "./changes";
import { assertReferences } from "./checks";
import { NUMBER } from "./classify";
import { haveSameTables, known } from "./merge";
import { assertCanMerge, cantMerge, keepQuiet, writeRows } from "./write";

const suite = hasServer() ? describe : describe.skip;

// Each case makes databases of its own.
vi.setConfig({ testTimeout: 60_000 });

suite("a merge of what is hard on a real Postgres", () => {
  const { admin, server, shop } = useShops();

  /** Resolves once somebody waits for a lock in `which`, with a statement that starts like this. */
  const waiting = (db: MergeDatabases, which: Which, statement = ""): Promise<unknown> =>
    vi.waitFor(
      async () => {
        const waits = `SELECT FROM pg_stat_activity WHERE datname = '${db.names[which]}' AND wait_event_type = 'Lock' AND query LIKE '${statement}%'`;

        expect(await admin(waits)).toHaveLength(1);
      },
      { interval: 50, timeout: 10_000 }
    );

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

    it("stops at a table that can be the one in which Drizzle notes its migrations, unless nothing changed in it", async () => {
      const db = await shop(
        `CREATE SCHEMA audit; CREATE TABLE audit."Log" (id serial PRIMARY KEY, hash text NOT NULL, created_at bigint);`
      );

      const logs = { logs: [], unsure: [{ schema: "audit", table: "Log" }] };

      await db.run("branch", "UPDATE orders SET total = 0 WHERE id = 1");
      expect(await db.plan("branch", { logs })).toMatchObject({ tables: [{ table: "orders", updated: 1 }] });
      await db.run("branch", `INSERT INTO audit."Log" (hash) VALUES ('a')`);

      await expect(db.plan("branch", { logs })).rejects.toMatchObject({
        code: "TABLE_NOT_MERGEABLE",
        message: expect.stringContaining("audit.Log has changes, but it may be where Drizzle notes its migrations"),
      });

      expect(await db.plan("branch", { logs, skip: ["audit.Log"] })).toMatchObject({ tables: [{ table: "orders" }] });
    });

    it("does nothing with a skipped table that is the one in which Drizzle notes its migrations", async () => {
      const db = await shop("CREATE TABLE changes (id serial PRIMARY KEY, hash text NOT NULL, created_at bigint);");
      const logs = { logs: [{ schema: "public", table: "changes" }], unsure: [] };

      await db.run("branch", "UPDATE orders SET total = 0 WHERE id = 1");

      for (const skip of [["changes"], ["public.changes"]]) {
        expect(await db.plan("branch", { logs, skip })).toMatchObject({ tables: [{ table: "orders", updated: 1 }] });
      }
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
      const { base, branch, start } = db.names;

      await db.run("branch", rename);
      expect(await haveSameTables(db.url, [base, branch])).toBe(false);

      await expect(db.plan("branch")).rejects.toMatchObject({
        code: "TABLES_DIFFER",
        message: expect.stringContaining("shirts.size is public.size (big, small) in"),
      });

      await db.run("base", rename);
      expect(await haveSameTables(db.url, [base, branch])).toBe(true);
      expect(await haveSameTables(db.url, [base, branch, start])).toBe(false);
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

    it("warns that materialized views are not refreshed, once something comes over", async () => {
      const db = await shop("CREATE MATERIALIZED VIEW order_totals AS SELECT sum(total) FROM orders");

      expect((await db.plan("branch")).warnings).toEqual([]);
      // A new row whose number is taken stays behind, so nothing is written.
      await db.run("base", "INSERT INTO customers (email) VALUES ('base@x.dev')");
      await db.run("branch", "INSERT INTO customers (email) VALUES ('branch@x.dev')");
      expect(await db.plan("branch")).toMatchObject({ stayed: [{ isNew: true }], tables: [], warnings: [] });

      await db.run("branch", "UPDATE orders SET total = 0 WHERE id = 1");
      expect((await db.plan("branch")).warnings).toEqual([`${db.names.base} has materialized views. Those are not refreshed`]);
    });

    it("warns that the source moved a sequence that fills no column, as it does not merge that", async () => {
      const db = await shop(`CREATE SEQUENCE invoice_number; CREATE SEQUENCE countdown INCREMENT -1; CREATE SEQUENCE unused;
        SELECT nextval('invoice_number')`);

      const moved = (which: Which, ...names: string[]): string[] =>
        names.map((name) => `${db.names[which]} moved the sequence ${name}. That is not merged`);

      expect((await db.plan("branch")).warnings).toEqual([]);
      // Also one that gave out no number before, and one that only the branch has.
      await db.run("branch", "SELECT nextval('invoice_number'), nextval('countdown'); CREATE SEQUENCE own; SELECT nextval('own')");
      expect((await db.plan("branch")).warnings).toEqual(moved("branch", "countdown", "invoice_number", "own"));
      expect((await db.plan("base")).warnings).toEqual([]);
      expect((await db.merge("branch")).warnings).toHaveLength(3);
      expect(await db.run("base", "SELECT last_value FROM invoice_number")).toEqual([{ last_value: "1" }]);

      // Wherever the other side is by now: it can have given the same numbers to rows of its own.
      await db.run("base", "SELECT setval('invoice_number', 9)");
      expect((await db.plan("branch")).warnings).toEqual(moved("branch", "countdown", "invoice_number", "own"));
      expect((await db.plan("base")).warnings).toEqual(moved("base", "invoice_number"));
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

    it("does not undo a merge when a migration adds a column while it waits, and keeps what is in that", async () => {
      const db = await shop();

      await db.run("branch", "UPDATE orders SET total = 0 WHERE id = 1");
      await db.merge("branch");
      const app = await db.connect("base");

      await app.query("BEGIN; UPDATE orders SET status = 'kept' WHERE id = 2");

      const refused = expect(db.undo("base")).rejects.toMatchObject({
        code: "CHANGED_MEANWHILE",
        message: expect.stringMatching(/the tables of .*_base changed just now, so nothing was undone/),
      });

      await waiting(db, "base", "LOCK TABLE");
      await app.query("ALTER TABLE orders ADD COLUMN note text; UPDATE orders SET note = 'kept'; COMMIT");
      await refused;
      await app.end();
      expect(await db.run("base", "SELECT total::int, note FROM orders WHERE id = 1")).toEqual([{ note: "kept", total: 0 }]);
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
