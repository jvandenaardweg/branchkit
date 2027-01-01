/**
 * Integration tests that run {@link ./pg-client} against a REAL Postgres server
 * spun up with testcontainers. Unlike the fake-`pg` unit tests, these exercise the
 * actual catalog SQL — the PG-version-conditional collation columns, the
 * namespace LIKE filter, `shobj_description`, and `pg_database_size()` — plus the
 * real connector/`testConnection` round-trip. This replaces the ad-hoc live
 * "add a project → topology.get" block that the in-app smoke run used to carry.
 *
 * Docker is required. When it is unavailable the whole suite is skipped (so
 * Docker-less CI stays green); the fast fake-`pg` suites remain the coverage floor.
 */
import { type AddressInfo, createServer, type Socket } from "node:net";

import { listManagedDbs, listWorktreeDbsWithMeta } from "@branchkit/core/db-catalog";
import { readDbMeta, readDbMetas } from "@branchkit/core/db-meta";
import { hasDocker, startPostgres } from "@branchkit/core/testing/postgres-container";
import { backupDbPrefix, type NamingConfig } from "@branchkit/core/worktree-naming";
import type { StartedPostgreSqlContainer } from "@testcontainers/postgresql";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  createConnector,
  createDbLock,
  createDbLockHeld,
  type CatalogDb,
  createPooledConnector,
  databaseSizeBytes,
  listDatabases,
  serverMajorVersion,
  testConnection,
} from "./pg-client";

const TIMEOUT = 60_000;

// Distinctive names so the namespace filter is meaningfully exercised.
const NAMING: NamingConfig = {
  backupInfix: "_bak_",
  baseDbName: "branchkit_base",
  devDbPrefix: "branchkit_dev_",
  snapshotDbName: "branchkit_snap",
};

const suite = hasDocker() ? describe : describe.skip;

// The oldest Postgres that Branchkit works with, and the newest: some of what is read here is not there before 15.
suite.each([13, 19])("pg-client against a real Postgres %i (testcontainers)", (major) => {
  let container: StartedPostgreSqlContainer;
  let baseUri: string;

  beforeAll(async () => {
    container = await startPostgres(major);
    baseUri = container.getConnectionUri();

    // Seed the project's namespace plus one unrelated DB the filter must ignore.
    const connector = createConnector(baseUri);

    await connector.withClient("postgres", async (client) => {
      for (const db of [
        NAMING.baseDbName,
        NAMING.snapshotDbName,
        `${NAMING.devDbPrefix}feature`,
        `${backupDbPrefix(NAMING)}20260101000000`,
        "unrelated",
      ]) {
        await client.query(`CREATE DATABASE ${db};`);
      }
    });
  }, 120_000);

  afterAll(async () => {
    await container?.stop();
  }, 120_000);

  it(
    "survives a forced drop of the database it is idle on: only the next query fails",
    async () => {
      const connector = createConnector(baseUri);

      await connector.withClient("postgres", (client) => client.query("CREATE DATABASE dropped_meanwhile;"));

      await expect(
        connector.withClient("dropped_meanwhile", async (client) => {
          await connector.withClient("postgres", (other) => other.query("DROP DATABASE dropped_meanwhile WITH (FORCE);"));

          await new Promise((resolve) => {
            setTimeout(resolve, 200);
          });

          return client.query("SELECT 1");
        })
      ).rejects.toThrow(/connection/i);
    },
    TIMEOUT
  );

  it(
    "the pooled connector retries when the server is gone in the middle of a query, instead of ending the process",
    async () => {
      const connector = createPooledConnector(baseUri);
      let runs = 0;

      try {
        const rows = connector.withClient("postgres", async (client) => {
          runs += 1;
          const query = client.query("SELECT 1 AS one");

          if (runs === 1) {
            (client as unknown as { connection: { stream: Socket } }).connection.stream.destroy();
          }

          return (await query).rows;
        });

        await expect(rows).resolves.toEqual([{ one: 1 }]);
        expect(runs).toBe(2);
      } finally {
        await connector.end();
      }
    },
    TIMEOUT
  );

  it(
    "the pooled connector survives the server closing a connection that nobody uses",
    async () => {
      const connector = createPooledConnector(baseUri);

      const readPid = (): Promise<number> =>
        connector.withClient(
          "postgres",
          async (client) => (await client.query<{ pid: number }>("SELECT pg_backend_pid() AS pid")).rows[0].pid
        );

      try {
        const pid = await readPid();

        expect(await readPid()).toBe(pid);
        await createConnector(baseUri).withClient("postgres", (client) => client.query(`SELECT pg_terminate_backend(${pid})`));
        expect(await readPid()).not.toBe(pid);
      } finally {
        await connector.end();
      }
    },
    TIMEOUT
  );

  it(
    "testConnection reports a reachable, CREATE-DATABASE-capable base DB",
    async () => {
      const result = await testConnection(baseUri, [major]);

      expect(result).toMatchObject({ canCreateDatabase: true, ok: true });
      expect(result.serverVersion).toMatch(new RegExp(`^${major}\\.`));
    },
    TIMEOUT
  );

  it(
    "testConnection refuses a role that can't create databases",
    async () => {
      await createConnector(baseUri).withClient("postgres", (client) => client.query("CREATE ROLE plain LOGIN PASSWORD 'plain'"));
      const url = new URL(baseUri);

      url.username = "plain";
      url.password = "plain";

      expect(await testConnection(url.toString(), [major])).toMatchObject({
        canCreateDatabase: false,
        error: "role cannot CREATE DATABASE — grant it or use a superuser role",
        isSuperuser: false,
        ok: false,
      });
    },
    TIMEOUT
  );

  it(
    "testConnection fails cleanly when the base DB is missing",
    async () => {
      const url = new URL(baseUri);

      url.pathname = "/does_not_exist";
      const result = await testConnection(url.toString());

      expect(result.ok).toBe(false);
      expect(result.error).toContain("does not exist");
    },
    TIMEOUT
  );

  it(
    "listDatabases returns only the project namespace when given naming",
    async () => {
      const connector = createConnector(baseUri);
      const names = (await listDatabases(connector, NAMING)).map((d) => d.name).sort();

      expect(names).toEqual(
        [`${backupDbPrefix(NAMING)}20260101000000`, NAMING.baseDbName, `${NAMING.devDbPrefix}feature`, NAMING.snapshotDbName].sort()
      );
    },
    TIMEOUT
  );

  it(
    "listDatabases without naming lists all non-template DBs (superset incl. unrelated)",
    async () => {
      const connector = createConnector(baseUri);
      const names = (await listDatabases(connector)).map((d) => d.name);

      expect(names).toContain("unrelated");
      expect(names).toContain(NAMING.baseDbName);
      expect(names).not.toContain("template1");
    },
    TIMEOUT
  );

  it(
    "listDatabases reads the provenance comment and size for a namespaced DB",
    async () => {
      const connector = createConnector(baseUri);

      await connector.withClient("postgres", async (client) => {
        await client.query(
          `COMMENT ON DATABASE ${NAMING.snapshotDbName} IS '${JSON.stringify({ snapshotAt: "2026-01-01" }).replace(/'/g, "''")}';`
        );
      });

      const snap = (await listDatabases(connector, NAMING)).find((d) => d.name === NAMING.snapshotDbName);

      expect(snap?.comment).toContain("snapshotAt");
      expect(snap?.sizeBytes).toBeGreaterThan(0);
      const { sizeBytes: _, connections: __, ...rest } = snap as CatalogDb;
      const unmeasured = (await listDatabases(connector, NAMING, { sizes: false })).find((d) => d.name === NAMING.snapshotDbName);

      expect(unmeasured).toMatchObject(rest);
      expect(unmeasured).not.toHaveProperty("sizeBytes");
    },
    TIMEOUT
  );

  it(
    "serverMajorVersion reports the container's major",
    async () => {
      expect(await serverMajorVersion(createConnector(baseUri))).toBe(major);
    },
    TIMEOUT
  );

  it(
    "createDbLock lets the work go on when the server ends the connection of the lock",
    async () => {
      const connector = createConnector(baseUri);
      const holders = "SELECT pid FROM pg_locks WHERE locktype = 'advisory'";

      const work = async (): Promise<string> => {
        const { rows } = await connector.withClient("postgres", (client) =>
          client.query(`SELECT count(pg_terminate_backend(pid))::int AS ended FROM (${holders}) l`)
        );

        expect(rows).toEqual([{ ended: 1 }]);
        await expect.poll(async () => (await connector.withClient("postgres", (client) => client.query(holders))).rows).toEqual([]);

        // Until the connection here has heard of it too.
        await new Promise((resolve) => {
          setTimeout(resolve, 100);
        });

        return "done";
      };

      expect(await createDbLock(baseUri)("snapshot", work, () => expect.fail("nobody else has it"))).toBe("done");
    },
    TIMEOUT
  );

  it(
    "createDbLockHeld sees a lock while another connection holds it, and only the lock of that key",
    async () => {
      const isHeld = createDbLockHeld(createConnector(baseUri));
      // Their hashes have every mix of a first and a second half that is too large for a signed number.
      const keys = ["branchkit:b", "branchkit:shop_snapshot", "branchkit:shop_snapshot_next_bak", "branchkit:e"];

      for (const key of keys) {
        const others = keys.filter((other) => other !== key);

        const whileHeld = await createDbLock(baseUri)(
          key,
          async () => [await isHeld(key), ...(await Promise.all(others.map(isHeld)))],
          () => expect.fail("nobody else has it")
        );

        expect(whileHeld).toEqual([true, false, false, false]);
        await expect.poll(() => isHeld(key)).toBe(false);
      }
    },
    TIMEOUT
  );

  it(
    "createDbLock makes a second holder wait, and releases the lock when the first fails",
    async () => {
      const events: string[] = [];
      const gate = Promise.withResolvers<undefined>();
      const entered = Promise.withResolvers<undefined>();

      const first = createDbLock(baseUri)(
        "snapshot",
        async () => {
          events.push("first");
          entered.resolve(undefined);
          await gate.promise;

          throw new Error("first failed");
        },
        () => events.push("first waited")
      );

      await entered.promise;
      const waiting = Promise.withResolvers<undefined>();

      const second = createDbLock(baseUri)(
        "snapshot",
        () => Promise.resolve(events.push("second")),
        () => {
          events.push("second waits");
          waiting.resolve(undefined);
        }
      );

      await waiting.promise;

      await createDbLock(baseUri)(
        "another",
        () => Promise.resolve(events.push("another")),
        () => events.push("another waited")
      );

      gate.resolve(undefined);

      await expect(first).rejects.toThrow("first failed");
      await second;
      expect(events).toEqual(["first", "second waits", "another", "second"]);
    },
    TIMEOUT
  );

  it(
    "waits for a lock, and holds it, for longer than the role's own timeouts allow",
    async () => {
      const connector = createConnector(baseUri);
      const pooled = createPooledConnector(baseUri);
      const role = container.getUsername();
      const pause = (): Promise<unknown> => new Promise((resolve) => setTimeout(resolve, 1000));
      const holders = "SELECT count(*)::int AS holders FROM pg_locks WHERE locktype = 'advisory' AND granted";
      const timeouts = ["statement_timeout", "lock_timeout", ...(major < 14 ? [] : ["idle_session_timeout"])];

      await connector.withClient("branchkit_base", (client) =>
        client.query(timeouts.map((name) => `ALTER ROLE "${role}" SET ${name} = '300ms'`).join("; "))
      );

      try {
        const waiting = Promise.withResolvers<undefined>();
        const entered = Promise.withResolvers<undefined>();

        const first = createDbLock(baseUri)(
          "snapshot",
          async () => {
            entered.resolve(undefined);
            await waiting.promise;
            await pause();

            return (await pooled.withClient("postgres", (client) => client.query(holders))).rows;
          },
          () => expect.fail("nobody else has it")
        );

        await entered.promise;

        const second = createDbLock(baseUri)(
          "snapshot",
          () => Promise.resolve("second"),
          () => waiting.resolve(undefined)
        );

        expect(await Promise.all([first, second])).toEqual([[{ holders: 1 }], "second"]);

        for (const each of [connector, pooled]) {
          expect((await each.withClient("postgres", (client) => client.query("SELECT 1 AS one FROM pg_sleep(0.6)"))).rows).toEqual([
            { one: 1 },
          ]);
        }
      } finally {
        await pooled.end();
        await connector.withClient("branchkit_base", (client) => client.query(`ALTER ROLE "${role}" RESET ALL`));
      }
    },
    TIMEOUT
  );

  it(
    "uses the functions of Postgres itself, also when the maintenance database has others with the same name",
    async () => {
      const url = new URL(baseUri);

      url.pathname = `/${NAMING.baseDbName}`;
      const connector = createConnector(url.toString());
      const pooled = createPooledConnector(url.toString());

      const others = {
        "hashtextextended(text, integer)": "bigint",
        "pg_database_size(text)": "bigint",
        "shobj_description(oid, text)": "text",
      };

      const inPostgres = createConnector(baseUri.replace(/\/\w+$/, "/postgres"));

      try {
        for (const [name, type] of Object.entries(others)) {
          await inPostgres.withClient("postgres", (client) =>
            client.query(
              `CREATE FUNCTION public.${name} RETURNS ${type} LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'not of Postgres'; END $$`
            )
          );
        }

        // The last one keeps the search_path of the role: the project itself is in that database.
        for (const each of [connector, pooled, inPostgres]) {
          expect((await readDbMetas(each, [NAMING.baseDbName])).get(NAMING.baseDbName)).toEqual({});
          expect(await readDbMeta(each, NAMING.baseDbName)).toEqual({});
          await expect(listWorktreeDbsWithMeta(each, NAMING)).resolves.toBeInstanceOf(Array);
          await expect(listManagedDbs(each, NAMING)).resolves.toBeInstanceOf(Array);
          expect(await listDatabases(each, NAMING)).not.toEqual([]);
          expect(await databaseSizeBytes(each, NAMING.baseDbName)).toBeGreaterThan(0);
        }

        const locked = createDbLock(url.toString())(
          "snapshot",
          () => Promise.resolve("done"),
          () => expect.fail("nobody else has it")
        );

        await expect(locked).resolves.toBe("done");
      } finally {
        await pooled.end();

        await inPostgres.withClient("postgres", (client) =>
          client.query(
            `DROP FUNCTION IF EXISTS ${Object.keys(others)
              .map((name) => `public.${name}`)
              .join(", ")}`
          )
        );
      }
    },
    TIMEOUT
  );

  it(
    "finds the tables of an app that has them in the database called postgres",
    async () => {
      const uri = baseUri.replace(/\/\w+$/, "/postgres");
      const run = (sql: string): Promise<unknown> => createConnector(uri).withClient("postgres", (client) => client.query(sql));

      await run("CREATE TABLE public._prisma_migrations (id int)");

      try {
        expect(await testConnection(uri)).toMatchObject({ detectedMigration: "prisma", ok: true });
      } finally {
        await run("DROP TABLE public._prisma_migrations");
      }
    },
    TIMEOUT
  );

  it(
    "keeps the error of a connection that is lost in a query, or that is not there because the pool is busy",
    async () => {
      const cut = (client: unknown) => (client as { connection: { stream: Socket } }).connection.stream.destroy();

      const loses = createConnector(baseUri).withClient("postgres", (client) => {
        const query = client.query("SELECT 1");

        cut(client);

        return query;
      });

      const pooled = createPooledConnector(baseUri);
      const busy = pooled.withClient("postgres", (client) => client.query("SELECT pg_sleep(6)"));
      const waits = pooled.withClient("postgres", (client) => client.query("SELECT 1"));

      await Promise.all([
        expect(loses).rejects.toThrow(/^Connection terminated unexpectedly$/),
        expect(waits).rejects.toThrow(/^timeout exceeded when trying to connect$/),
      ]);

      await busy;
      await pooled.end();
    },
    TIMEOUT
  );

  it("createDbLock says plainly when the server is not running", async () => {
    await expect(
      createDbLock("postgres://u:p@127.0.0.1:1/base")(
        "snapshot",
        () => Promise.resolve(),
        () => undefined
      )
    ).rejects.toThrow("is the database running?");
  });
});

/** What listens on a port, but is no Postgres. */
const NO_POSTGRES: Record<string, (socket: Socket) => void> = {
  "hangs up at once": (socket) => socket.end(),
  "hangs up when we say something": (socket) => socket.once("data", () => socket.end()),
  "resets the connection": (socket) => socket.once("data", () => socket.resetAndDestroy()),
  "stays silent": () => undefined,
};

describe.each(Object.entries(NO_POSTGRES))("a server that %s", (_what, answer) => {
  it("is one that can't be reached, however we connect", { timeout: 15_000 }, async () => {
    const sockets: Socket[] = [];

    const server = createServer((socket) => {
      sockets.push(socket.on("error", () => undefined));
      answer(socket);
    });

    await new Promise<void>((listening) => server.listen(0, "127.0.0.1", listening));
    const { port } = server.address() as AddressInfo;
    const url = `postgres://u:p@127.0.0.1:${port}/base`;
    const pooled = createPooledConnector(url);
    const nothing = (): Promise<void> => Promise.reject(new Error("it connected"));

    try {
      const attempts = [
        createConnector(url).withClient("base", nothing),
        createConnector(url).withClient("postgres", nothing),
        pooled.withClient("postgres", nothing),
        createDbLock(url)("snapshot", nothing, () => undefined),
      ];

      const said = { code: "UNREACHABLE_SERVER", message: `Could not connect to Postgres at 127.0.0.1:${port} — is the database running?` };

      await Promise.all(attempts.map((attempt) => expect(attempt).rejects.toMatchObject(said)));
    } finally {
      await pooled.end();

      for (const socket of sockets) {
        socket.destroy();
      }

      server.close();
    }
  });
});
