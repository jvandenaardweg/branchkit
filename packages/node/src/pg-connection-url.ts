/**
 * Connection parameters from a postgres URL, with libpq's defaults filled in
 * (localhost, 5432, the `postgres` role) — shared by the node-postgres connectors
 * and the pg_dump/pg_restore runner so both reach the same server as the same role.
 */
export interface PgConnectionParams {
  /** A name, an address (an IPv6 one without the brackets that a URL has around it) or the folder of a socket. */
  host: string;
  password: string;
  port: number;
  user: string;
}

export function pgConnectionParams(connectionString: string): PgConnectionParams {
  const url = new URL(connectionString);
  return {
    host: decodeURIComponent(url.hostname).replace(/^\[(.+)\]$/, "$1") || "localhost",
    password: decodeURIComponent(url.password),
    port: Number(url.port) || 5432,
    user: decodeURIComponent(url.username) || "postgres",
  };
}

/** `host:port`, as people write it. */
export const serverAddressOf = ({ host, port }: Pick<PgConnectionParams, "host" | "port">): string =>
  `${/^[^/]*:/.test(host) ? `[${host}]` : host}:${port}`;
