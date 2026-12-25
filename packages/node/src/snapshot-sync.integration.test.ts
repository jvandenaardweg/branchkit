/**
 * Runs {@link ./snapshot-sync} against a real Postgres (testcontainers), with a snapshot that
 * pg_restore made: every test changes base and expects the snapshot to equal it again, or
 * the sync to say why it can't. Skipped without Docker.
 */
import { isDeepStrictEqual } from "node:util";

import { hasDocker, startPostgres } from "@branchkit/core/testing/postgres-container";
import type { StartedPostgreSqlContainer } from "@testcontainers/postgresql";
import { Client } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { copyRows, createSnapshotSync } from "./snapshot-sync";

const BASE = "sync_base";
const SNAPSHOT = "sync_snapshot";

const SCHEMA = `
  CREATE TYPE mood AS ENUM ('ok', 'bad');
  CREATE TABLE users (id serial PRIMARY KEY, email text UNIQUE NOT NULL, moods mood[], status varchar CHECK (status IN ('a', 'b')),
    loud text GENERATED ALWAYS AS (upper(email)) STORED, at timestamptz DEFAULT now());
  CREATE TABLE "Order ""Items" ("lineNo" int, order_id int, user_id int REFERENCES users ON DELETE CASCADE, PRIMARY KEY (order_id, "lineNo"));
  CREATE TABLE always_id (id int GENERATED ALWAYS AS IDENTITY PRIMARY KEY, note text);
  CREATE TABLE no_key (n int, note text);
  CREATE TABLE audit (n int);
  CREATE FUNCTION audit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN INSERT INTO public.audit VALUES (1); RETURN NEW; END $$;
  CREATE TRIGGER audited AFTER INSERT OR UPDATE OR DELETE ON users FOR EACH ROW EXECUTE FUNCTION audit();
  INSERT INTO users (email, moods, status) SELECT 'u' || g, '{ok,bad}', 'a' FROM generate_series(1, 1000) g;
  INSERT INTO "Order ""Items" SELECT g % 3, g, g FROM generate_series(1, 1000) g;
  INSERT INTO always_id (note) SELECT 'n' || g FROM generate_series(1, 1000) g;
  INSERT INTO no_key SELECT g, E'tab\\t, newline\\n and \\\\' FROM generate_series(1, 100) g;
  CREATE MATERIALIZED VIEW totals AS SELECT count(*) AS users FROM users;
  CREATE MATERIALIZED VIEW doubled AS SELECT users * 2 AS twice FROM totals;`;

const suite = hasDocker() ? describe : describe.skip;

suite("snapshot-sync against a real Postgres (testcontainers)", () => {
  let container: StartedPostgreSqlContainer;
  let point: string;

  const uriFor = (db: string): string => {
    const url = new URL(container.getConnectionUri());
    url.pathname = `/${db}`;
    return url.toString();
  };

  async function connect(db: string): Promise<Client> {
    const client = new Client({ connectionString: uriFor(db) });
    await client.connect();
    return client;
  }

  async function run(db: string, sql: string): Promise<Record<string, unknown>[]> {
    const client = await connect(db);
    try {
      return (await client.query(sql)).rows;
    } finally {
      await client.end();
    }
  }

  async function shell(command: string): Promise<string> {
    const { exitCode, stderr, stdout } = await container.exec(["bash", "-c", `set -o pipefail; ${command}`]);
    if (exitCode !== 0) {
      throw new Error(stderr);
    }
    return stdout;
  }

  const user = (): string => `-U ${container.getUsername()}`;
  const sync = (connectionString = uriFor(BASE)): ReturnType<typeof createSnapshotSync> =>
    createSnapshotSync(connectionString, (db) => shell(`pg_dump ${user()} -s --no-owner --no-privileges --lock-wait-timeout=1000 ${db}`));

  const check = (): Promise<string | null> => sync().check(BASE, SNAPSHOT, point);

  /** Every update is also a test of `check`, which must never take a snapshot that differs for one that doesn't. */
  const update = async (): Promise<void> => {
    if (!isDeepStrictEqual(await contents(BASE), await contents(SNAPSHOT))) {
      expect(await check()).toBeNull();
    }
    point = await sync().update(BASE, SNAPSHOT, point);
  };

  /** Every row of every table, and where every sequence is. */
  async function contents(db: string): Promise<Record<string, unknown>> {
    const client = await connect(db);
    try {
      const { rows: relations } = await client.query<{ kind: string; name: string }>(
        "SELECT format('%I.%I', n.nspname, c.relname) AS name, c.relkind AS kind FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE c.relkind IN ('r', 'm', 'S') AND n.nspname !~ '^pg_' AND n.nspname <> 'information_schema'"
      );
      const all: Record<string, unknown> = {};
      for (const { kind, name } of relations) {
        const columns = kind === "S" ? "last_value || ' ' || is_called" : "t::text";
        const { rows } = await client.query({ rowMode: "array", text: `SELECT ${columns} FROM ${name} t ORDER BY 1` });
        all[name] = rows.flat();
      }
      return all;
    } finally {
      await client.end();
    }
  }

  async function expectSame(): Promise<void> {
    expect(await contents(SNAPSHOT)).toEqual(await contents(BASE));
    expect(await check()).not.toBeNull();
  }

  beforeAll(async () => {
    container = await startPostgres(Number(process.env.TEST_POSTGRES ?? 16));
    await run("postgres", "CREATE ROLE plain LOGIN PASSWORD 'plain' CREATEDB");
  }, 120_000);

  afterAll(async () => {
    await container?.stop();
  }, 120_000);

  beforeEach(async () => {
    for (const db of [BASE, SNAPSHOT]) {
      await run("postgres", `DROP DATABASE IF EXISTS ${db} WITH (FORCE)`);
      await run("postgres", `CREATE DATABASE ${db}`);
    }
    // Settings of base alone, which must not change how values travel.
    await run("postgres", `ALTER DATABASE ${BASE} SET datestyle = 'German'`);
    await run("postgres", `ALTER DATABASE ${BASE} SET timezone = 'Asia/Tokyo'`);
    await run(BASE, SCHEMA);
    point = await sync().readPoint(BASE);
    await shell(`pg_dump ${user()} -Fc ${BASE} | pg_restore ${user()} --no-owner -d ${SNAPSHOT}`);
    await run("postgres", `ALTER DATABASE ${BASE} RESET ALL`);
  }, 60_000);

  it("brings over inserted, changed and deleted rows, and the sequences", async () => {
    await run(
      BASE,
      `INSERT INTO users (email, moods) VALUES ('new', '{bad}');
       UPDATE users SET status = 'b' WHERE id = 5;
       DELETE FROM users WHERE id IN (6, 700);
       UPDATE "Order ""Items" SET order_id = order_id + 5000 WHERE order_id = 9;
       INSERT INTO always_id (note) VALUES ('new');
       DELETE FROM always_id WHERE id = 4;
       INSERT INTO no_key VALUES (1, NULL);`
    );
    await update();
    await expectSame();

    // A value that moved between rows would break the unique index if rows were updated in place.
    await run(
      BASE,
      "UPDATE users SET email = 'x' WHERE id = 1; UPDATE users SET email = 'u1' WHERE id = 2; UPDATE users SET email = 'u2' WHERE id = 1"
    );
    await update();
    await expectSame();
  }, 60_000);

  it("does nothing when nothing changed", async () => {
    const [before] = await run(SNAPSHOT, "SELECT array_agg(relfilenode ORDER BY oid) AS files FROM pg_class WHERE relkind IN ('r', 'm')");
    await update();
    expect(await run(SNAPSHOT, "SELECT array_agg(relfilenode ORDER BY oid) AS files FROM pg_class WHERE relkind IN ('r', 'm')")).toEqual([
      before,
    ]);
    await expectSame();
  }, 60_000);

  it("fails, and changes nothing, when the server ends its connections while they are idle", async () => {
    await run(BASE, "UPDATE users SET status = 'b' WHERE id = 3");
    const before = await contents(SNAPSHOT);
    const ended = createSnapshotSync(uriFor(BASE), async (db) => {
      const pids = `SELECT pid FROM pg_stat_activity WHERE datname IN ('${BASE}', '${SNAPSHOT}') AND backend_type = 'client backend'`;
      await run("postgres", `SELECT pg_terminate_backend(pid) FROM (${pids}) l`);
      // Without anybody to hear it, that ends the process here.
      await new Promise((resolve) => {
        setTimeout(resolve, 200);
      });
      return shell(`pg_dump ${user()} -s --no-owner --no-privileges ${db}`);
    });
    await expect(ended.update(BASE, SNAPSHOT, point)).rejects.toThrow(/connection|not queryable/i);
    expect(await contents(SNAPSHOT)).toEqual(before);
    await update();
    await expectSame();
  }, 60_000);

  it("checks whether anything changed without changing anything, and gives a point to go on from", async () => {
    await run(BASE, "INSERT INTO always_id (note) VALUES ('new'); DELETE FROM always_id WHERE note = 'new'");
    // The row is gone again, but its number was given out.
    expect(await check()).toBeNull();
    await update();
    const before = await contents(SNAPSHOT);
    const next = await check();
    expect(next).toMatch(/^\d+\/\d+\/\d+\/[0-9a-f]{32}$/);
    point = next as string;
    await run(BASE, "UPDATE users SET status = 'b' WHERE id = 3");
    expect(await check()).toBeNull();
    expect(await contents(SNAPSHOT)).toEqual(before);
    await update();
    await expectSame();

    await run(BASE, "ALTER TABLE users ADD COLUMN extra int");
    await expect(check()).rejects.toThrow("base's schema changed");
  }, 60_000);

  it("reads where the server stands, so that rows written later can be told", async () => {
    const [server, xid] = (await sync().readStartPoint()).split("/");
    expect(point.startsWith(`${server}/`)).toBe(true);
    const later = "xmin::text::bigint >= $1::bigint";
    await run(BASE, "INSERT INTO always_id (note) VALUES ('new')");
    const client = await connect(BASE);
    expect((await client.query(`SELECT note FROM always_id WHERE ${later}`, [xid])).rows).toEqual([{ note: "new" }]);
    await client.end();
  }, 60_000);

  it("brings over what a transaction wrote before the last sync and committed after it", async () => {
    const open = await connect(BASE);
    await open.query("BEGIN");
    await open.query("INSERT INTO users (email) VALUES ('slow')");
    await run(BASE, "INSERT INTO always_id (note) VALUES ('later')");
    await update();
    expect(await run(SNAPSHOT, "SELECT 1 FROM users WHERE email = 'slow'")).toEqual([]);
    await open.query("COMMIT");
    await open.end();

    await update();
    await expectSame();
  }, 60_000);

  it("copies a table whole when most of it changed, also one that others refer to", async () => {
    await run(BASE, "UPDATE users SET status = 'b'; TRUNCATE no_key; UPDATE always_id SET note = 'all'");
    await update();
    await expectSame();
  }, 60_000);

  it("sees a column that was dropped and added again with a default, which leaves the rows themselves as they were", async () => {
    await run(
      BASE,
      "ALTER TABLE always_id DROP COLUMN note; ALTER TABLE always_id ADD COLUMN note text DEFAULT 'reset'; ALTER TABLE always_id ALTER note DROP DEFAULT"
    );
    await update();
    await expectSame();
  }, 60_000);

  describe("when two things with the same definition swapped their names", () => {
    /** Starts over with these in base, and a snapshot of it. */
    async function startWith(sql: string): Promise<void> {
      await run(BASE, sql);
      await run(SNAPSHOT, sql);
      point = await sync().readPoint(BASE);
    }

    it.each([
      [
        "schemas",
        `CREATE SCHEMA live; CREATE TABLE live.prices (id int, price text, CONSTRAINT prices_id PRIMARY KEY (id));
         CREATE SCHEMA stage; CREATE TABLE stage.prices (id int, price text, CONSTRAINT prices_id PRIMARY KEY (id));
         INSERT INTO live.prices SELECT g, 'old' || g FROM generate_series(1, 100) g;
         INSERT INTO stage.prices SELECT g, 'new' || g FROM generate_series(1, 100) g`,
        "ALTER SCHEMA live RENAME TO x; ALTER SCHEMA stage RENAME TO live; ALTER SCHEMA x RENAME TO stage",
      ],
      [
        "tables",
        `CREATE TABLE live (id int, price text); CREATE TABLE stage (id int, price text);
         INSERT INTO live SELECT g, 'old' || g FROM generate_series(1, 100) g;
         INSERT INTO stage SELECT g, 'new' || g FROM generate_series(1, 100) g`,
        "ALTER TABLE live RENAME TO x; ALTER TABLE stage RENAME TO live; ALTER TABLE x RENAME TO stage",
      ],
    ])(
      "copies the rows of %s that changed places, though none was written",
      async (_what, before, swap) => {
        await startWith(before);
        await run(BASE, swap);
        await update();
        await expectSame();
      },
      60_000
    );
  });

  it("repairs a snapshot that someone changed", async () => {
    await run(
      SNAPSHOT,
      `DELETE FROM always_id WHERE id < 10; DELETE FROM "Order ""Items" WHERE order_id = 1; INSERT INTO users (id, email) VALUES (9999, 'mine')`
    );
    await run(BASE, `INSERT INTO always_id (note) VALUES ('new')`);
    // The trigger of the manual insert.
    await run(SNAPSHOT, "TRUNCATE audit");
    await update();
    await expectSame();
  }, 60_000);

  it("refreshes a materialized view that base refreshed", async () => {
    await run(BASE, "DELETE FROM users WHERE id > 990; REFRESH MATERIALIZED VIEW totals; REFRESH MATERIALIZED VIEW doubled");
    await update();
    expect(await run(SNAPSHOT, "SELECT twice::int FROM doubled")).toEqual([{ twice: 1980 }]);
    await expectSame();
  }, 60_000);

  it("gives the error when rows can't be written, and leaves both connections usable", async () => {
    const [source, target] = [await connect(BASE), await connect(SNAPSHOT)];
    try {
      await source.query("BEGIN");
      await target.query("CREATE TEMP TABLE few (n int CHECK (n < 5), note text)");
      // More than fits in what the two have waiting on the way.
      const rows = "SELECT g, repeat('x', 1000) FROM generate_series(1, 20000) g";
      await expect(copyRows(source, rows, target, "few")).rejects.toThrow("few_n_check");
      for (const client of [source, target]) {
        expect((await client.query("SELECT 1 AS one")).rows).toEqual([{ one: 1 }]);
      }
      // The other way round: what the source can't read is the error, and not that the target got no more.
      const broken = "SELECT 1, (1 / (g - 20000))::text FROM generate_series(1, 20000) g";
      await expect(copyRows(source, broken, target, "few")).rejects.toThrow("division by zero");
      await source.query("ROLLBACK");
      expect((await target.query("SELECT count(*)::int AS rows FROM few")).rows).toEqual([{ rows: 0 }]);
    } finally {
      await Promise.all([source.end(), target.end()]);
    }
  }, 10_000);

  it("waits for a lock on base", async () => {
    const migration = await connect(BASE);
    await migration.query("BEGIN");
    await migration.query("LOCK TABLE users IN ACCESS EXCLUSIVE MODE");
    const updating = sync().update(BASE, SNAPSHOT, point);
    await new Promise((resolve) => setTimeout(resolve, 2500));
    await migration.query("COMMIT");
    await migration.end();
    await updating;
    await expectSame();
  }, 60_000);

  it("refuses when a table was made while it waited", async () => {
    const app = await connect(BASE);
    await app.query("BEGIN; LOCK TABLE users IN ACCESS EXCLUSIVE MODE; CREATE TABLE extra AS SELECT 1 AS n");
    const refused = expect(sync().update(BASE, SNAPSHOT, point)).rejects.toThrow("base's schema changed");
    await vi.waitFor(
      async () => {
        const waits = `SELECT FROM pg_stat_activity WHERE datname = '${BASE}' AND wait_event_type = 'Lock'`;
        expect(await run("postgres", waits)).toHaveLength(1);
      },
      { interval: 50, timeout: 10_000 }
    );
    await app.query("COMMIT");
    await refused;
    await app.end();
  }, 60_000);

  it.each([
    ["base's schema changed", "ALTER TABLE users ADD COLUMN extra int"],
    ["large objects changed", "SELECT lo_from_bytea(0, 'x')"],
    ["public.users has a trigger that always fires", "ALTER TABLE users ENABLE ALWAYS TRIGGER audited; DELETE FROM users WHERE id = 1"],
    ["public.empty has no columns to copy", "INSERT INTO empty DEFAULT VALUES"],
  ])(
    "refuses, leaving the snapshot as it was: %s",
    async (reason, sql) => {
      await run(BASE, "CREATE TABLE empty ()");
      await run(SNAPSHOT, "CREATE TABLE empty ()");
      if (sql.includes("ALWAYS")) {
        await run(BASE, "ALTER TABLE users ENABLE ALWAYS TRIGGER audited");
      }
      point = await sync().readPoint(BASE);
      const before = await contents(SNAPSHOT);
      await run(BASE, sql);
      await expect(update()).rejects.toThrow(reason);
      expect(await contents(SNAPSHOT)).toEqual(before);
    },
    60_000
  );

  it("refuses after an update of an extension, which the dump of a schema does not tell", async () => {
    await run(BASE, "CREATE EXTENSION pg_stat_statements VERSION '1.7'");
    point = await sync().readPoint(BASE);
    // It ends with the schema. The transaction id before that is the server's, which moves by itself.
    const schemaOf = (text: string): string | undefined => text.split("/").at(-1);
    expect(schemaOf(await sync().readPoint(BASE))).toBe(schemaOf(point));
    await run(BASE, "ALTER EXTENSION pg_stat_statements UPDATE TO '1.8'");
    await expect(update()).rejects.toThrow("base's schema changed");
  }, 60_000);

  it("refuses when base was dropped and created again", async () => {
    await run("postgres", `DROP DATABASE ${BASE} WITH (FORCE)`);
    await run("postgres", `CREATE DATABASE ${BASE}`);
    await run(BASE, SCHEMA);
    await expect(update()).rejects.toThrow("base was replaced");
  }, 60_000);

  it("refuses for a role that can't silence triggers", async () => {
    const url = new URL(uriFor(BASE));
    url.username = "plain";
    url.password = "plain";
    await expect(sync(url.toString()).update(BASE, SNAPSHOT, point)).rejects.toThrow("needs a superuser");
  }, 60_000);

  it("gives up on a lock that stays, and works in a database without tables", async () => {
    const migration = await connect(BASE);
    await migration.query("BEGIN");
    await migration.query("LOCK TABLE users IN ACCESS EXCLUSIVE MODE");
    await expect(sync().update(BASE, SNAPSHOT, point)).rejects.toThrow(/lock timeout/);
    await migration.end();

    await run(BASE, "DROP SCHEMA public CASCADE");
    await run(SNAPSHOT, "DROP SCHEMA public CASCADE");
    point = await sync().readPoint(BASE);
    await update();
  }, 60_000);
});
