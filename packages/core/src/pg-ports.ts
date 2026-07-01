/**
 * Port interfaces for the in-process database operations ({@link ./worktree-ops}).
 *
 * The desktop main process supplies concrete implementations backed by the `pg`
 * client and bundled `pg_dump`/`pg_restore` binaries; tests supply in-memory
 * fakes. Keeping these as narrow interfaces means the core stays framework- and
 * transport-agnostic (no `pg` import here), so it can be unit-tested without a
 * live Postgres.
 */

/** Progress/log event emitted by a long-running DB operation. */
export interface WorktreeOpEvent {
  type: "start" | "log" | "error" | "exit";
  data: string;
}

export type OnEvent = (event: WorktreeOpEvent) => void;

/** Minimal query surface satisfied by `pg.Client` — enough to mock in tests. */
export interface SqlClient {
  query<R extends Record<string, unknown> = Record<string, unknown>>(text: string, values?: unknown[]): Promise<{ rows: R[] }>;
}

/**
 * Connects to a named database, runs `fn`, and always releases the connection.
 * Implemented over `pg.Client` in the desktop main; faked in tests.
 */
export interface PgConnector {
  withClient<T>(database: string, fn: (client: SqlClient) => Promise<T>): Promise<T>;
}

/** Streams a `pg_dump | pg_restore` copy from one database into another. */
export interface PgToolRunner {
  dumpRestore(fromDb: string, toDb: string, onEvent: OnEvent): Promise<void>;
}
