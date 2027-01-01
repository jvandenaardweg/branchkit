/**
 * Port interfaces for the in-process database operations ({@link ./worktree-ops}).
 *
 * The desktop main process supplies concrete implementations backed by the `pg`
 * client and bundled `pg_dump`/`pg_restore` binaries; tests supply in-memory
 * fakes. Keeping these as narrow interfaces means the core stays framework- and
 * transport-agnostic (no `pg` import here), so it can be unit-tested without a
 * live Postgres.
 */

/**
 * Progress/log event emitted by a long-running DB operation.
 *
 * `step:start`/`step:done` bracket a named phase of a multi-step operation
 * (`data` is the human label, `step` the stable id), so a renderer can show a
 * live checklist. A failed phase emits no `step:done` — the operation's
 * error/exit tells that story. `progress` reports bytes streamed through a
 * dump/restore pipe against an estimated total (null when the source size is
 * unknown); `data` carries a preformatted human summary.
 */
export interface WorktreeOpEvent {
  bytes?: number;
  data: string;
  step?: string;
  totalBytes?: number | null;
  type: "start" | "log" | "error" | "exit" | "step:start" | "step:done" | "progress";
}

export type OnEvent = (event: WorktreeOpEvent) => void;

/** Minimal query surface satisfied by `pg.Client` — enough to mock in tests. */
export interface SqlClient {
  query<R extends Record<string, unknown> = Record<string, unknown>>(text: string, values?: unknown[]): Promise<{ rows: R[] }>;
}

/**
 * Connects to a named database, runs `fn`, and always releases the connection.
 * `fn` can run a second time when the connection was lost, so it must be safe to repeat.
 * Implemented over `pg.Client` in the desktop main; faked in tests.
 */
export interface PgConnector {
  withClient<T>(database: string, fn: (client: SqlClient) => Promise<T>): Promise<T>;
}

/** Streams a `pg_dump | pg_restore` copy from one database into another. */
export interface PgToolRunner {
  dumpRestore(fromDb: string, toDb: string, onEvent: OnEvent): Promise<void>;
}

/** Brings a copy of a database up to date by copying only the rows that changed since. */
export interface SnapshotSync {
  /**
   * Where `db` stands now, for a later {@link update}: read it BEFORE copying `db`, so a
   * write during the copy counts as a change. Opaque to everyone but the implementation.
   */
  readPoint(db: string): Promise<string>;
  /**
   * Where the server stands now: read it BEFORE cloning a database, to tell later which of the
   * clone's rows were written after that. Opaque like the others.
   */
  readStartPoint(): Promise<string>;
  /**
   * The new point when `toDb`, copied from `fromDb` at `point`, still equals it, or null at the first
   * difference. Changes nothing. Rejects with the reason when an {@link update} would need a full copy.
   */
  check(fromDb: string, toDb: string, point: string): Promise<string | null>;
  /**
   * Make `toDb`, copied from `fromDb` at `point`, equal to `fromDb` again, and return the new
   * point. Rejects with the reason, leaving `toDb` as it was, when that needs a full copy.
   */
  update(fromDb: string, toDb: string, point: string): Promise<string>;
}

/**
 * Runs `fn` while holding a server-wide lock named `key`, so separate branchkit
 * processes take turns. `onWait` fires once when another holder is in the way.
 * Not reentrant: `fn` must never take the same lock again.
 */
export type DbLock = <T>(key: string, fn: () => Promise<T>, onWait: () => void) => Promise<T>;

/** Whether a process holds the {@link DbLock} of `key` right now. It only looks: taking the lock would make another one wait. */
export type DbLockHeld = (key: string) => Promise<boolean>;
