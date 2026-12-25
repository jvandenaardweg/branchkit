/**
 * Integration tests that run {@link ./worktree-ops} against a REAL Postgres server
 * spun up with testcontainers. Unlike the FakePg unit tests, these exercise the
 * actual SQL, `CREATE DATABASE … TEMPLATE` semantics, `pg_dump | pg_restore`
 * streaming, provenance comment round-trips, and collation repair end-to-end — so a
 * statement that is syntactically wrong or semantically off surfaces here, not in
 * production.
 *
 * Docker is required. When it is unavailable the whole suite is skipped (so
 * Docker-less CI stays green); the fast FakePg suites remain the coverage floor.
 */
import type { StartedPostgreSqlContainer } from "@testcontainers/postgresql";
import { Client } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { NoneAdapter } from "./adapters/none";
import type { OnEvent, PgConnector, PgToolRunner, SnapshotSync, SqlClient, WorktreeOpEvent } from "./pg-ports";
import { readDbWriteCount, readSnapshotDataFreshness } from "./snapshot-freshness";
import { interceptQueries } from "./testing/fake-pg";
import { hasDocker, serverIn, startPostgres } from "./testing/postgres-container";
import { defaultNamingForBase, type NamingConfig, shadowDbNameFor } from "./worktree-naming";
import {
  backupBase,
  createWorktreeDb,
  dropCheckpointsOf,
  dropWorktreeDb,
  ensureShadowDb,
  ensureWorktreeDb,
  forkWorktreeDb,
  listManagedDbs,
  listStartCopies,
  listWorktreeDbs,
  promoteWorktreeDb,
  purgeProjectDbs,
  readDbMeta,
  refreshSnapshot,
  repairCollation,
  restoreBackupDb,
  restoreCheckpoint,
  saveCheckpoint,
  setWorktreeDbProtected,
  type WorktreeOpsContext,
} from "./worktree-ops";

const TIMEOUT = 60_000;
const NAMING: NamingConfig = { backupInfix: "_bak_", baseDbName: "itest_base", devDbPrefix: "itest_dev_", snapshotDbName: "itest_snap" };

const suite = hasDocker() ? describe : describe.skip;

suite("worktree-ops against a real Postgres (testcontainers)", () => {
  let container: StartedPostgreSqlContainer;
  let connector: PgConnector;
  let tools: PgToolRunner;
  let uriFor: (db: string) => string;

  beforeAll(async () => {
    container = await startPostgres(16);
    ({ connector, tools, uriFor } = serverIn(container));
  }, 120_000);

  afterAll(async () => {
    await container?.stop();
  }, 120_000);

  async function run(db: string, sql: string, values?: unknown[]): Promise<Record<string, unknown>[]> {
    return connector.withClient(db, async (client) => (await client.query(sql, values)).rows);
  }

  async function dbExists(name: string): Promise<boolean> {
    return (await run("postgres", "SELECT 1 FROM pg_database WHERE datname = $1", [name])).length > 0;
  }

  async function widgetCount(db: string): Promise<number> {
    return Number((await run(db, "SELECT count(*)::int AS c FROM widget"))[0].c);
  }

  async function dropAllItest(): Promise<void> {
    const rows = await run("postgres", "SELECT datname FROM pg_database WHERE datname ~ '^(start_)?itest_'");
    for (const row of rows) {
      await run("postgres", `DROP DATABASE IF EXISTS "${row.datname}" WITH (FORCE)`);
    }
  }

  async function makeBaseWithData(base: string): Promise<void> {
    await run("postgres", `CREATE DATABASE "${base}"`);
    await run(base, "CREATE TABLE widget (id int); INSERT INTO widget VALUES (1), (2), (3);");
  }

  function makeCtx(naming: NamingConfig = NAMING): { ctx: WorktreeOpsContext; events: WorktreeOpEvent[] } {
    const events: WorktreeOpEvent[] = [];
    const onEvent: OnEvent = (event) => events.push(event);
    return { ctx: { connector, migrations: new NoneAdapter(), naming, onEvent, tools }, events };
  }

  beforeEach(async () => {
    await dropAllItest();
    await makeBaseWithData(NAMING.baseDbName);
  }, TIMEOUT);

  it(
    "refreshSnapshot builds a snapshot carrying the base data and provenance",
    async () => {
      const { ctx } = makeCtx();
      await refreshSnapshot(ctx);
      expect(await dbExists("itest_snap")).toBe(true);
      expect(await widgetCount("itest_snap")).toBe(3);
      expect(await readDbMeta(connector, "itest_snap")).toHaveProperty("snapshotAt");
    },
    TIMEOUT
  );

  it(
    "refreshSnapshot swaps the new copy in and records base's writes, so later writes read as stale",
    async () => {
      const { ctx } = makeCtx();
      // Statistics reach pg_stat_database when the writing backend flushes them (at
      // the latest when it exits) — wait for them rather than race them.
      const settle = async (predicate: () => Promise<boolean>): Promise<void> => {
        for (let i = 0; i < 50 && !(await predicate()); i++) {
          await new Promise((resolve) => setTimeout(resolve, 100));
        }
      };
      await settle(async () => Number(await readDbWriteCount(connector, "itest_base")) >= 3);
      await refreshSnapshot(ctx);
      await refreshSnapshot(ctx); // over an existing snapshot: drop + rename
      expect(await dbExists("itest_snap_next")).toBe(false);
      expect(await widgetCount("itest_snap")).toBe(3);
      expect(await readSnapshotDataFreshness(connector, NAMING)).toMatchObject({ state: "fresh" });

      await run("itest_base", "INSERT INTO widget VALUES (4), (5);");
      await settle(async () => (await readSnapshotDataFreshness(connector, NAMING))?.state === "stale");
      expect(await readSnapshotDataFreshness(connector, NAMING)).toMatchObject({ changedRows: 2, state: "stale" });
    },
    TIMEOUT
  );

  it(
    "createWorktreeDb clones the snapshot's data and stamps provenance",
    async () => {
      const { ctx } = makeCtx();
      await refreshSnapshot(ctx);
      await createWorktreeDb(ctx, "itest_dev_feature");
      expect(await widgetCount("itest_dev_feature")).toBe(3);
      expect(await readDbMeta(connector, "itest_dev_feature")).toMatchObject({ clonedFrom: "itest_snap" });
    },
    TIMEOUT
  );

  it(
    "ensureWorktreeDb is idempotent and preserves branch-local data on the second call",
    async () => {
      const { ctx } = makeCtx();
      await refreshSnapshot(ctx);
      await ensureWorktreeDb(ctx, "itest_dev_keep");
      await run("itest_dev_keep", "INSERT INTO widget VALUES (99)");
      await ensureWorktreeDb(ctx, "itest_dev_keep"); // must not re-clone
      expect(await widgetCount("itest_dev_keep")).toBe(4);
    },
    TIMEOUT
  );

  it(
    "dropWorktreeDb removes the clone and its shadow",
    async () => {
      const { ctx } = makeCtx();
      await refreshSnapshot(ctx);
      await ensureWorktreeDb(ctx, "itest_dev_drop");
      await ensureShadowDb(ctx, "itest_dev_drop");
      expect(await dbExists(shadowDbNameFor("itest_dev_drop"))).toBe(true);
      await dropWorktreeDb(ctx, "itest_dev_drop");
      expect(await dbExists("itest_dev_drop")).toBe(false);
      expect(await dbExists(shadowDbNameFor("itest_dev_drop"))).toBe(false);
    },
    TIMEOUT
  );

  it(
    "backupBase + restoreBackupDb round-trips base data",
    async () => {
      const { ctx } = makeCtx();
      await refreshSnapshot(ctx);
      await run("itest_base", "INSERT INTO widget VALUES (100)"); // base now has 4 rows
      const backup = await backupBase(ctx);
      expect(await widgetCount(backup)).toBe(4);
      await run("itest_base", "DELETE FROM widget"); // corrupt base
      // Cross a second boundary so the restore's preservation backup gets a distinct
      // timestamp from the backup being restored (the tool refuses a same-second clash).
      await new Promise((resolve) => setTimeout(resolve, 1100));
      await restoreBackupDb(ctx, backup, "/main");
      expect(await widgetCount("itest_base")).toBe(4);
      expect(await readDbMeta(connector, "itest_base")).toMatchObject({ restoredFrom: backup });
    },
    TIMEOUT
  );

  it(
    "promoteWorktreeDb replaces base and snapshot with the source's data",
    async () => {
      const { ctx } = makeCtx();
      await refreshSnapshot(ctx);
      await createWorktreeDb(ctx, "itest_dev_promote");
      await run("itest_dev_promote", "INSERT INTO widget VALUES (7), (8)"); // source has 5 rows
      await promoteWorktreeDb(ctx, { mainWorktreePath: "/main", source: "itest_dev_promote", worktreePath: "/wt" });
      expect(await widgetCount("itest_base")).toBe(5);
      expect(await widgetCount("itest_snap")).toBe(5);
      expect(await readDbMeta(connector, "itest_base")).toMatchObject({ promotedFrom: "itest_dev_promote" });
      expect(await readDbMeta(connector, "itest_dev_promote")).toHaveProperty("lastPromotedAt");
      // The restore's own writes into base must not make the new snapshot read as stale.
      await new Promise((resolve) => setTimeout(resolve, 1500));
      expect(await readSnapshotDataFreshness(connector, NAMING)).toMatchObject({ state: "fresh" });
    },
    TIMEOUT
  );

  it(
    "a promote leaves base in use until the swap, then makes the old base itself the backup",
    async () => {
      const { ctx } = makeCtx();
      await createWorktreeDb(ctx, "itest_dev_promote");
      const [before] = await run("postgres", "SELECT oid FROM pg_database WHERE datname = 'itest_base'");
      const app = new Client({ connectionString: uriFor("itest_base") });
      app.on("error", () => {}); // The swap disconnects it.
      await app.connect();
      let written: Promise<unknown> | undefined;
      const onEvent: OnEvent = (event) => {
        if (event.type === "step:done" && event.step === "copy-base") {
          written = app.query("INSERT INTO widget VALUES (1000)");
        }
      };

      const backup = await promoteWorktreeDb(
        { ...ctx, onEvent },
        { mainWorktreePath: "/main", source: "itest_dev_promote", worktreePath: "/wt" }
      );
      await expect(written).resolves.toMatchObject({ rowCount: 1 });
      await app.end().catch(() => {});

      const after = await run("postgres", "SELECT oid FROM pg_database WHERE datname = $1", [backup]);
      expect(after).toEqual([before]);
      expect(await widgetCount("itest_base")).toBe(3);
      expect(await widgetCount(backup as string)).toBe(4);
      expect(await dbExists("itest_snap_next_base")).toBe(false);
      expect(await dbExists("itest_snap_next")).toBe(false);
    },
    TIMEOUT
  );

  it(
    "a swap that fails at its last statement leaves base, its rows and its name as they were",
    async () => {
      const { ctx, events } = makeCtx();
      await createWorktreeDb(ctx, "itest_dev_promote");
      await run("itest_dev_promote", "INSERT INTO widget VALUES (7)");
      const failing = interceptQueries(connector, (query, text, values) =>
        query(text.includes('RENAME TO "itest_base"') ? `${text} ALTER DATABASE "itest_none" RENAME TO "itest_x";` : text, values)
      );

      await expect(
        promoteWorktreeDb({ ...ctx, connector: failing }, { mainWorktreePath: "/main", source: "itest_dev_promote", worktreePath: "/wt" })
      ).rejects.toThrow(/"itest_none" does not exist/);

      expect(await widgetCount("itest_base")).toBe(3);
      const names = (await run("postgres", "SELECT datname FROM pg_database WHERE datname LIKE 'itest%' ORDER BY 1")).map(
        (row) => row.datname
      );
      expect(names).toEqual(["itest_base", "itest_dev_promote", "itest_snap"]);
      expect(events.find((event) => event.type === "error")?.data).toMatch(/itest_base was not replaced/);
    },
    TIMEOUT
  );

  it(
    "a promote refuses a base whose backup could not be restored, or that has a subscription",
    async () => {
      const { ctx } = makeCtx();
      await createWorktreeDb(ctx, "itest_dev_promote");
      const promote = () => promoteWorktreeDb(ctx, { mainWorktreePath: "/main", source: "itest_dev_promote", worktreePath: "/wt" });

      await run("postgres", "UPDATE pg_database SET datcollversion = '0.1' WHERE datname = 'itest_base'");
      await expect(promote()).rejects.toMatchObject({
        code: "OLD_COLLATION",
        message: expect.stringMatching(/collation library changed since itest_base was made/),
      });
      await repairCollation(ctx);

      await run(
        "itest_base",
        "CREATE SUBSCRIPTION itest_sub CONNECTION 'dbname=none' PUBLICATION p WITH (connect = false, slot_name = NONE)"
      );
      await expect(promote()).rejects.toMatchObject({
        code: "HAS_SUBSCRIPTION",
        message: expect.stringMatching(/itest_base has the logical replication subscription "itest_sub"/),
      });
      await run("itest_base", "DROP SUBSCRIPTION itest_sub");

      await expect(promote()).resolves.toMatch(/^itest_base_bak_/);
    },
    TIMEOUT
  );

  it(
    "repairCollation reindexes and refreshes the collation version without data loss",
    async () => {
      const { ctx } = makeCtx();
      await repairCollation(ctx);
      expect(await widgetCount("itest_base")).toBe(3);
    },
    TIMEOUT
  );

  it(
    "setWorktreeDbProtected blocks a drop until the pin is removed",
    async () => {
      const { ctx } = makeCtx();
      await refreshSnapshot(ctx);
      await ensureWorktreeDb(ctx, "itest_dev_pinned");
      await setWorktreeDbProtected(connector, NAMING, "itest_dev_pinned", true);
      await expect(dropWorktreeDb(ctx, "itest_dev_pinned")).rejects.toThrow(/protected/);
      await setWorktreeDbProtected(connector, NAMING, "itest_dev_pinned", false);
      await dropWorktreeDb(ctx, "itest_dev_pinned");
      expect(await dbExists("itest_dev_pinned")).toBe(false);
    },
    TIMEOUT
  );

  it.each(["reset", "restore", "drop"] as const)(
    "a pin that is set during a %s stops it",
    async (operation) => {
      const { ctx } = makeCtx();
      const branch = "itest_dev_pin_race";
      await createWorktreeDb(ctx, branch);
      await saveCheckpoint(ctx, branch, operation);
      await run(branch, "INSERT INTO widget VALUES (4)");
      const pin = () => setWorktreeDbProtected(connector, NAMING, branch, true);
      const pinsInCopy = interceptQueries(connector, async (query, text, values) => {
        if (/^CREATE DATABASE .* TEMPLATE/.test(text)) {
          await pin();
        }
        return query(text, values);
      });
      const pinsInWait: WorktreeOpsContext["withLock"] = async (key, fn) => {
        await (key.endsWith(branch) && pin());
        return fn();
      };
      const operations = {
        drop: () => dropWorktreeDb({ ...ctx, withLock: pinsInWait }, branch),
        reset: () => createWorktreeDb({ ...ctx, connector: pinsInCopy }, branch),
        restore: () => restoreCheckpoint({ ...ctx, connector: pinsInCopy }, branch, operation),
      };
      await expect(operations[operation]()).rejects.toThrow(/it is protected/);
      expect(await widgetCount(branch)).toBe(4);
      expect((await readDbMeta(connector, branch)).protectedAt).toBeTruthy();
      expect(await dbExists("itest_snap_next")).toBe(false);
      await dropCheckpointsOf(ctx, branch);
    },
    TIMEOUT
  );

  it(
    "listWorktreeDbs / listManagedDbs enumerate the namespace, and purge leaves base",
    async () => {
      const { ctx } = makeCtx();
      await refreshSnapshot(ctx);
      await ensureWorktreeDb(ctx, "itest_dev_a");
      await ensureWorktreeDb(ctx, "itest_dev_b");
      expect(await listWorktreeDbs(connector, NAMING)).toEqual(["itest_dev_a", "itest_dev_b"]);
      const managed = (await listManagedDbs(connector, NAMING)).map((m) => m.name);
      expect(managed).toEqual(expect.arrayContaining(["itest_snap", "itest_dev_a", "itest_dev_b"]));
      expect(managed).not.toContain("itest_base");
      await purgeProjectDbs(ctx);
      expect(await dbExists("itest_dev_a")).toBe(false);
      expect(await dbExists("itest_snap")).toBe(false);
      expect(await dbExists("itest_base")).toBe(true); // base always survives
    },
    TIMEOUT
  );

  it(
    "backs up a project with a long (>= 45 char) base DB name within the identifier limit",
    async () => {
      // Regression for the backupDbName length-cap fix: end-to-end proof that a long
      // base produces a <= 63-char backup that Postgres accepts and can be found again.
      const longBase = `itest_${"x".repeat(45)}`; // 51 chars, a valid identifier
      await run("postgres", `CREATE DATABASE "${longBase}"`);
      await run(longBase, "CREATE TABLE widget (id int); INSERT INTO widget VALUES (1);");
      const naming = defaultNamingForBase(longBase);
      const { ctx } = makeCtx(naming);
      const backup = await backupBase(ctx);
      expect(backup.length).toBeLessThanOrEqual(63);
      expect(await dbExists(backup)).toBe(true);
      expect(await widgetCount(backup)).toBe(1);
      // Discoverable via the same truncated prefix listManagedDbs uses.
      expect((await listManagedDbs(connector, naming)).map((m) => m.name)).toContain(backup);
    },
    TIMEOUT
  );

  it(
    "keeps the data a branch began with: copied before an update in place, renamed when the snapshot is replaced",
    async () => {
      const { ctx } = makeCtx();
      const snapshotSync: SnapshotSync = {
        check: () => Promise.resolve(null),
        readPoint: () => Promise.resolve("point"),
        readStartPoint: () => Promise.resolve("server/1"),
        update: async (_from, to) => {
          await run(to, "INSERT INTO widget VALUES (4)");
          return "point";
        },
      };
      ctx.snapshotSync = snapshotSync;
      await createWorktreeDb(ctx, "itest_dev_a");
      await createWorktreeDb(ctx, "itest_dev_b");
      // Someone looking at the snapshot is disconnected, or it could be neither copied nor renamed.
      const looking = new Client({ connectionString: uriFor("itest_snap") });
      looking.on("error", () => {});
      await looking.connect();
      await refreshSnapshot(ctx);

      const copies = await listStartCopies(connector, NAMING);
      expect(copies.map(({ usedBy }) => usedBy)).toEqual(expect.arrayContaining([["itest_dev_a"], ["itest_dev_b"]]));
      const countFor = async (db: string): Promise<number> =>
        widgetCount(copies.find(({ usedBy }) => usedBy.includes(db))?.dbName as string);
      expect([await countFor("itest_dev_a"), await countFor("itest_dev_b"), await widgetCount("itest_snap")]).toEqual([3, 4, 3]);

      await dropWorktreeDb(ctx, "itest_dev_a");
      await dropWorktreeDb(ctx, "itest_dev_b");
      expect(await listStartCopies(connector, NAMING)).toEqual([]);
      await looking.end();
    },
    TIMEOUT
  );

  it(
    "a branch is replaced once its copy is there: a checkpoint Postgres won't copy leaves it alone, and such a snapshot is made again",
    async () => {
      const { ctx } = makeCtx();
      await createWorktreeDb(ctx, "itest_dev_a");
      await saveCheckpoint(ctx, "itest_dev_a", "before");
      await run("itest_dev_a", "INSERT INTO widget VALUES (4)");
      // As after an update of the server's image. Postgres reads it when it copies.
      const outdated = (db: string) => run("postgres", "UPDATE pg_database SET datcollversion = '0.1' WHERE datname = $1", [db]);
      const app = new Client({ connectionString: uriFor("itest_dev_a") });
      app.on("error", () => {});
      await app.connect();

      await outdated("ckpt_itest_dev_a_before");
      await expect(restoreCheckpoint(ctx, "itest_dev_a", "before")).rejects.toThrow(/collation version mismatch/);
      expect(await widgetCount("itest_dev_a")).toBe(4);
      expect((await app.query("SELECT 1")).rows).toHaveLength(1);

      await outdated("itest_snap");
      await createWorktreeDb(ctx, "itest_dev_a");
      expect(await widgetCount("itest_dev_a")).toBe(3);
      await expect(app.query("SELECT 1")).rejects.toThrow();
      const names = (await run("postgres", "SELECT datname FROM pg_database WHERE datname LIKE 'itest%' ORDER BY 1")).map(
        (row) => row.datname
      );
      expect(names).toEqual(["itest_base", "itest_dev_a", "itest_snap"]);
      expect(await readDbMeta(connector, "itest_dev_a")).toMatchObject({ clonedFrom: "itest_snap", kind: "branch" });
      await dropCheckpointsOf(ctx, "itest_dev_a");
    },
    TIMEOUT
  );

  describe("the settings of a database (ALTER DATABASE … SET)", () => {
    const OWN = String.raw`it's \x "q" = 1`;

    /** As Postgres keeps them, after the role they are for: `-` for every role. */
    async function settingsOf(db: string): Promise<string[]> {
      const rows = await run(
        "postgres",
        `SELECT setrole::regrole || ':' || item AS setting FROM pg_db_role_setting, unnest(setconfig) AS item
          WHERE setdatabase = (SELECT oid FROM pg_database WHERE datname = $1)`,
        [db]
      );
      return rows.map(({ setting }) => String(setting)).toSorted();
    }

    beforeAll(() => run("postgres", "CREATE ROLE itest_reader; CREATE ROLE itest_owner LOGIN PASSWORD 'pw' CREATEDB"));

    beforeEach(async () => {
      await run(
        "postgres",
        `ALTER DATABASE itest_base SET search_path TO '$user', 'app space', public;
         ALTER DATABASE itest_base SET "TimeZone" TO 'Asia/Tokyo';
         ALTER DATABASE itest_base SET app.own TO '${OWN.replaceAll("'", "''")}';
         ALTER ROLE itest_reader IN DATABASE itest_base SET search_path TO '';
         ALTER ROLE itest_reader IN DATABASE itest_base SET statement_timeout TO '30s'`
      );
    }, TIMEOUT);

    it(
      "are the base's in a new branch, as they are now, and in a fork, a checkpoint and a backup",
      async () => {
        const { ctx, events } = makeCtx();
        await refreshSnapshot(ctx);
        await run("postgres", "ALTER DATABASE itest_base SET work_mem TO '8MB'");
        const base = await settingsOf("itest_base");
        expect(base).toHaveLength(6);

        await createWorktreeDb(ctx, "itest_dev_a");
        expect(await settingsOf("itest_dev_a")).toEqual(base);
        const [shown] = await run(
          "itest_dev_a",
          "SELECT current_setting('search_path') AS path, current_setting('TimeZone') AS zone, current_setting('app.own') AS own, current_setting('work_mem') AS mem"
        );
        expect(shown).toEqual({ mem: "8MB", own: OWN, path: '"$user", "app space", public', zone: "Asia/Tokyo" });

        await run("postgres", "ALTER DATABASE itest_dev_a RESET work_mem; ALTER DATABASE itest_dev_a SET app.own TO 'branch'");
        const branch = await settingsOf("itest_dev_a");
        await forkWorktreeDb(ctx, "itest_dev_a", "itest_dev_b");
        expect(await settingsOf("itest_dev_b")).toEqual(branch);

        await saveCheckpoint(ctx, "itest_dev_a", "before");
        await run("postgres", "ALTER DATABASE itest_dev_a SET app.own TO 'later'");
        await restoreCheckpoint(ctx, "itest_dev_a", "before");
        expect(await settingsOf("itest_dev_a")).toEqual(branch);
        await dropCheckpointsOf(ctx, "itest_dev_a");

        expect(await settingsOf(await backupBase(ctx))).toEqual(base);
        expect(events.filter(({ data }) => data.startsWith("warning:"))).toEqual([]);
      },
      TIMEOUT
    );

    it(
      "stay on the base when a branch is promoted, with the branch's own over them, and come back with a restore",
      async () => {
        const { ctx } = makeCtx();
        await refreshSnapshot(ctx);
        await createWorktreeDb(ctx, "itest_dev_a");
        const before = await settingsOf("itest_base");
        // The branch has one that differs, one of its own, and lacks one: it can be from before branches had them.
        await run(
          "postgres",
          `ALTER DATABASE itest_dev_a RESET ALL; ALTER DATABASE itest_dev_a SET app.own TO 'branch'; ALTER DATABASE itest_dev_a SET app.added TO '1'`
        );
        const backup = await promoteWorktreeDb(ctx, { mainWorktreePath: "/main", source: "itest_dev_a", worktreePath: "/a" });
        expect(await settingsOf("itest_base")).toEqual(
          ["-:app.added=1", ...before.map((setting) => (setting.startsWith("-:app.own=") ? "-:app.own=branch" : setting))].toSorted()
        );
        expect(await settingsOf(backup as string)).toEqual(before);

        await restoreBackupDb(ctx, backup as string, "/main");
        expect(await settingsOf("itest_base")).toEqual(expect.arrayContaining(before));
      },
      TIMEOUT
    );

    it(
      "that a role may not set are named in a warning, without their value, and the branch is made",
      async () => {
        const { ctx, events } = makeCtx();
        await run("postgres", "ALTER DATABASE itest_base OWNER TO itest_owner");
        await run("itest_base", "ALTER TABLE widget OWNER TO itest_owner");
        const asOwner = async <T>(database: string, fn: (client: SqlClient) => Promise<T>): Promise<T> =>
          connector.withClient(database, async (client) => {
            await client.query("SET SESSION AUTHORIZATION itest_owner");
            return fn(client);
          });
        await refreshSnapshot(ctx);
        await run("postgres", "ALTER DATABASE itest_snap OWNER TO itest_owner");
        await createWorktreeDb({ ...ctx, connector: { withClient: asOwner } }, "itest_dev_a");

        const warnings = events.map(({ data }) => data).filter((data) => data.startsWith("warning:"));
        const lacks = (setting: string, because: string): string =>
          `warning: itest_dev_a does not have the setting ${setting} that itest_base has: permission denied to ${because}`;
        expect(warnings.toSorted()).toEqual([
          lacks("app.own", 'set parameter "app.own"'),
          lacks("search_path of role itest_reader", "alter role"),
          lacks("statement_timeout of role itest_reader", "alter role"),
        ]);
        expect(warnings.join(",")).not.toContain("it's");
        expect(await settingsOf("itest_dev_a")).toEqual(
          (await settingsOf("itest_base")).filter((setting) => /^-:(?:search_path|TimeZone)/.test(setting))
        );
        expect(await widgetCount("itest_dev_a")).toBe(3);
      },
      TIMEOUT
    );
  });
});
