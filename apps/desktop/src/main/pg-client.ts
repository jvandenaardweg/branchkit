import type { OnEvent, PgConnector, SqlClient } from "@pg-worktrees/core/pg-ports";
import { dbNameFromConnectionString } from "@pg-worktrees/core/worktree-naming";
import { Client, type ClientConfig } from "pg";
import type { TestConnectionResult } from "../shared/domain";
import { majorFromVersionNum, toolsCompatibilityWarning } from "./pg-major";

/** A raw row from the Postgres catalog query. */
export interface CatalogDb {
  comment: string | null;
  connections: number;
  name: string;
  sizeBytes: number;
}

/** Connection-level error codes meaning "Postgres isn't reachable" (vs a query problem). */
const UNREACHABLE_CODES = new Set(["ECONNREFUSED", "ENOTFOUND", "ETIMEDOUT", "EHOSTUNREACH", "EAI_AGAIN"]);

function isUnreachableError(error: unknown): boolean {
  return Boolean(error && typeof error === "object" && "code" in error && UNREACHABLE_CODES.has(String((error as { code?: unknown }).code)));
}

function clientConfigFor(connectionString: string, database: string, queryTimeoutMs?: number): ClientConfig {
  const url = new URL(connectionString);
  return {
    host: url.hostname || "localhost",
    port: Number(url.port) || 5432,
    user: decodeURIComponent(url.username) || "postgres",
    password: decodeURIComponent(url.password),
    database,
    connectionTimeoutMillis: 4000,
    // Long-running clones (CREATE DATABASE ... TEMPLATE) must not be cut off, so
    // ops connectors pass no query timeout; the topology (read) connector passes one.
    query_timeout: queryTimeoutMs,
  };
}

/** Full postgres URL for a given database, derived from the base connection string. */
export function connectionStringForDb(connectionString: string, database: string): string {
  const url = new URL(connectionString);
  url.pathname = `/${database}`;
  return url.toString();
}

export interface ConnectorOptions {
  /** Per-query timeout in ms; omit for unbounded (clone/restore SQL). */
  queryTimeoutMs?: number;
}

/**
 * A {@link PgConnector} over the `pg` client. Each call opens a fresh connection to
 * the requested database, runs `fn`, and always closes it. Unreachable-server
 * errors are rewritten to a friendly message.
 */
export function createConnector(connectionString: string, options: ConnectorOptions = {}): PgConnector {
  return {
    async withClient<T>(database: string, fn: (client: SqlClient) => Promise<T>): Promise<T> {
      const client = new Client(clientConfigFor(connectionString, database, options.queryTimeoutMs));
      try {
        await client.connect();
        return await fn(client as unknown as SqlClient);
      } catch (error) {
        if (isUnreachableError(error)) {
          const config = clientConfigFor(connectionString, database);
          throw new Error(`Could not connect to Postgres at ${config.host}:${config.port} — is the database running?`);
        }
        throw error;
      } finally {
        await client.end().catch(() => {
          // ignore teardown errors (e.g. connect never succeeded)
        });
      }
    },
  };
}

/**
 * The server's Postgres major version, used to pick the matching bundled pg tools.
 * Null when the probe fails (unreachable server) — the action itself will then
 * surface the real connection error.
 */
export async function serverMajorVersion(connector: PgConnector): Promise<number | null> {
  try {
    return await connector.withClient("postgres", async (client) => {
      const { rows } = await client.query<{ server_version_num: string }>("SHOW server_version_num;");
      return majorFromVersionNum(Number(rows[0].server_version_num));
    });
  } catch {
    return null;
  }
}

/** All non-template databases with size, JSON comment, and active connection count. */
export async function listDatabases(connector: PgConnector): Promise<CatalogDb[]> {
  return connector.withClient("postgres", async (client) => {
    const { rows } = await client.query<{
      comment: string | null;
      connections: string;
      name: string;
      size_bytes: string;
    }>(
      `SELECT
         d.datname AS name,
         pg_database_size(d.datname) AS size_bytes,
         shobj_description(d.oid, 'pg_database') AS comment,
         (SELECT count(*) FROM pg_stat_activity a WHERE a.datname = d.datname) AS connections
       FROM pg_database d
       WHERE d.datistemplate = false AND d.datallowconn = true
       ORDER BY d.datname;`
    );
    return rows.map((row) => ({
      comment: row.comment,
      connections: Number(row.connections),
      name: row.name,
      sizeBytes: Number(row.size_bytes),
    }));
  });
}

/**
 * Verify the connection is usable for this tool: reachable, the URL's database
 * (the base DB — the refresh/backup source) exists, the role can CREATE DATABASE
 * (essential) and ideally terminate connections (superuser), and the server is
 * not newer than the bundled pg tools (`availableToolMajors` — injected by the
 * IPC layer; a version mismatch is a warning, not a failure). The probe itself
 * connects to the `postgres` maintenance DB so it works regardless of the target.
 */
export async function testConnection(connectionString: string, availableToolMajors: number[] = []): Promise<TestConnectionResult> {
  const connector = createConnector(connectionString, { queryTimeoutMs: 6000 });
  const dbName = dbNameFromConnectionString(connectionString);
  try {
    return await connector.withClient("postgres", async (client) => {
      const version = await client.query<{ server_version: string }>("SHOW server_version;");
      const versionNum = await client.query<{ server_version_num: string }>("SHOW server_version_num;");
      const role = await client.query<{ rolcreatedb: boolean; rolsuper: boolean }>(
        "SELECT rolcreatedb, rolsuper FROM pg_roles WHERE rolname = current_user;"
      );
      const dbExists = dbName
        ? (await client.query("SELECT 1 FROM pg_database WHERE datname = $1", [dbName])).rows.length > 0
        : false;
      const canCreateDatabase = Boolean(role.rows[0]?.rolcreatedb || role.rows[0]?.rolsuper);
      const isSuperuser = Boolean(role.rows[0]?.rolsuper);
      const serverVersion = version.rows[0]?.server_version;
      const serverMajor = majorFromVersionNum(Number(versionNum.rows[0]?.server_version_num));
      let error: string | undefined;
      if (!dbName) {
        error = "the connection string has no database name — it becomes the base database";
      } else if (!dbExists) {
        error = `database "${dbName}" does not exist on this server`;
      } else if (!canCreateDatabase) {
        error = "role cannot CREATE DATABASE — grant it or use a superuser role";
      }
      return {
        ok: !error,
        serverVersion,
        canCreateDatabase,
        isSuperuser,
        warning: toolsCompatibilityWarning(serverVersion ?? "", serverMajor, availableToolMajors),
        error,
      };
    });
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : "connection failed" };
  }
}

/** Explicit re-export so callers can build tool runners with the same OnEvent type. */
export type { OnEvent };
