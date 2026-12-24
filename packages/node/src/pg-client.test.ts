import { escapeLikePrefix } from "@branchkit/core/db-catalog";
import type { PgConnector, SqlClient } from "@branchkit/core/pg-ports";
import type { NamingConfig } from "@branchkit/core/worktree-naming";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  connectionStringForDb,
  createConnector,
  createPooledConnector,
  databaseSizeBytes,
  isConnectionDropped,
  listDatabases,
  serverMajorVersion,
  testConnection,
} from "./pg-client";

/**
 * A fake `pg` module. Every Client/Pool instance routes through these shared
 * module-scope spies so each test drives connect/query/end behaviour without a
 * real server. The existing injected-fake tests below never construct Client/Pool,
 * so this mock does not affect them.
 */
const pg = vi.hoisted(() => {
  const state = {
    clientConfigs: [] as unknown[],
    clientConnect: vi.fn<() => Promise<void>>(),
    clientQuery: vi.fn<(text: string, values?: unknown[]) => Promise<{ rows: unknown[] }>>(),
    clientEnd: vi.fn<() => Promise<void>>(),
    poolConfigs: [] as unknown[],
    poolErrorHandlers: [] as Array<(err: unknown) => void>,
    poolQuery: vi.fn<(text: string, values?: unknown[]) => Promise<{ rows: unknown[] }>>(),
    poolRelease: vi.fn<(destroy?: boolean) => void>(),
    poolConnect: vi.fn<() => Promise<{ query: unknown; release: unknown }>>(),
    poolEnd: vi.fn<() => Promise<void>>(),
  };
  return state;
});

vi.mock("pg", () => {
  class Client {
    constructor(config: unknown) {
      pg.clientConfigs.push(config);
    }
    on() {
      return this;
    }
    connect() {
      return pg.clientConnect();
    }
    query(text: string, values?: unknown[]) {
      return pg.clientQuery(text, values);
    }
    end() {
      return pg.clientEnd();
    }
  }
  class Pool {
    constructor(config: unknown) {
      pg.poolConfigs.push(config);
    }
    on(event: string, handler: (err: unknown) => void) {
      if (event === "error") {
        pg.poolErrorHandlers.push(handler);
      }
      return this;
    }
    connect() {
      return pg.poolConnect();
    }
    end() {
      return pg.poolEnd();
    }
  }
  return { Client, Pool };
});

beforeEach(() => {
  pg.clientConfigs.length = 0;
  pg.poolConfigs.length = 0;
  pg.poolErrorHandlers.length = 0;
  pg.clientConnect.mockReset().mockResolvedValue(undefined);
  pg.clientQuery.mockReset().mockResolvedValue({ rows: [] });
  pg.clientEnd.mockReset().mockResolvedValue(undefined);
  pg.poolQuery.mockReset().mockResolvedValue({ rows: [] });
  pg.poolRelease.mockReset();
  pg.poolEnd.mockReset().mockResolvedValue(undefined);
  pg.poolConnect.mockReset().mockImplementation(async () => ({
    query: (text: string, values?: unknown[]) => pg.poolQuery(text, values),
    release: (destroy?: boolean) => pg.poolRelease(destroy),
  }));
});

const withCode = (message: string, code: string) => Object.assign(new Error(message), { code });

const NAMING: NamingConfig = {
  baseDbName: "app_dev",
  snapshotDbName: "app_snap",
  devDbPrefix: "app_dev_wt_",
  backupInfix: "_bak_",
};

/**
 * A connector that records the (database, text, values) of the catalog query it
 * serves. The version pre-query (SHOW server_version_num) is answered from
 * `serverVersionNum` and not captured, so assertions target the catalog SQL.
 */
function captureConnector(rows: Record<string, unknown>[] = [], serverVersionNum = "160000") {
  const captured: { database?: string; text?: string; values?: unknown[] } = {};
  let versionProbes = 0;
  const connector: PgConnector = {
    withClient<T>(database: string, fn: (client: SqlClient) => Promise<T>): Promise<T> {
      captured.database = database;
      const client: SqlClient = {
        query: <R extends Record<string, unknown>>(text: string, values?: unknown[]) => {
          if (text.startsWith("SHOW server_version_num")) {
            versionProbes += 1;
            return Promise.resolve({ rows: [{ server_version_num: serverVersionNum }] as unknown as R[] });
          }
          captured.text = text;
          captured.values = values;
          return Promise.resolve({ rows: rows as R[] });
        },
      };
      return fn(client);
    },
  };
  return { captured, connector, versionProbes: () => versionProbes };
}

describe("listDatabases", () => {
  it("filters to the project namespace (base, snapshot, dev prefix, backup prefix) with escaped LIKE patterns", async () => {
    const { captured, connector } = captureConnector();
    await listDatabases(connector, NAMING);
    expect(captured.database).toBe("postgres");
    expect(captured.text).toContain("d.datname = $1 OR d.datname = $2 OR d.datname LIKE $3 ESCAPE '\\' OR d.datname LIKE $4 ESCAPE '\\'");
    expect(captured.values).toEqual(["app_dev", "app_snap", "app\\_dev\\_wt\\_%", "app\\_dev\\_bak\\_%"]);
  });

  it("runs unfiltered when no naming config is given", async () => {
    const { captured, connector } = captureConnector();
    await listDatabases(connector);
    expect(captured.text).not.toContain("$1");
    expect(captured.values).toBeUndefined();
  });

  it("maps catalog rows to numeric fields", async () => {
    const { connector } = captureConnector([
      {
        name: "app_dev",
        size_bytes: "1024",
        comment: null,
        connections: "2",
        recorded_collversion: "2.36",
        actual_collversion: "2.41",
        writes: "77",
      },
    ]);
    await expect(listDatabases(connector, NAMING)).resolves.toEqual([
      {
        actualCollversion: "2.41",
        comment: null,
        connections: 2,
        name: "app_dev",
        recordedCollversion: "2.36",
        sizeBytes: 1024,
        writes: "77",
      },
    ]);
  });

  it("selects the collation version columns on PG 15+", async () => {
    const { captured, connector } = captureConnector([], "150000");
    await listDatabases(connector, NAMING);
    expect(captured.text).toContain("d.datcollversion");
    expect(captured.text).toContain("pg_database_collation_actual_version(d.oid)");
  });

  it("selects NULL collation versions on PG < 15 (columns/functions don't exist there)", async () => {
    const { captured, connector } = captureConnector([{ name: "app_dev", size_bytes: "1", comment: null, connections: "0" }], "140012");
    const dbs = await listDatabases(connector, NAMING);
    expect(captured.text).not.toContain("datcollversion");
    expect(captured.text).not.toContain("pg_database_collation_actual_version");
    expect(dbs[0]).toMatchObject({ actualCollversion: null, recordedCollversion: null });
  });

  it("probes the server version once per connector, not once per call", async () => {
    const { connector, versionProbes } = captureConnector();
    await listDatabases(connector, NAMING);
    await listDatabases(connector, NAMING);
    expect(versionProbes()).toBe(1);
    // The server can be upgraded while the app stays open.
    vi.useFakeTimers({ now: Date.now() + 5 * 60_000, toFake: ["Date"] });
    try {
      await listDatabases(connector, NAMING);
      await listDatabases(connector, NAMING);
      expect(versionProbes()).toBe(2);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("escapeLikePrefix", () => {
  it("escapes the backslash first, then LIKE wildcards", () => {
    expect(escapeLikePrefix("a_b%c\\d")).toBe("a\\_b\\%c\\\\d");
    expect(escapeLikePrefix("plain")).toBe("plain");
  });
});

describe("isConnectionDropped", () => {
  it("classifies admin-terminate / reset / broken-pipe / terminated-unexpectedly as dropped", () => {
    expect(isConnectionDropped(withCode("terminating connection due to administrator command", "57P01"))).toBe(true);
    expect(isConnectionDropped(withCode("read ECONNRESET", "ECONNRESET"))).toBe(true);
    expect(isConnectionDropped(withCode("write EPIPE", "EPIPE"))).toBe(true);
    expect(isConnectionDropped(new Error("Connection terminated unexpectedly"))).toBe(true);
  });

  it("does not classify unreachable-server or ordinary query errors as dropped", () => {
    expect(isConnectionDropped(withCode("connect ECONNREFUSED 127.0.0.1:5432", "ECONNREFUSED"))).toBe(false);
    expect(isConnectionDropped(withCode("syntax error", "42601"))).toBe(false);
    expect(isConnectionDropped(new Error("query failed"))).toBe(false);
    expect(isConnectionDropped(null)).toBe(false);
  });
});

describe("connectionStringForDb", () => {
  it("swaps the database path segment, preserving host/credentials", () => {
    expect(connectionStringForDb("postgres://u:p@localhost:5432/base", "other")).toBe("postgres://u:p@localhost:5432/other");
  });
});

describe("createConnector", () => {
  it("connects, runs fn, returns its value, and always ends the client", async () => {
    pg.clientQuery.mockResolvedValue({ rows: [{ n: 1 }] });
    const connector = createConnector("postgres://u:p@localhost:5432/base");
    const result = await connector.withClient("app_dev", async (client) => {
      const { rows } = await client.query("SELECT 1");
      return rows.length;
    });
    expect(result).toBe(1);
    expect(pg.clientConnect).toHaveBeenCalledTimes(1);
    expect(pg.clientEnd).toHaveBeenCalledTimes(1);
  });

  it("falls back to localhost:5432/postgres when the URL omits host, port, and user", async () => {
    const connector = createConnector("postgres:///app_dev");
    await connector.withClient("app_dev", async () => "ok");
    expect(pg.clientConfigs[0]).toMatchObject({ host: "localhost", port: 5432, user: "postgres" });
  });

  it("passes the query timeout through to the client config", async () => {
    const connector = createConnector("postgres://u:p@localhost:5432/base", { queryTimeoutMs: 6000 });
    await connector.withClient("app_dev", async () => "ok");
    expect(pg.clientConfigs[0]).toMatchObject({ query_timeout: 6000, database: "app_dev" });
  });

  it("rewrites unreachable-server errors to a friendly message and still ends the client", async () => {
    pg.clientConnect.mockRejectedValue(withCode("connect ECONNREFUSED 127.0.0.1:5432", "ECONNREFUSED"));
    const connector = createConnector("postgres://u:p@localhost:5432/base");
    await expect(connector.withClient("app_dev", async () => "unused")).rejects.toThrow(
      "Could not connect to Postgres at localhost:5432 — is the database running?"
    );
    expect(pg.clientEnd).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["an IPv6 address", "postgres://u:p@[::1]:5433/base", "ECONNREFUSED", "[::1]:5433"],
    ["a socket", "postgres://u:p@%2Ftmp%2Fpg:5433/base", "ENOENT", "/tmp/pg:5433"],
  ])("says which server is not running at %s", async (_what, url, code, address) => {
    pg.clientConnect.mockRejectedValue(Object.assign(withCode(`connect ${code}`, code), { syscall: "connect" }));
    await expect(createConnector(url).withClient("app_dev", async () => "unused")).rejects.toThrow(
      `Could not connect to Postgres at ${address} — is the database running?`
    );
  });

  it("leaves a file that is missing what it is", async () => {
    pg.clientConnect.mockRejectedValue(Object.assign(withCode("ENOENT: open '/x'", "ENOENT"), { syscall: "open" }));
    await expect(createConnector("postgres:///base").withClient("app_dev", async () => "unused")).rejects.toThrow("ENOENT: open '/x'");
  });

  describe("in a sandbox", () => {
    afterEach(() => vi.unstubAllEnvs());
    const refused = (error: unknown): Promise<string> => {
      pg.clientConnect.mockRejectedValue(error);
      const connector = createConnector("postgres://u:p@localhost:5433/base");
      return connector.withClient("app_dev", async () => "unused").catch((thrown: Error) => thrown.message);
    };
    const denied = (address: string) => Object.assign(withCode(`connect EPERM ${address}`, "EPERM"), { syscall: "connect" });
    // What Node throws for a host with two addresses: no message, and the code of the first.
    const both = Object.assign(new AggregateError([denied("::1:5433"), denied("127.0.0.1:5433")], "unused"), {
      code: "EPERM",
      message: "",
    });

    it("says that the connection is blocked, not that the database is down", async () => {
      vi.stubEnv("CODEX_SANDBOX_NETWORK_DISABLED", undefined);
      const message =
        "Not allowed to connect to Postgres at localhost:5433: a sandbox or a firewall blocks it. Run this command outside the sandbox, or let the sandbox connect to that address";
      expect(await refused(both)).toBe(message);
      expect(await refused(denied("127.0.0.1:5433"))).toBe(message);
    });

    it("names the setting in Codex, also when the sandbox keeps the host from being looked up", async () => {
      vi.stubEnv("CODEX_SANDBOX_NETWORK_DISABLED", "1");
      for (const error of [both, withCode("getaddrinfo EAI_AGAIN db", "EAI_AGAIN")]) {
        expect(await refused(error)).toContain("`network_access = true` under `[sandbox_workspace_write]` in ~/.codex/config.toml");
      }
    });

    it("leaves a file that is off limits what it is", async () => {
      expect(await refused(Object.assign(withCode("EPERM: mkdir '/x'", "EPERM"), { syscall: "mkdir" }))).toBe("EPERM: mkdir '/x'");
      expect(await refused(new AggregateError([], "none"))).toBe("none");
    });
  });

  it("rethrows non-unreachable errors unchanged", async () => {
    pg.clientQuery.mockRejectedValue(new Error("relation does not exist"));
    const connector = createConnector("postgres://u:p@localhost:5432/base");
    await expect(connector.withClient("app_dev", (client) => client.query("SELECT 1"))).rejects.toThrow("relation does not exist");
  });
});

describe("createPooledConnector", () => {
  it("configures a max-1 idle pool on the postgres maintenance DB", () => {
    const connector = createPooledConnector("postgres://u:p@localhost:5432/base");
    expect(pg.poolConfigs[0]).toMatchObject({ database: "postgres", max: 1, idleTimeoutMillis: 30_000 });
    expect(pg.poolErrorHandlers).toHaveLength(1);
    return connector.end();
  });

  it("runs postgres queries on the pool and releases without destroying on success", async () => {
    pg.poolQuery.mockResolvedValue({ rows: [{ ok: true }] });
    const connector = createPooledConnector("postgres://u:p@localhost:5432/base");
    const result = await connector.withClient("postgres", async (client) => {
      await client.query("SELECT 1");
      return "done";
    });
    expect(result).toBe("done");
    expect(pg.poolConnect).toHaveBeenCalledTimes(1);
    expect(pg.poolRelease).toHaveBeenCalledWith(false);
    expect(pg.clientConnect).not.toHaveBeenCalled();
  });

  it("delegates non-postgres databases to the per-call fallback connector", async () => {
    pg.clientQuery.mockResolvedValue({ rows: [{ v: 1 }] });
    const connector = createPooledConnector("postgres://u:p@localhost:5432/base");
    const result = await connector.withClient("app_dev", (client) => client.query("SELECT 1"));
    expect(result).toEqual({ rows: [{ v: 1 }] });
    expect(pg.clientConnect).toHaveBeenCalledTimes(1);
    expect(pg.poolConnect).not.toHaveBeenCalled();
  });

  it("retries once on a fresh connection when the parked connection was dropped", async () => {
    pg.poolQuery.mockRejectedValueOnce(withCode("terminating connection due to administrator command", "57P01")).mockResolvedValue({
      rows: [{ ok: true }],
    });
    const connector = createPooledConnector("postgres://u:p@localhost:5432/base");
    const result = await connector.withClient("postgres", async (client) => {
      await client.query("SELECT 1");
      return "recovered";
    });
    expect(result).toBe("recovered");
    expect(pg.poolConnect).toHaveBeenCalledTimes(2);
    expect(pg.poolRelease).toHaveBeenNthCalledWith(1, true);
    expect(pg.poolRelease).toHaveBeenNthCalledWith(2, false);
  });

  it("rewrites a dropped-then-unreachable retry failure to a friendly message", async () => {
    pg.poolQuery
      .mockRejectedValueOnce(withCode("terminating connection due to administrator command", "57P01"))
      .mockRejectedValueOnce(withCode("connect ECONNREFUSED 127.0.0.1:5432", "ECONNREFUSED"));
    const connector = createPooledConnector("postgres://u:p@localhost:5432/base");
    await expect(connector.withClient("postgres", (client) => client.query("SELECT 1"))).rejects.toThrow(
      "Could not connect to Postgres at localhost:5432 — is the database running?"
    );
  });

  it("rethrows a non-dropped, non-unreachable pool error as-is and destroys the connection", async () => {
    pg.poolQuery.mockRejectedValue(new Error("boom"));
    const connector = createPooledConnector("postgres://u:p@localhost:5432/base");
    let runs = 0;
    const failing = connector.withClient("postgres", (client) => {
      runs += 1;
      return client.query("SELECT 1");
    });
    await expect(failing).rejects.toThrow("boom");
    expect(pg.poolRelease).toHaveBeenCalledWith(true);
    // Only a lost connection is a reason to do it all once more.
    expect(runs).toBe(1);
  });

  it("rewrites a non-dropped unreachable pool error to a friendly message", async () => {
    pg.poolQuery.mockRejectedValue(withCode("connect ECONNREFUSED 127.0.0.1:5432", "ECONNREFUSED"));
    const connector = createPooledConnector("postgres://u:p@localhost:5432/base");
    await expect(connector.withClient("postgres", (client) => client.query("SELECT 1"))).rejects.toThrow(
      "Could not connect to Postgres at localhost:5432 — is the database running?"
    );
  });

  it("swallows idle pool errors and ends the pool on dispose", async () => {
    const connector = createPooledConnector("postgres://u:p@localhost:5432/base");
    expect(() => pg.poolErrorHandlers[0](new Error("idle disconnect"))).not.toThrow();
    await connector.end();
    expect(pg.poolEnd).toHaveBeenCalledTimes(1);
  });

  it("defaults the pool to a parked 30s connection that holds the event loop", () => {
    createPooledConnector("postgres://u:p@localhost:5432/base");
    expect(pg.poolConfigs[0]).toMatchObject({ allowExitOnIdle: false, idleTimeoutMillis: 30_000, max: 1 });
  });

  it("passes the ops-flow pool options through (CLI: exit on idle, shorter park)", () => {
    createPooledConnector("postgres://u:p@localhost:5432/base", { allowExitOnIdle: true, idleTimeoutMillis: 10_000 });
    expect(pg.poolConfigs[0]).toMatchObject({ allowExitOnIdle: true, idleTimeoutMillis: 10_000, max: 1 });
  });
});

describe("serverMajorVersion", () => {
  it("returns the server major on success", async () => {
    const connector: PgConnector = {
      withClient(database, fn) {
        expect(database).toBe("postgres");
        return fn({ query: async () => ({ rows: [{ server_version_num: "160014" }] }) } as unknown as SqlClient);
      },
    };
    await expect(serverMajorVersion(connector)).resolves.toBe(16);
  });

  it("returns null when the probe throws (unreachable server)", async () => {
    const connector: PgConnector = {
      withClient() {
        throw new Error("server unreachable");
      },
    };
    await expect(serverMajorVersion(connector)).resolves.toBeNull();
  });
});

/**
 * Route testConnection's probe queries (all run through the pg-mock-backed
 * createConnector) by their SQL text. server_version_num is checked before
 * server_version because the latter is a prefix of the former.
 */
function routeTestConnectionQuery(opts: {
  serverVersion?: string;
  serverVersionNum?: string;
  rolcreatedb?: boolean;
  rolsuper?: boolean;
  dbExists?: boolean;
  prisma?: "present" | "missing" | "error";
  drizzle?: "present" | "missing" | "error";
}) {
  return async (text: string) => {
    if (text.startsWith("SHOW server_version_num")) {
      return { rows: [{ server_version_num: opts.serverVersionNum ?? "160002" }] };
    }
    if (text.startsWith("SHOW server_version")) {
      return { rows: [{ server_version: opts.serverVersion ?? "16.2" }] };
    }
    if (text.startsWith("SELECT rolcreatedb")) {
      return { rows: [{ rolcreatedb: opts.rolcreatedb ?? true, rolsuper: opts.rolsuper ?? false }] };
    }
    if (text.includes("FROM pg_database WHERE datname")) {
      return { rows: opts.dbExists === false ? [] : [{ one: 1 }] };
    }
    if (text.includes("_prisma_migrations")) {
      if (opts.prisma === "missing") {
        throw withCode('relation "_prisma_migrations" does not exist', "42P01");
      }
      if (opts.prisma === "error") {
        throw withCode("permission denied", "42501");
      }
      return { rows: [{ one: 1 }] };
    }
    if (text.includes("__drizzle_migrations")) {
      if (opts.drizzle === "missing" || opts.drizzle === undefined) {
        throw withCode('relation "drizzle.__drizzle_migrations" does not exist', "42P01");
      }
      if (opts.drizzle === "error") {
        throw withCode("permission denied", "42501");
      }
      return { rows: [{ one: 1 }] };
    }
    return { rows: [] };
  };
}

describe("testConnection", () => {
  const CONN = "postgres://u:p@localhost:5432/app_dev";

  it("reports ok with detected Prisma migrations when the DB exists and the role can CREATE DATABASE", async () => {
    pg.clientQuery.mockImplementation(routeTestConnectionQuery({ prisma: "present" }));
    const result = await testConnection(CONN);
    expect(result).toMatchObject({
      ok: true,
      serverVersion: "16.2",
      canCreateDatabase: true,
      isSuperuser: false,
      detectedMigration: "prisma",
      error: undefined,
      warning: undefined,
    });
  });

  it("treats a superuser as able to CREATE DATABASE and reports migration 'none' when the table is absent", async () => {
    pg.clientQuery.mockImplementation(routeTestConnectionQuery({ rolcreatedb: false, rolsuper: true, prisma: "missing" }));
    const result = await testConnection(CONN);
    expect(result).toMatchObject({ ok: true, canCreateDatabase: true, isSuperuser: true, detectedMigration: "none" });
  });

  it("swallows migration-detection errors and leaves detectedMigration undefined", async () => {
    pg.clientQuery.mockImplementation(routeTestConnectionQuery({ prisma: "error" }));
    const result = await testConnection(CONN);
    expect(result.ok).toBe(true);
    expect(result.detectedMigration).toBeUndefined();
  });

  it("reports detected Drizzle migrations when only the drizzle table is present", async () => {
    pg.clientQuery.mockImplementation(routeTestConnectionQuery({ prisma: "missing", drizzle: "present" }));
    const result = await testConnection(CONN);
    expect(result).toMatchObject({ ok: true, detectedMigration: "drizzle" });
  });

  it("swallows drizzle-detection errors and leaves detectedMigration undefined", async () => {
    pg.clientQuery.mockImplementation(routeTestConnectionQuery({ prisma: "missing", drizzle: "error" }));
    const result = await testConnection(CONN);
    expect(result.ok).toBe(true);
    expect(result.detectedMigration).toBeUndefined();
  });

  it("errors when the connection string has no database name", async () => {
    pg.clientQuery.mockImplementation(routeTestConnectionQuery({}));
    const result = await testConnection("postgres://u:p@localhost:5432/");
    expect(result).toMatchObject({ ok: false, error: "the connection string has no database name — it becomes the base database" });
    expect(result.detectedMigration).toBeUndefined();
  });

  it("errors when the base database does not exist", async () => {
    pg.clientQuery.mockImplementation(routeTestConnectionQuery({ dbExists: false }));
    const result = await testConnection(CONN);
    expect(result).toMatchObject({ ok: false, error: 'database "app_dev" does not exist on this server' });
  });

  it("errors when the role cannot CREATE DATABASE", async () => {
    pg.clientQuery.mockImplementation(routeTestConnectionQuery({ rolcreatedb: false, rolsuper: false }));
    const result = await testConnection(CONN);
    expect(result).toMatchObject({
      ok: false,
      canCreateDatabase: false,
      error: "role cannot CREATE DATABASE — grant it or use a superuser role",
    });
  });

  it("warns when the server is newer than the bundled tools", async () => {
    pg.clientQuery.mockImplementation(routeTestConnectionQuery({ serverVersion: "16.2", serverVersionNum: "160002", prisma: "present" }));
    const result = await testConnection(CONN, [15]);
    expect(result.ok).toBe(true);
    expect(result.warning).toContain("newer than this app's bundled tools");
  });

  it("computes the warning with an empty version string when SHOW server_version yields no rows", async () => {
    pg.clientQuery.mockImplementation(async (text: string) => {
      if (text.startsWith("SHOW server_version_num")) {
        return { rows: [{ server_version_num: "160002" }] };
      }
      if (text.startsWith("SHOW server_version")) {
        return { rows: [] };
      }
      if (text.startsWith("SELECT rolcreatedb")) {
        return { rows: [{ rolcreatedb: true, rolsuper: false }] };
      }
      if (text.includes("FROM pg_database WHERE datname")) {
        return { rows: [{ one: 1 }] };
      }
      return { rows: [{ one: 1 }] };
    });
    const result = await testConnection(CONN, [15]);
    expect(result.ok).toBe(true);
    expect(result.serverVersion).toBeUndefined();
    expect(result.warning).toContain("Postgres  is newer than");
  });

  it("returns the error message when the probe throws an Error", async () => {
    pg.clientConnect.mockRejectedValue(new Error("nope"));
    const result = await testConnection(CONN);
    expect(result).toEqual({ ok: false, error: "nope" });
  });

  it("falls back to 'connection failed' when the probe throws a non-Error", async () => {
    pg.clientConnect.mockRejectedValue("weird failure");
    const result = await testConnection(CONN);
    expect(result).toEqual({ ok: false, error: "connection failed" });
  });
});

describe("databaseSizeBytes", () => {
  it("returns the size as a number", async () => {
    const connector: PgConnector = {
      withClient(database, fn) {
        expect(database).toBe("postgres");
        return fn({ query: async () => ({ rows: [{ size: "123456789" }] }) } as unknown as SqlClient);
      },
    };
    await expect(databaseSizeBytes(connector, "app_dev")).resolves.toBe(123_456_789);
  });

  it("returns null on an empty result or a failing query (progress must never break the copy)", async () => {
    const empty: PgConnector = {
      withClient: (_db, fn) => fn({ query: async () => ({ rows: [] }) } as unknown as SqlClient),
    };
    await expect(databaseSizeBytes(empty, "gone")).resolves.toBeNull();

    const failing: PgConnector = {
      withClient() {
        throw new Error("unreachable");
      },
    };
    await expect(databaseSizeBytes(failing, "app_dev")).resolves.toBeNull();
  });
});
