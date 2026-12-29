/** Runs {@link ./merge} on a real Postgres after an earlier merge: to undo that, or with another base. Skipped without Docker. */
import { parseDbMeta } from "@branchkit/core/db-meta";
import { describe, expect, it, vi } from "vitest";

import { connect, hasServer, type MergeDatabases, type Row, take, type Which } from "../testing/merge-databases";
import { useShops } from "../testing/merge-shop";
import { hasMerge, undoMerge } from "./undo";

const suite = hasServer() ? describe : describe.skip;

// Each case makes databases of its own.
vi.setConfig({ testTimeout: 60_000 });

suite("undoing a merge on a real Postgres, and one into a base that was replaced", () => {
  const { admin, server, shop } = useShops();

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

  it("undoes a merge after Drizzle made or changed a table of its own, but not when that was one that the merge wrote to", async () => {
    const LOG = "(id serial PRIMARY KEY, hash text NOT NULL, created_at bigint)";
    const db = await shop(`CREATE TABLE file ${LOG}`);
    const upgrade = (table: string): string => `ALTER TABLE ${table} ADD COLUMN name text, ADD COLUMN applied_at timestamptz DEFAULT now()`;

    await db.run("base", `CREATE TABLE "The log" ${LOG}; ${upgrade("file")}`);
    await db.run("branch", `CREATE TABLE "The log" ${LOG}; ${upgrade("file")}; UPDATE customers SET plan = 'pro' WHERE id = 1`);

    const logs = {
      logs: [
        { schema: "public", table: "The log" },
        { schema: "public", table: "file" },
      ],
      unsure: [],
    };

    const { tables } = await db.merge("branch", { logs });

    expect(tables).toEqual([{ deleted: 0, inserted: 0, table: "customers", updated: 1 }]);
    expect(await db.kept()).toHaveLength(1);
    expect(await db.undo("base")).toEqual(tables);

    const other = await shop(`CREATE TABLE file ${LOG}`);

    await other.run("branch", "INSERT INTO file (hash) VALUES ('a')");
    expect((await other.merge("branch")).tables).toEqual([{ deleted: 0, inserted: 1, table: "file", updated: 0 }]);
    await other.run("base", upgrade("file"));
    expect(await other.kept()).toEqual([]);
    await expect(other.undo("base")).rejects.toMatchObject({ code: "TABLES_DIFFER" });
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
});
