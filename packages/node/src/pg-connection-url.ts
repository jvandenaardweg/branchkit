/**
 * Connection parameters from a postgres URL, with libpq's defaults filled in
 * (localhost, 5432, the `postgres` role) — shared by the node-postgres connectors
 * and the pg_dump/pg_restore runner so both reach the same server as the same role.
 */
export interface PgConnectionParams {
  host: string;
  password: string;
  port: number;
  user: string;
}

export function pgConnectionParams(connectionString: string): PgConnectionParams {
  const url = new URL(connectionString);
  return {
    host: url.hostname || "localhost",
    password: decodeURIComponent(url.password),
    port: Number(url.port) || 5432,
    user: decodeURIComponent(url.username) || "postgres",
  };
}
