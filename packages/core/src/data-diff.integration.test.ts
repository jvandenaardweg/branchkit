/**
 * Integration tests running {@link ./data-diff} against a REAL Postgres server via
 * testcontainers — this is where the catalog queries, `ROW(...)::text` hashing
 * stability across two pinned sessions, keyset pagination SQL, and the
 * parameterized row-page fetch are actually proven. Docker required; the suite
 * is skipped without it (the FakeDataPg unit tests remain the coverage floor).
 */
import { execFileSync } from "node:child_process";
import type { Socket } from "node:net";

import type { StartedPostgreSqlContainer } from "@testcontainers/postgresql";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { computeDataDiff, type DataDiffResult, fetchRowDiffPage, pinSession, tableKey } from "./data-diff";
import type { PgConnector, SqlClient } from "./pg-ports";
import { listDifferingRows, readRow } from "./table-rows";
import { startPostgres } from "./testing/postgres-container";

function hasDocker(): boolean {
  try {
    execFileSync("docker", ["info"], { stdio: "ignore", timeout: 8000 });
    return true;
  } catch {
    return false;
  }
}

const TIMEOUT = 60_000;
const BASE = "itest_dd_base";
const WT = "itest_dd_wt";

const suite = hasDocker() ? describe : describe.skip;

suite("data-diff against a real Postgres (testcontainers)", () => {
  let container: StartedPostgreSqlContainer;
  let connector: PgConnector;
  let result: DataDiffResult;

  async function run(db: string, sql: string): Promise<Record<string, unknown>[]> {
    return connector.withClient(db, async (client) => (await client.query(sql)).rows);
  }

  beforeAll(async () => {
    container = await startPostgres(16);
    const baseUri = container.getConnectionUri();
    const uriFor = (db: string): string => {
      const url = new URL(baseUri);
      url.pathname = `/${db}`;
      return url.toString();
    };
    connector = {
      async withClient<T>(database: string, fn: (client: SqlClient) => Promise<T>): Promise<T> {
        const client = new Client({ connectionString: uriFor(database) });
        await client.connect();
        try {
          const sql: SqlClient = { query: (text, values) => client.query(text, values) as unknown as Promise<{ rows: never[] }> };
          return await fn(sql);
        } finally {
          await client.end();
        }
      },
    };

    // Shared shape on both sides; content diverges below.
    const schema = `
      CREATE TABLE users (id int PRIMARY KEY, email text, name text);
      CREATE TABLE same (id int PRIMARY KEY, v text);
      CREATE TABLE composite (a int, b int, v text, PRIMARY KEY (a, b));
      CREATE TABLE nopk (v text);
      CREATE TABLE types (
        id int PRIMARY KEY, ts timestamptz, num numeric, f float8, by bytea, j jsonb, arr text[], maybe text
      );
      CREATE TABLE documents (id int PRIMARY KEY, body jsonb, raw json);
      CREATE TABLE _prisma_migrations (id int PRIMARY KEY, migration_name text);
      CREATE TABLE paged (id int PRIMARY KEY, v text);
      CREATE TABLE incl (id int, updated_at timestamptz, v text, PRIMARY KEY (id) INCLUDE (updated_at));
    `;
    const typesRows = `
      INSERT INTO types VALUES
        (1, '2026-01-02 03:04:05.678+02', 1234.5000, 0.1, '\\xdeadbeef', '{"a": [1, {"b": null}]}', ARRAY['x','y'], NULL),
        (2, NULL, -0.00042, 1e300, '', '[]', ARRAY[]::text[], 'set');
    `;
    for (const db of [BASE, WT]) {
      await run("postgres", `CREATE DATABASE "${db}"`);
      await run(db, schema);
      await run(db, "INSERT INTO same VALUES (1, 'a'), (2, 'b')");
      await run(db, typesRows);
      await run(db, `INSERT INTO documents VALUES (1, '{"a": "x"}', '{"b" : 1}'), (2, '{"a": "x"}', NULL), (3, NULL, NULL)`);
      await run(db, "INSERT INTO paged SELECT g, 'v' || g FROM generate_series(1, 5) g");
    }

    // users: 1 unchanged, 2 changed, 3 only in base (lost), 4 only in worktree.
    await run(BASE, "INSERT INTO users VALUES (1, 'a@x.com', 'A'), (2, 'b@x.com', 'Bob'), (3, 'c@x.com', 'C')");
    await run(WT, "INSERT INTO users VALUES (1, 'a@x.com', 'A'), (2, 'b@x.com', 'Robert'), (4, 'd@x.com', 'D')");
    // composite: one changed row under a two-column PK.
    await run(BASE, "INSERT INTO composite VALUES (1, 1, 'keep'), (1, 2, 'old')");
    await run(WT, "INSERT INTO composite VALUES (1, 1, 'keep'), (1, 2, 'new')");
    // nopk: counts differ, content unmatchable.
    await run(BASE, "INSERT INTO nopk VALUES ('x'), ('y')");
    await run(WT, "INSERT INTO nopk VALUES ('x')");
    // paged: one changed row to force the keyset scan to actually find something.
    await run(WT, "UPDATE paged SET v = 'changed' WHERE id = 3");
    // documents: a changed value, one that was NULL, and a JSON column that became text with the same content.
    await run(WT, `UPDATE documents SET body = '{"a": "y"}' WHERE id = 2`);
    await run(WT, "UPDATE documents SET body = 'null' WHERE id = 3");
    await run(WT, "ALTER TABLE documents ALTER COLUMN raw TYPE text");
    // incl: the INCLUDE column differs but the KEY (id) matches — must read as
    // one CHANGED row, not added+removed (regression: indkey carries INCLUDE columns).
    await run(BASE, "INSERT INTO incl VALUES (1, '2026-01-01T00:00:00Z', 'a')");
    await run(WT, "INSERT INTO incl VALUES (1, '2026-02-02T00:00:00Z', 'a')");
    // Bookkeeping rows differ wildly — must not show up at all.
    await run(BASE, "INSERT INTO _prisma_migrations VALUES (1, '20260101_init')");
    // Column drift: the worktree gained a nullable column (a pending migration).
    await run(WT, "ALTER TABLE users ADD COLUMN avatar_id int");
    // Table drift: one side each.
    await run(WT, "CREATE TABLE avatars (id int PRIMARY KEY, url text); INSERT INTO avatars VALUES (1, 'u1'), (2, 'u2')");
    await run(BASE, "CREATE TABLE audit_log (id int PRIMARY KEY); INSERT INTO audit_log SELECT g FROM generate_series(1, 3) g");

    // Tiny batch size so `paged` (5 rows) exercises multi-page keyset scans.
    result = await computeDataDiff(connector, BASE, WT, { batchSize: 2 });
  }, 120_000);

  afterAll(async () => {
    await container?.stop();
  }, 120_000);

  function table(name: string) {
    const found = result.summary.tables.find((t) => t.ref.table === name);
    if (!found) {
      throw new Error(`table ${name} missing from summary`);
    }
    return found;
  }

  it("buckets added/changed/removed rows and reports column drift on users", () => {
    expect(table("users")).toMatchObject({
      columnsOnlyInBase: [],
      columnsOnlyInWorktree: ["avatar_id"],
      counts: { added: 1, changed: 1, removed: 1 },
      mode: "rows",
      pk: ["id"],
      rowCount: { base: 3, worktree: 3 },
      status: "differs",
    });
  });

  it("short-circuits identical tables, including tricky types under pinned GUCs", () => {
    expect(table("same")).toMatchObject({ mode: "counts-only", status: "identical" });
    // timestamptz/numeric/float8/bytea/jsonb/arrays/NULLs hash identically across
    // the two sessions — a GUC divergence would flag every row as changed.
    expect(table("types")).toMatchObject({ mode: "counts-only", status: "identical" });
  });

  it("sees what changed in JSON, and nothing in JSON that became text", () => {
    expect(result.detail[tableKey(table("documents").ref)]).toMatchObject({ added: [], changed: [["2"], ["3"]], removed: [] });
  });

  it("keeps PRIMARY KEY ... INCLUDE covering columns out of the row identity", () => {
    expect(table("incl")).toMatchObject({ counts: { added: 0, changed: 1, removed: 0 }, pk: ["id"], status: "differs" });
  });

  it("diffs composite primary keys row-wise", () => {
    expect(table("composite")).toMatchObject({ counts: { added: 0, changed: 1, removed: 0 }, pk: ["a", "b"], status: "differs" });
    expect(result.detail[tableKey({ schema: "public", table: "composite" })]?.changed).toEqual([["1", "2"]]);
  });

  it("falls back to counts-only without a primary key", () => {
    expect(table("nopk")).toMatchObject({
      counts: null,
      mode: "counts-only",
      pk: null,
      rowCount: { base: 2, worktree: 1 },
      status: "differs",
    });
  });

  it("detects new and dropped tables and counts dropped rows as lost", () => {
    expect(table("avatars")).toMatchObject({
      counts: { added: 2, changed: 0, removed: 0 },
      rowCount: { base: null, worktree: 2 },
      status: "new",
    });
    expect(table("audit_log")).toMatchObject({ rowCount: { base: 3, worktree: null }, status: "dropped" });
    // users removed (1) + audit_log dropped (3).
    expect(result.summary.totals.baseRowsLost).toBe(4);
  });

  it("lists the rows that differ, those of a table only one side has, and reads one", async () => {
    const list = (name: string) => listDifferingRows(connector, BASE, WT, table(name), { detail: result.detail, limit: 1 });
    expect(await list("users")).toContainEqual({ change: "changed", columns: ["name"], pk: { id: "2" } });
    expect(await list("avatars")).toEqual([{ change: "added", columns: [], pk: { id: "1" } }]);
    expect(await list("composite")).toEqual([{ change: "changed", columns: ["v"], pk: { a: "1", b: "2" } }]);

    const read = (name: string, ...pk: string[]) => readRow(connector, BASE, WT, { schema: "public", table: name }, pk);
    // The key as Postgres writes it, and the column that only one side has.
    expect((await read("users", "02")).row).toEqual({
      base: { email: "b@x.com", name: "Bob" },
      pk: { id: "2" },
      worktree: { avatar_id: null, email: "b@x.com", name: "Robert" },
    });
    expect((await read("composite", "1", "2")).row?.pk).toEqual({ a: "1", b: "2" });
    expect(await read("users", "abc")).toEqual({ pkColumns: ["id"], row: null });
    expect(await read("nopk", "1")).toEqual({ pkColumns: [], row: null });
  });

  it("excludes migration bookkeeping tables", () => {
    expect(result.summary.tables.map((t) => t.ref.table)).not.toContain("_prisma_migrations");
  });

  it("survives multi-page keyset scans (batchSize < row count)", () => {
    expect(table("paged")).toMatchObject({ counts: { added: 0, changed: 1, removed: 0 }, status: "differs" });
    expect(result.detail[tableKey({ schema: "public", table: "paged" })]?.changed).toEqual([["3"]]);
  });

  it(
    "fetchRowDiffPage returns the actual old → new values, parameterized by PK",
    async () => {
      const detail = result.detail[tableKey({ schema: "public", table: "users" })];
      if (!detail) {
        throw new Error("users detail missing");
      }
      const changed = await fetchRowDiffPage(connector, BASE, WT, {
        bucket: "changed",
        newColumns: [...detail.newColumns.keys()],
        pkColumns: detail.pkColumns,
        pks: detail.changed,
        ref: detail.ref,
        sharedColumns: detail.sharedColumns,
      });
      expect(changed.rows).toEqual([
        { base: { email: "b@x.com", name: "Bob" }, pk: { id: "2" }, worktree: { avatar_id: null, email: "b@x.com", name: "Robert" } },
      ]);
      const removed = await fetchRowDiffPage(connector, BASE, WT, {
        bucket: "removed",
        newColumns: [...detail.newColumns.keys()],
        pkColumns: detail.pkColumns,
        pks: detail.removed,
        ref: detail.ref,
        sharedColumns: detail.sharedColumns,
      });
      expect(removed.rows).toEqual([{ base: { email: "c@x.com", name: "C" }, pk: { id: "3" }, worktree: null }]);
    },
    TIMEOUT
  );

  it(
    "counts a row by the value it has in a column only the worktree has, but not by what the column's default gave every row",
    async () => {
      for (const db of [BASE, WT]) {
        await run(
          db,
          `CREATE TABLE orders (id int PRIMARY KEY); INSERT INTO orders SELECT generate_series(1, 6);
           CREATE TABLE derived (id int PRIMARY KEY); INSERT INTO derived VALUES (1);
           CREATE TABLE log (line text); INSERT INTO log VALUES ('a'), ('b')`
        );
      }
      await run(
        WT,
        `CREATE TYPE "Order State" AS ENUM ('Not Paid', 'it''s paid');
         ALTER TABLE orders ADD COLUMN coupon text, ADD COLUMN paid bool NOT NULL DEFAULT false, ADD COLUMN code char(5) DEFAULT 'x',
           ADD COLUMN created_at timestamptz NOT NULL DEFAULT now(), ADD COLUMN meta json DEFAULT '{"a": "it''s"}',
           ADD COLUMN tags text[] NOT NULL DEFAULT ARRAY['a,b', 'c'], ADD COLUMN state "Order State" DEFAULT 'it''s paid',
           ADD COLUMN price numeric(6, 2) DEFAULT 1;
         ALTER TABLE derived ADD COLUMN double int GENERATED ALWAYS AS (id * 2) STORED;
         ALTER TABLE log ADD COLUMN level int DEFAULT 1`
      );
      const compare = async (name: string) => {
        const { detail, summary } = await computeDataDiff(connector, BASE, WT, { only: { schema: "public", table: name } });
        const [entry] = summary.tables;
        const rows = await listDifferingRows(connector, BASE, WT, entry, { detail, limit: 10 });
        return { counts: entry.counts, rows: rows.map(({ columns, pk }) => [pk.id, ...columns]), status: entry.status };
      };
      const same = { counts: null, rows: [], status: "identical" };
      expect(await compare("orders")).toEqual(same);
      expect(await compare("derived")).toEqual(same);
      expect(await compare("log")).toEqual(same);

      await run(
        WT,
        `UPDATE orders SET coupon = 'SAVE10' WHERE id = 1;
         UPDATE orders SET paid = true, code = 'y' WHERE id = 2;
         UPDATE orders SET code = NULL WHERE id = 3;
         UPDATE orders SET meta = '{"a":1}', tags = '{}', state = 'Not Paid' WHERE id = 4;
         UPDATE orders SET created_at = '2020-01-01', price = 1.01 WHERE id = 5;
         UPDATE orders SET paid = false WHERE id = 6;
         UPDATE log SET level = 2 WHERE line = 'a'`
      );
      expect(await compare("orders")).toEqual({
        counts: { added: 0, changed: 5, removed: 0 },
        rows: [
          ["1", "coupon"],
          ["2", "paid", "code"],
          ["3", "code"],
          ["4", "meta", "tags", "state"],
          ["5", "created_at", "price"],
        ],
        status: "differs",
      });
      // Without a key it is only known that they differ.
      expect(await compare("log")).toEqual({ counts: null, rows: [], status: "differs" });
    },
    TIMEOUT
  );

  it(
    "cancels cleanly mid-run via the abort signal",
    async () => {
      const controller = new AbortController();
      controller.abort();
      await expect(computeDataDiff(connector, BASE, WT, { signal: controller.signal })).rejects.toThrow("cancelled");
    },
    TIMEOUT
  );

  it(
    "leaves no query behind in Postgres when its process is gone",
    async () => {
      const client = new Client({ application_name: "gone", connectionString: container.getConnectionUri() });
      client.on("error", () => undefined);
      await client.connect();
      await pinSession({ query: (text) => client.query(text) as unknown as Promise<{ rows: never[] }> });
      const minutes = "SELECT count(md5(a::text || b)) FROM generate_series(1, 100000) a, generate_series(1, 100000) b";
      const query = client.query(minutes).catch((error: Error) => error);
      const running = async (): Promise<number> =>
        (await run("postgres", "SELECT 1 FROM pg_stat_activity WHERE application_name = 'gone' AND state = 'active'")).length;
      await expect.poll(running).toBe(1);

      // What a process that is stopped does to its connection.
      (client as unknown as { connection: { stream: Socket } }).connection.stream.destroy();
      expect(await query).toBeInstanceOf(Error);
      await expect.poll(running, { timeout: 10_000 }).toBe(0);
    },
    TIMEOUT
  );
});
