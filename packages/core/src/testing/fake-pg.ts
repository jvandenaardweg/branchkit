import type { PgConnector, PgToolRunner, SqlClient } from "../pg-ports";

/** Sentinel values for a DB's applied-migrations state in {@link FakePg}. */
export type AppliedState = string[] | "missing" | "error";

/** Sentinel values for a DB's drizzle applied-migrations rows in {@link FakePg}. */
export type DrizzleAppliedState = Array<{ created_at: string; hash: string }> | "missing" | "error";

/** Reverse of db-catalog's escapeLikePrefix: LIKE pattern back to a literal prefix. */
function unescapeLikePrefix(pattern: string): string {
  return pattern.replace(/%$/, "").replace(/\\_/g, "_").replace(/\\%/g, "%").replace(/\\\\/g, "\\");
}

/** `connector` with `query` in place of every client's own, which it gets as `run`. */
export function interceptQueries(
  connector: PgConnector,
  query: (run: SqlClient["query"], text: string, values?: unknown[]) => Promise<unknown>
): PgConnector {
  return {
    withClient: (database, fn) =>
      connector.withClient(database, (client) =>
        fn({ query: (text, values) => query((...args) => client.query(...args), text, values) as never })
      ),
  };
}

/**
 * In-memory Postgres double implementing both the SQL connector and the
 * dump/restore tool runner. It interprets the exact statements worktree-ops emits
 * so tests exercise the real SQL, not a hand-rolled shortcut. Shared by the
 * worktree-ops and worktree-provision test suites.
 */
export class FakePg implements PgConnector, PgToolRunner {
  dbs = new Set<string>();
  comments = new Map<string, Record<string, string>>();
  applied = new Map<string, AppliedState>();
  drizzleApplied = new Map<string, DrizzleAppliedState>();
  /** Databases for which a COMMENT statement should fail (to exercise catch paths). */
  failCommentDbs = new Set<string>();
  sqlLog: string[] = [];
  dumps: Array<{ from: string; to: string }> = [];
  /** REINDEX DATABASE calls: which DB was reindexed, over which connection. */
  reindexed: Array<{ connection: string; db: string }> = [];
  /** pg_stat_database row-write counters (inserted + updated + deleted) by database; absent = no stats row. */
  writes = new Map<string, bigint>();
  /** Databases a client is connected to. */
  clients = new Set<string>();
  /** Databases whose files can't be copied (`CREATE DATABASE … TEMPLATE` fails). */
  failTemplateDbs = new Set<string>();
  serverVersionNum = 160_000;
  /** The file system can't share files between databases (`file_copy_method = 'clone'`). */
  failClone = false;
  private fileCopyMethod = "copy";
  /** Logical replication subscriptions by database. */
  subscriptions = new Map<string, string[]>();
  /** Recorded and actual collation version by database; absent = in sync. */
  collations = new Map<string, { actual: string; recorded: string }>();
  /** ALTER DATABASE … REFRESH COLLATION VERSION calls: which DB, over which connection. */
  collationRefreshed: Array<{ connection: string; db: string }> = [];

  withClient<T>(database: string, fn: (client: SqlClient) => Promise<T>): Promise<T> {
    const client: SqlClient = {
      query: <R extends Record<string, unknown>>(text: string, values?: unknown[]) =>
        this.run(database, text, values) as unknown as Promise<{ rows: R[] }>,
    };
    return fn(client);
  }

  private async run(database: string, text: string, values?: unknown[]): Promise<{ rows: Record<string, unknown>[] }> {
    const statements = text.split("\n");
    if (statements.length > 1 && statements.every((statement) => /^(SELECT|ALTER|COMMENT) .*;$/.test(statement))) {
      return this.runAsOneTransaction(database, statements);
    }
    this.sqlLog.push(text);

    if (text.startsWith("SELECT 1 FROM pg_database WHERE datname = $1")) {
      const name = String(values?.[0]);
      return { rows: this.dbs.has(name) ? [{ one: 1 }] : [] };
    }

    // databasesExist: batched existence probe.
    if (text.startsWith("SELECT datname FROM pg_database WHERE datname = ANY($1)")) {
      const names = (values?.[0] as string[]) ?? [];
      return { rows: names.filter((n) => this.dbs.has(n)).map((datname) => ({ datname })) };
    }

    // readDbMetas (batch of names) / listWorktreeDbsWithMeta (dev prefix):
    // comments for many databases in one query.
    if (text.startsWith("SELECT d.datname AS name, shobj_description")) {
      const names = text.includes("LIKE $1")
        ? [...this.dbs].filter((n) => n.startsWith(unescapeLikePrefix(String(values?.[0])))).sort()
        : ((values?.[0] as string[]) ?? []).filter((n) => this.dbs.has(n));
      return {
        rows: names.map((name) => {
          const meta = this.comments.get(name);
          return { comment: meta ? JSON.stringify(meta) : null, name };
        }),
      };
    }

    if (text.startsWith("SELECT shobj_description")) {
      const name = String(values?.[0]);
      if (!this.dbs.has(name)) {
        return { rows: [] };
      }
      const meta = this.comments.get(name);
      return { rows: [{ comment: meta ? JSON.stringify(meta) : null }] };
    }

    if (text.startsWith("SELECT datname FROM pg_database WHERE datname LIKE $1")) {
      const prefix = unescapeLikePrefix(String(values?.[0]));
      const names = [...this.dbs].filter((n) => n.startsWith(prefix)).sort();
      return { rows: names.map((datname) => ({ datname })) };
    }

    // listManagedDbs: everything but base — snapshot, dev-prefix clones, backups.
    if (text.startsWith("SELECT datname, shobj_description")) {
      const [base, snapshots] = [String(values?.[0]), (values?.[1] as string[]) ?? []];
      const devPrefix = unescapeLikePrefix(String(values?.[2]));
      const backupPrefix = unescapeLikePrefix(String(values?.[3]));
      const names = [...this.dbs]
        .filter((n) => n !== base && (snapshots.includes(n) || n.startsWith(devPrefix) || n.startsWith(backupPrefix)))
        .sort();
      return {
        rows: names.map((datname) => {
          const meta = this.comments.get(datname);
          return { datname, comment: meta ? JSON.stringify(meta) : null };
        }),
      };
    }

    if (text.includes("__drizzle_migrations")) {
      const state = this.drizzleApplied.get(database);
      if (state === undefined || state === "missing") {
        const err = new Error('relation "drizzle.__drizzle_migrations" does not exist') as Error & { code: string };
        err.code = "42P01";
        throw err;
      }
      if (state === "error") {
        throw new Error("connection lost");
      }
      return { rows: state };
    }

    if (text.includes("_prisma_migrations")) {
      const state = this.applied.get(database);
      if (state === undefined || state === "missing") {
        const err = new Error('relation "_prisma_migrations" does not exist') as Error & { code: string };
        err.code = "42P01";
        throw err;
      }
      if (state === "error") {
        throw new Error("connection lost");
      }
      return { rows: state.map((migration_name) => ({ migration_name })) };
    }

    if (text.startsWith("SHOW server_version_num")) {
      return { rows: [{ server_version_num: String(this.serverVersionNum) }] };
    }

    if (text.startsWith("SET file_copy_method")) {
      if (this.serverVersionNum < 180_000) {
        throw new Error('fake: unrecognized configuration parameter "file_copy_method"');
      }
      this.fileCopyMethod = text.includes("'clone'") ? "clone" : "copy";
      return { rows: [] };
    }

    if (text.startsWith("SELECT 1 FROM pg_stat_activity WHERE datname = $1")) {
      return { rows: this.clients.has(String(values?.[0])) ? [{ one: 1 }] : [] };
    }

    if (text.startsWith("SELECT pg_terminate_backend")) {
      return { rows: [] };
    }

    if (text.includes("TEMPLATE")) {
      const match = text.match(/CREATE DATABASE "([^"]+)" TEMPLATE "([^"]+)"/);
      if (!match) {
        throw new Error(`fake: unparseable TEMPLATE statement: ${text}`);
      }
      const [, db, snap] = match;
      if (this.failTemplateDbs.has(snap)) {
        throw Object.assign(new Error(`fake: source database "${snap}" is being accessed by other users`), { code: "55006" });
      }
      if (this.failClone && this.fileCopyMethod === "clone") {
        throw new Error("fake: could not clone file: Operation not supported");
      }
      this.dbs.add(db);
      const snapApplied = this.applied.get(snap);
      this.applied.set(db, Array.isArray(snapApplied) ? [...snapApplied] : []);
      const snapDrizzleApplied = this.drizzleApplied.get(snap);
      this.drizzleApplied.set(db, Array.isArray(snapDrizzleApplied) ? [...snapDrizzleApplied] : []);
      return { rows: [] };
    }

    if (text.startsWith("CREATE DATABASE")) {
      const name = text.match(/CREATE DATABASE "([^"]+)"/)?.[1];
      if (name) {
        this.dbs.add(name);
        this.applied.set(name, []);
        this.drizzleApplied.set(name, []);
      }
      return { rows: [] };
    }

    if (text.startsWith("DROP DATABASE")) {
      const name = text.match(/DROP DATABASE IF EXISTS "([^"]+)"/)?.[1];
      if (name) {
        this.dbs.delete(name);
        this.applied.delete(name);
        this.drizzleApplied.delete(name);
        this.comments.delete(name);
        this.writes.delete(name);
      }
      return { rows: [] };
    }

    if (text.startsWith("REINDEX DATABASE")) {
      const name = text.match(/REINDEX DATABASE "([^"]+)"/)?.[1];
      if (!name) {
        throw new Error(`fake: unparseable REINDEX statement: ${text}`);
      }
      this.reindexed.push({ connection: database, db: name });
      return { rows: [] };
    }

    if (text.includes("REFRESH COLLATION VERSION")) {
      const name = text.match(/ALTER DATABASE "([^"]+)" REFRESH COLLATION VERSION/)?.[1];
      if (!name) {
        throw new Error(`fake: unparseable REFRESH COLLATION VERSION statement: ${text}`);
      }
      this.collationRefreshed.push({ connection: database, db: name });
      return { rows: [] };
    }

    if (text.startsWith("SELECT (tup_inserted + tup_updated + tup_deleted)")) {
      const count = this.writes.get(String(values?.[0]));
      return { rows: count === undefined ? [] : [{ writes: count.toString() }] };
    }

    if (text.includes(" RENAME TO ")) {
      const match = text.match(/ALTER DATABASE "([^"]+)" RENAME TO "([^"]+)"/);
      if (!match) {
        throw new Error(`fake: unparseable RENAME statement: ${text}`);
      }
      const [, from, to] = match;
      if (!this.dbs.has(from) || this.dbs.has(to)) {
        throw new Error(`fake: cannot rename "${from}" to "${to}"`);
      }
      for (const map of [this.applied, this.drizzleApplied, this.comments, this.writes] as Map<string, unknown>[]) {
        if (map.has(from)) {
          map.set(to, map.get(from));
          map.delete(from);
        }
      }
      this.dbs.delete(from);
      this.dbs.add(to);
      return { rows: [] };
    }

    if (text.startsWith("SELECT subname FROM pg_subscription")) {
      return { rows: (this.subscriptions.get(String(values?.[0])) ?? []).map((subname) => ({ subname })) };
    }

    if (text.startsWith("SELECT datcollversion")) {
      const name = String(values?.[0]);
      return { rows: this.dbs.has(name) ? [this.collations.get(name) ?? { actual: null, recorded: null }] : [] };
    }

    // copyDbSettings: these databases have none.
    if (text.startsWith("SELECT r.rolname AS role")) {
      return { rows: [] };
    }

    if (text.startsWith("SELECT pg_drop_replication_slot")) {
      return { rows: [] };
    }

    if (text.startsWith("COMMENT ON DATABASE")) {
      const name = text.match(/COMMENT ON DATABASE "([^"]+)"/)?.[1];
      if (name && text.endsWith(" IS NULL;")) {
        this.comments.delete(name);
        return { rows: [] };
      }
      if (name && this.failCommentDbs.has(name)) {
        throw new Error(`fake: COMMENT rejected for "${name}"`);
      }
      // Mirrors Postgres' E'' literal: '' is a quote, \\ a backslash.
      const raw = text
        .slice(text.indexOf("IS E'") + 5, text.lastIndexOf("';"))
        .replace(/''/g, "'")
        .replace(/\\\\/g, "\\");
      if (name) {
        this.comments.set(name, JSON.parse(raw));
      }
      return { rows: [] };
    }

    throw new Error(`fake: unhandled SQL: ${text}`);
  }

  /** Several statements in one string: Postgres undoes them all when one fails. */
  private async runAsOneTransaction(database: string, statements: string[]): Promise<{ rows: Record<string, unknown>[] }> {
    const { applied, comments, dbs, drizzleApplied, writes } = this;
    const before = structuredClone({ applied, comments, dbs, drizzleApplied, writes });
    try {
      for (const statement of statements) {
        await this.run(database, statement);
      }
      return { rows: [] };
    } catch (error) {
      Object.assign(this, before);
      throw error;
    }
  }

  dumpRestore(from: string, to: string): Promise<void> {
    this.dumps.push({ from, to });
    const src = this.applied.get(from);
    this.applied.set(to, Array.isArray(src) ? [...src] : []);
    const drizzleSrc = this.drizzleApplied.get(from);
    this.drizzleApplied.set(to, Array.isArray(drizzleSrc) ? [...drizzleSrc] : []);
    this.dbs.add(to);
    return Promise.resolve();
  }
}
