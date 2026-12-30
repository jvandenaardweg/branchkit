/**
 * Finding the table in which Drizzle notes its migrations, on a real Postgres via testcontainers. Docker required; skipped without it.
 */
import { createHash } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { StartedPostgreSqlContainer } from "@testcontainers/postgresql";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { computeDataDiff } from "../data-diff";
import type { PgConnector } from "../pg-ports";
import { hasDocker, serverIn, startPostgres } from "../testing/postgres-container";
import { writeFiles } from "../testing/write-files";
import { compareDrizzleLogs, DrizzleMigrationAdapter, findDrizzleLogs, isDrizzleLogShape } from "./drizzle";

const suite = hasDocker() ? describe : describe.skip;

suite("the table in which Drizzle notes its migrations, on a real Postgres", () => {
  let container: StartedPostgreSqlContainer;
  let connector: PgConnector;
  let dir: string;

  const [OLD, NEW] = ["(id serial PRIMARY KEY, hash text NOT NULL, created_at bigint", ", name text, applied_at timestamptz DEFAULT now()"];
  const [SQL, WHEN, NAME] = ["CREATE TABLE sale ();", Date.UTC(2026, 0, 2, 12, 0, 0, 345), "0000_sale"];
  const HASH = createHash("sha256").update(SQL).digest("hex");
  const [own, other] = [new DrizzleMigrationAdapter(), new DrizzleMigrationAdapter("packages/b/drizzle")];
  const run = (sql: string, db = "one"): Promise<unknown> => connector.withClient(db, (client) => client.query(sql));
  const applied = (dirs = [dir]): Promise<string[] | null> => own.listAppliedMigrations(connector, "one", dirs);

  const findAll = (...folders: DrizzleMigrationAdapter[]) =>
    findDrizzleLogs(connector, ["one", "two"], () => Promise.all(folders.map((folder) => folder.readLocal([dir]))));

  const find = async (...folders: DrizzleMigrationAdapter[]) => {
    const { logs, unsure } = await findAll(...folders);

    return { logs, unsure };
  };

  /** Makes a folder with a migration for each of `whens`. */
  const write = (folder: string, sql: string, ...whens: number[]): Promise<string> =>
    writeFiles(join(dir, folder), {
      [`${NAME}.sql`]: sql,
      "meta/_journal.json": JSON.stringify({ entries: whens.map((when, idx) => ({ idx, tag: NAME, when })) }),
    });

  beforeAll(async () => {
    container = await startPostgres(13);
    ({ connector } = serverIn(container));
    dir = await mkdtemp(join(tmpdir(), "branchkit-logs-"));
    await write("drizzle", SQL, WHEN);
  }, 120_000);

  beforeEach(async () => {
    for (const db of ["one", "two"]) {
      await run(`DROP DATABASE IF EXISTS ${db} WITH (FORCE)`, "postgres");
      await run(`CREATE DATABASE ${db}`, "postgres");
    }
  });

  afterAll(async () => {
    await container?.stop();
    await rm(dir, { force: true, recursive: true });
  });

  it.each([
    ["by what is in the migration", `hash, created_at) VALUES ('${HASH}', 1)`],
    ["by its time, once its file was changed", `hash, created_at) VALUES ('other', ${WHEN})`],
  ])("is known %s, whatever its name", async (_, row) => {
    await run(`CREATE SCHEMA "The ""log"""; CREATE TABLE "The ""log"""."a.b" ${OLD}); INSERT INTO "The ""log"""."a.b" (${row}`);
    // With more in it, but nothing that is known.
    await run(`CREATE TABLE file ${OLD}); INSERT INTO file (hash, created_at) SELECT md5(g::text), g FROM generate_series(1, 9) g`);
    expect(await applied()).toEqual([NAME]);
    expect(await find(own)).toEqual({ logs: [{ schema: 'The "log"', table: "a.b" }], unsure: [] });

    expect(await own.listPassedOver(connector, "one", [NAME], [dir])).toEqual(
      row.includes(String(WHEN))
        ? [expect.objectContaining({ record: expect.stringContaining(`INSERT INTO "The ""log"""."a.b" (hash`) })]
        : []
    );
  });

  it("is known by the name that 1.0 notes, and says that there was an upgrade", async () => {
    await run(`CREATE TABLE done ${OLD}${NEW}); INSERT INTO done (hash, created_at, name) VALUES ('other', 1, '20260102120000_sale')`);
    expect(await applied()).toEqual([NAME]);
    const onto = { baseDbName: "two", lacksUpgrade: true, migrations: [NAME] };

    expect(await own.listAppliedMigrations(connector, "one", [dir], onto)).toEqual(["the upgrade to Drizzle Kit 1.0", NAME]);

    await run(
      `CREATE TABLE done ${OLD}${NEW}); INSERT INTO done (hash, created_at, name) VALUES ('other', 1, '20260102120000_sale')`,
      "two"
    );

    expect(await own.listAppliedMigrations(connector, "one", [dir], onto)).toEqual([NAME]);
  });

  it("is Drizzle's own one unless another has more of the migrations, or as many and more besides", async () => {
    await run(`CREATE SCHEMA drizzle; CREATE TABLE drizzle.__drizzle_migrations ${OLD}); CREATE TABLE done ${OLD})`);
    await run(`INSERT INTO drizzle.__drizzle_migrations (hash, created_at) VALUES ('old', 5); INSERT INTO done (hash) VALUES ('new')`);
    expect(await applied()).toEqual(["old"]);
    await run(`INSERT INTO done (hash, created_at) VALUES ('${HASH}', ${WHEN})`);
    expect(await applied()).toEqual(["new", NAME]);
    await run(`INSERT INTO drizzle.__drizzle_migrations (hash, created_at) VALUES ('${HASH}', ${WHEN})`);
    expect(await applied()).toEqual(["old", NAME]);
    await run(`INSERT INTO done (hash) VALUES ('newer')`);
    expect(await applied()).toEqual(["new", NAME, "newer"]);

    // No longer in use, but no data either.
    expect(await find(own)).toEqual({
      logs: [
        { schema: "public", table: "done" },
        { schema: "drizzle", table: "__drizzle_migrations" },
      ],
      unsure: [],
    });
  });

  it("is found by the folder of either checkout, when that is not known", async () => {
    await run(`CREATE TABLE done ${OLD})`, "two");
    await run(`CREATE TABLE done ${OLD}); INSERT INTO done (hash, created_at) VALUES ('${HASH}', ${WHEN})`);
    const without = join(dir, "packages");

    expect(await compareDrizzleLogs(connector, "two", "one", [without, dir])).toEqual([`only on one: ${HASH.slice(0, 12)}`]);
    expect(await compareDrizzleLogs(connector, "two", "one", [without])).toEqual([]);
  });

  it("is not a backup that somebody made of it", async () => {
    await run(`CREATE TABLE done ${OLD}); INSERT INTO done (hash, created_at) VALUES ('${HASH}', ${WHEN})`);
    await run("CREATE TABLE a_backup AS TABLE done; INSERT INTO a_backup TABLE done");
    expect(await applied()).toEqual([NAME]);
    await run("DELETE FROM done");
    expect(await applied()).toEqual([]);
  });

  it("is not one that this user can't read, or that another connection has for itself", async () => {
    const row = `(hash, created_at) VALUES ('${HASH}', ${WHEN})`;

    await run("DROP ROLE IF EXISTS reader; CREATE ROLE reader", "postgres");
    await run(`CREATE TABLE done ${OLD}); INSERT INTO done ${row}; GRANT SELECT ON done TO reader; CREATE TABLE a_shut ${OLD})`);
    await run(`CREATE SCHEMA a_shut; CREATE TABLE a_shut.log ${OLD}); GRANT SELECT ON a_shut.log TO reader`);
    await run("ALTER DATABASE one SET role = reader");
    expect(await applied()).toEqual([NAME]);
    await run("ALTER DATABASE one RESET role", "postgres");

    await connector.withClient("one", async (client) => {
      await client.query(`CREATE TEMPORARY TABLE a_log ${OLD})`);
      expect(await applied()).toEqual([NAME]);
    });
  });

  it("can be missing for one of the folders, and then another table can be that one", async () => {
    const sha = "f".repeat(64);

    await write("packages/b/drizzle", "CREATE TABLE tax ();", 7);
    await run(`CREATE SCHEMA drizzle; CREATE TABLE drizzle.__drizzle_migrations ${OLD}); CREATE TABLE b ${OLD})`);
    await run(`INSERT INTO b (hash) VALUES ('${sha}')`);
    // Drizzle's own one is empty.
    expect(await find(own)).toEqual({ logs: [], unsure: [{ schema: "public", table: "b" }] });
    await run(`INSERT INTO drizzle.__drizzle_migrations (hash, created_at) VALUES ('${HASH}', ${WHEN})`);
    expect((await find(own)).unsure).toEqual([]);
    expect((await find(own, other)).unsure).toEqual([{ schema: "public", table: "b" }]);
  });

  it("can be another one for each folder, and in one of the databases only", async () => {
    await write("packages/b/drizzle", "CREATE TABLE tax ();", 7);
    await run(`CREATE TABLE a ${OLD}); INSERT INTO a (hash, created_at) VALUES ('${HASH}', ${WHEN})`);
    await run(`CREATE TABLE b ${OLD}); INSERT INTO b (hash, created_at) VALUES ('x', 7)`, "two");
    const [a, b] = ["a", "b"].map((table) => ({ schema: "public", table }));

    expect(await find(own, other)).toEqual({ logs: [a, b], unsure: [] });
    expect(await find(other)).toEqual({ logs: [b], unsure: [] });

    // Drizzle's own one is always there. Another one only with a migration that is known.
    await run(`CREATE SCHEMA drizzle; CREATE TABLE drizzle.__drizzle_migrations ${OLD})`);

    expect((await findAll(own, other)).all).toEqual([
      { folder: 0, others: ["public.b", "drizzle.__drizzle_migrations"], own: ["public.a"] },
      { folder: 1, others: ["public.a", "drizzle.__drizzle_migrations"], own: ["public.b"] },
      { folder: 0, others: ["public.a", "public.b"], own: ["drizzle.__drizzle_migrations"] },
    ]);

    expect((await findAll(other)).all).toEqual([
      { folder: 0, others: ["drizzle.__drizzle_migrations"], own: ["public.b"] },
      { folder: 0, others: ["public.b"], own: ["drizzle.__drizzle_migrations"] },
    ]);
  });

  it("can be of several folders, and is first of all of the one with the most in it", async () => {
    const most = new DrizzleMigrationAdapter("packages/c/drizzle");

    await write("packages/c/drizzle", "CREATE TABLE stock ();", 7, 8, 9);
    await run(`CREATE TABLE done ${OLD}); INSERT INTO done (hash, created_at) VALUES ('${HASH}', ${WHEN}), ('x', 7), ('y', 8), ('z', 9)`);
    // One of the two ran nothing on the other database yet.
    await run(`CREATE TABLE done ${OLD}); INSERT INTO done (hash, created_at) VALUES ('${HASH}', ${WHEN})`, "two");

    expect((await findAll(own, most)).all).toEqual([{ folder: 1, others: [], own: ["public.done"] }]);
  });

  it("can have another name in each database, also when one of them has Drizzle's own", async () => {
    const log = `${OLD}); INSERT INTO log (hash, created_at) VALUES ('${HASH}', ${WHEN})`;

    await write("packages/b/drizzle", "CREATE TABLE tax ();", 7);
    await run(`CREATE SCHEMA drizzle; CREATE TABLE drizzle.__drizzle_migrations ${log.replace("log", "drizzle.__drizzle_migrations")}`);
    await run(`CREATE TABLE log ${log}, ('x', 7)`, "two");
    expect((await findAll(own, other)).all).toEqual([{ folder: 0, others: [], own: ["drizzle.__drizzle_migrations", "public.log"] }]);
    // As when somebody copied it, and nothing is noted in the old one anymore.
    await run("CREATE SCHEMA drizzle; CREATE TABLE drizzle.__drizzle_migrations AS TABLE log LIMIT 1", "two");
    await run("ALTER TABLE drizzle.__drizzle_migrations ALTER id SET DEFAULT 1", "two");
    expect((await findAll(other, own)).all).toHaveLength(1);
  });

  it("can be told, and then it is no other one, also where a database lacks it", async () => {
    await run(`CREATE SCHEMA drizzle; CREATE TABLE drizzle.__drizzle_migrations ${OLD}); CREATE TABLE done ${OLD})`);
    await run(`INSERT INTO done (hash, created_at) VALUES ('${HASH}', ${WHEN})`);

    for (const [tables, names] of [
      [{ others: [], own: ["public.done"] }, [NAME]],
      [{ others: ["public.done"], own: ["drizzle.__drizzle_migrations"] }, []],
      [{ others: ["public.done"], own: ["public.gone"] }, []],
      // From before the project gave it another name.
      [{ others: [], own: ["public.gone"] }, [NAME]],
      [{ others: [], own: ["public.gone", "drizzle.__drizzle_migrations"] }, []],
      [{ others: [], own: ["drizzle.__drizzle_migrations", "public.done"] }, [NAME]],
    ] as const) {
      const told = new DrizzleMigrationAdapter(undefined, undefined, { tables });

      expect(await told.listAppliedMigrations(connector, "one", [dir])).toEqual(names);
    }
  });

  it("can't be told when it has nothing that is known, and is no table with other hashes, columns or rights, and no big one", async () => {
    const sha = "f".repeat(64);

    await run(
      `CREATE TABLE log ${OLD}); INSERT INTO log (hash) VALUES ('${sha}'); CREATE TABLE file ${OLD}); INSERT INTO file (hash) VALUES ('abc')`
    );

    await run(`CREATE TABLE more ${OLD}, more int); INSERT INTO more (hash) VALUES ('${sha}'); CREATE VIEW seen AS TABLE log`);
    await run(`CREATE TABLE big ${OLD}); INSERT INTO big (hash) SELECT '${sha}' FROM generate_series(1, 200000)`);
    expect(await applied()).toEqual([]);

    for (const folders of [[own], []]) {
      expect(await find(...folders)).toEqual({ logs: [], unsure: [{ schema: "public", table: "log" }] });
    }
  });

  it("does not ask for the folders when there is no other table that can be one", async () => {
    const fail = (): never => {
      throw new Error("asked");
    };

    expect(await findDrizzleLogs(connector, ["one", "two"], fail)).toEqual({ all: [], logs: [], unsure: [] });
  });

  it("is left out of a comparison", async () => {
    const without = [{ schema: "public", table: "done" }];

    await run(`CREATE TABLE done ${OLD}); CREATE TABLE sale (id int PRIMARY KEY)`);
    expect((await computeDataDiff(connector, "one", "two", { without })).summary.tables.map(({ ref }) => ref.table)).toEqual(["sale"]);
  });

  it("is told by all of its columns", () => {
    expect(isDrizzleLogShape(["id integer", "hash text", "created_at bigint"])).toBe(true);
    expect(isDrizzleLogShape(["id integer", "hash text", "created_at bigint", "name text"])).toBe(false);
  });
});
