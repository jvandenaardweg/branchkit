import type { PgConnector, SqlClient } from "@pg-worktrees/core/pg-ports";
import type { NamingConfig } from "@pg-worktrees/core/worktree-naming";
import { describe, expect, it } from "vitest";
import { escapeLikePattern, isConnectionDropped, listDatabases } from "./pg-client";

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
  const connector: PgConnector = {
    withClient<T>(database: string, fn: (client: SqlClient) => Promise<T>): Promise<T> {
      captured.database = database;
      const client: SqlClient = {
        query: <R extends Record<string, unknown>>(text: string, values?: unknown[]) => {
          if (text.startsWith("SHOW server_version_num")) {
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
  return { captured, connector };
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
      { name: "app_dev", size_bytes: "1024", comment: null, connections: "2", recorded_collversion: "2.36", actual_collversion: "2.41" },
    ]);
    await expect(listDatabases(connector, NAMING)).resolves.toEqual([
      { actualCollversion: "2.41", comment: null, connections: 2, name: "app_dev", recordedCollversion: "2.36", sizeBytes: 1024 },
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
});

describe("escapeLikePattern", () => {
  it("escapes the backslash first, then LIKE wildcards", () => {
    expect(escapeLikePattern("a_b%c\\d")).toBe("a\\_b\\%c\\\\d");
    expect(escapeLikePattern("plain")).toBe("plain");
  });
});

describe("isConnectionDropped", () => {
  const withCode = (message: string, code: string) => Object.assign(new Error(message), { code });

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
