import { Client, type ClientConfig } from "pg";
import type { CatalogDb } from "./types";

interface BaseConnection {
  host: string;
  password: string;
  port: number;
  user: string;
}

function parseConnection(): BaseConnection {
  const raw = process.env.DATABASE_URL;
  if (!raw) {
    throw new Error("DATABASE_URL is not set — run via `pnpm worktree:ui` so the root .env is loaded");
  }
  const url = new URL(raw);
  return {
    host: url.hostname || "localhost",
    password: decodeURIComponent(url.password),
    port: Number(url.port) || 5432,
    user: decodeURIComponent(url.username) || "postgres",
  };
}

function clientConfig(database: string): ClientConfig {
  const base = parseConnection();
  return { ...base, database, connectionTimeoutMillis: 4000, query_timeout: 8000 };
}

/** Full postgres connection URL for a given database, derived from the root DATABASE_URL. */
export function connectionStringForDb(database: string): string {
  const raw = process.env.DATABASE_URL;
  if (!raw) {
    throw new Error("DATABASE_URL is not set");
  }
  const url = new URL(raw);
  url.pathname = `/${database}`;
  return url.toString();
}

/** Connection-level error codes that mean "Postgres isn't reachable" rather than a query problem. */
const UNREACHABLE_CODES = new Set(["ECONNREFUSED", "ENOTFOUND", "ETIMEDOUT", "EHOSTUNREACH"]);

function isUnreachableError(error: unknown): boolean {
  return Boolean(error && typeof error === "object" && "code" in error && UNREACHABLE_CODES.has(String(error.code)));
}

async function withClient<T>(database: string, fn: (client: Client) => Promise<T>): Promise<T> {
  const client = new Client(clientConfig(database));
  try {
    await client.connect();
    return await fn(client);
  } catch (error) {
    if (isUnreachableError(error)) {
      const { host, port } = clientConfig(database);
      throw new Error(`Could not connect to Postgres at ${host}:${port} — is the database running?`);
    }
    throw error;
  } finally {
    await client.end().catch(() => {
      // ignore teardown errors (e.g. connect never succeeded)
    });
  }
}

/** All non-template databases with size, JSON comment, and active connection count. */
export async function listDatabases(): Promise<CatalogDb[]> {
  return withClient("postgres", async (client) => {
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
 * Applied migration names for a specific database.
 *  - `string[]` (possibly empty) when the `_prisma_migrations` table exists.
 *  - `null` when the DB is unreachable / errored — callers treat this as "unknown"
 *    rather than conflating it with a migrated-but-empty database.
 *
 * A missing `_prisma_migrations` table (Postgres error 42P01) is reported as an
 * empty list, since that genuinely means "no migrations applied".
 */
export async function getAppliedMigrations(database: string): Promise<string[] | null> {
  try {
    return await withClient(database, async (client) => {
      const { rows } = await client.query<{ migration_name: string }>(
        "SELECT migration_name FROM _prisma_migrations WHERE finished_at IS NOT NULL ORDER BY migration_name;"
      );
      return rows.map((row) => row.migration_name);
    });
  } catch (error) {
    if (error && typeof error === "object" && "code" in error && error.code === "42P01") {
      return [];
    }
    return null;
  }
}
