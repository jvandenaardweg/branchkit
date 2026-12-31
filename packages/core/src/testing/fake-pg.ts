import type { PgConnector, PgToolRunner, SqlClient } from "../pg-ports";

/** Sentinel values for a DB's applied-migrations state in {@link FakePg}. */
type AppliedState = string[] | "missing" | "error";

/** Sentinel values for a DB's drizzle applied-migrations rows in {@link FakePg}. */
type DrizzleAppliedState = Array<{ created_at: string; hash: string; name?: string | null }> | "missing" | "error";

/** Reverse of db-catalog's escapeLikePrefix: LIKE pattern back to a literal prefix. */
function unescapeLikePrefix(pattern: string): string {
  return pattern.replace(/%$/, "").replace(/\\_/g, "_").replace(/\\%/g, "%").replace(/\\\\/g, "\\");
}

/** One connection of {@link FakePg}: a SET holds for it alone. */
interface Session {
  database: string;
  fileCopyMethod: string;
}

/** Connector whose single database returns a fixed query result (or throws). */
export function fakeConnector(handler: (text: string) => Promise<{ rows: Record<string, unknown>[] }>): PgConnector {
  return {
    withClient<T>(_database: string, fn: (client: SqlClient) => Promise<T>): Promise<T> {
      const client: SqlClient = {
        query: <R extends Record<string, unknown>>(text: string) => handler(text) as unknown as Promise<{ rows: R[] }>,
      };

      return fn(client);
    },
  };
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

/** What Postgres' own driver throws: the message, and the SQLSTATE in `code`. */
function pgError(code: string, message: string): Error {
  return Object.assign(new Error(message), { code });
}

/**
 * In-memory Postgres double implementing both the SQL connector and the
 * dump/restore tool runner. It interprets the exact statements worktree-ops emits
 * so tests exercise the real SQL, not a hand-rolled shortcut. It refuses what Postgres
 * refuses, with the same code: fake-pg.integration.test.ts runs the same statements against
 * both. Shared by the worktree-ops and worktree-provision test suites.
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
  /** Databases a client is connected to, until something disconnects it. */
  clients = new Set<string>();
  /** Databases with a client that nothing sees or disconnects: it connects just before `CREATE DATABASE … TEMPLATE`. */
  failTemplateDbs = new Set<string>();
  serverVersionNum = 160_000;
  /** The file system can't share files between databases (`file_copy_method = 'clone'`). */
  failClone = false;
  /** Logical replication subscriptions by database. */
  subscriptions = new Map<string, string[]>();
  /** Logical replication slots by database. */
  slots = new Map<string, string[]>();
  /** Recorded and actual collation version by database; absent = in sync. */
  collations = new Map<string, { actual: string; recorded: string }>();
  /** ALTER DATABASE … REFRESH COLLATION VERSION calls: which DB, over which connection. */
  collationRefreshed: Array<{ connection: string; db: string }> = [];

  async withClient<T>(database: string, fn: (client: SqlClient) => Promise<T>): Promise<T> {
    if (database !== "postgres") {
      this.assertExists(database);
    }

    const session: Session = { database, fileCopyMethod: "copy" };

    const client: SqlClient = {
      query: <R extends Record<string, unknown>>(text: string, values?: unknown[]) =>
        this.run(session, text, values) as unknown as Promise<{ rows: R[] }>,
    };

    return fn(client);
  }

  /** A snapshot, with the least that every version of Branchkit recorded on one. */
  addSnapshot(name: string): void {
    this.dbs.add(name);
    this.comments.set(name, { snapshotAt: "2026-01-01T00:00:00.000Z" });
  }

  private assertExists(name: string): void {
    if (!this.dbs.has(name)) {
      throw pgError("3D000", `database "${name}" does not exist`);
    }
  }

  private assertFree(name: string): void {
    if (this.dbs.has(name)) {
      throw pgError("42P04", `database "${name}" already exists`);
    }
  }

  private assertUnused(name: string, what = "database"): void {
    if (this.clients.has(name)) {
      throw pgError("55006", `${what} "${name}" is being accessed by other users`);
    }
  }

  private async run(session: Session, text: string, values?: unknown[]): Promise<{ rows: Record<string, unknown>[] }> {
    const { database } = session;
    const statements = text.split("\n");

    if (statements.length > 1 && statements.every((statement) => /^(SELECT|ALTER|COMMENT|CREATE|DROP) .*;$/.test(statement))) {
      return this.runAsOneTransaction(session, statements);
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
    if (text.startsWith("SELECT d.datname AS name, pg_catalog.shobj_description")) {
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

    if (text.startsWith("SELECT pg_catalog.shobj_description")) {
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
    if (text.startsWith("SELECT datname, pg_catalog.shobj_description")) {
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
      const state = this.drizzleApplied.get(database) ?? "missing";

      if (state === "error") {
        throw new Error("connection lost");
      }

      // The question which tables there are, and not for what is in this one.
      if (text.includes("pg_class")) {
        return { rows: state === "missing" ? [] : [{ isDefault: true, name: "drizzle.__drizzle_migrations" }] };
      }

      if (state === "missing") {
        throw pgError("42P01", 'relation "drizzle.__drizzle_migrations" does not exist');
      }

      return { rows: state };
    }

    if (text.includes("_prisma_migrations")) {
      const state = this.applied.get(database);

      if (state === undefined || state === "missing") {
        throw pgError("42P01", 'relation "_prisma_migrations" does not exist');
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
        throw pgError("42704", 'unrecognized configuration parameter "file_copy_method"');
      }

      session.fileCopyMethod = text.includes("'clone'") ? "clone" : "copy";

      return { rows: [] };
    }

    if (text.startsWith("SELECT 1 FROM pg_stat_activity WHERE datname = $1")) {
      return { rows: this.clients.has(String(values?.[0])) ? [{ one: 1 }] : [] };
    }

    if (text.startsWith("SELECT pg_terminate_backend")) {
      const name = text.match(/datname = E'([^']+)'/)?.[1];

      if (!name) {
        throw new Error(`fake: unparseable pg_terminate_backend statement: ${text}`);
      }

      return { rows: this.clients.delete(name) ? [{ pg_terminate_backend: true }] : [] };
    }

    // createDatabaseLike: every database has the same locale here.
    if (text.startsWith("SELECT pg_encoding_to_char")) {
      const locale = {
        datcollate: "en_US.utf8",
        datctype: "en_US.utf8",
        ...(this.serverVersionNum < 150_000 ? {} : { datlocprovider: "c" }),
      };

      return { rows: this.dbs.has(String(values?.[0])) ? [{ db: locale, encoding: "UTF8" }] : [] };
    }

    if (text.includes('TEMPLATE "')) {
      const match = text.match(/^CREATE DATABASE "([^"]+)" TEMPLATE "([^"]+)"( STRATEGY FILE_COPY)?;$/);

      if (!match) {
        throw new Error(`fake: unparseable TEMPLATE statement: ${text}`);
      }

      const [, db, snap, strategy] = match;

      if (strategy && this.serverVersionNum < 150_000) {
        throw pgError("42601", 'option "strategy" not recognized');
      }

      if (!this.dbs.has(snap)) {
        throw pgError("3D000", `template database "${snap}" does not exist`);
      }

      this.assertFree(db);
      this.assertUnused(snap, "source database");

      if (this.failTemplateDbs.has(snap)) {
        throw pgError("55006", `source database "${snap}" is being accessed by other users`);
      }

      if (this.failClone && session.fileCopyMethod === "clone") {
        throw pgError("0A000", "could not clone file: Operation not supported");
      }

      this.dbs.add(db);
      const snapApplied = this.applied.get(snap);

      this.applied.set(db, Array.isArray(snapApplied) ? [...snapApplied] : []);
      const snapDrizzleApplied = this.drizzleApplied.get(snap);

      this.drizzleApplied.set(db, Array.isArray(snapDrizzleApplied) ? [...snapDrizzleApplied] : []);

      return { rows: [] };
    }

    if (text.startsWith("CREATE DATABASE")) {
      const name = text.match(/^CREATE DATABASE "([^"]+)"(?: TEMPLATE template0(?: [A-Z_]+ E'[^']+')+ ALLOW_CONNECTIONS false)?;$/)?.[1];

      if (!name) {
        throw new Error(`fake: unparseable CREATE DATABASE statement: ${text}`);
      }

      this.assertFree(name);
      this.dbs.add(name);
      this.applied.set(name, []);
      this.drizzleApplied.set(name, []);

      return { rows: [] };
    }

    if (text.startsWith("DROP DATABASE")) {
      const match = text.match(/^DROP DATABASE IF EXISTS "([^"]+)"( WITH \(FORCE\))?;$/);

      if (!match) {
        throw new Error(`fake: unparseable DROP DATABASE statement: ${text}`);
      }

      const [, name, force] = match;

      if (name === database) {
        throw pgError("55006", "cannot drop the currently open database");
      }

      if (!force) {
        this.assertUnused(name);
      }

      this.dbs.delete(name);
      this.clients.delete(name);

      for (const map of this.perDatabase()) {
        map.delete(name);
      }

      return { rows: [] };
    }

    if (text.startsWith("REINDEX DATABASE")) {
      const name = text.match(/REINDEX DATABASE "([^"]+)"/)?.[1];

      if (!name) {
        throw new Error(`fake: unparseable REINDEX statement: ${text}`);
      }

      if (name !== database) {
        throw pgError("0A000", "can only reindex the currently open database");
      }

      this.reindexed.push({ connection: database, db: name });

      return { rows: [] };
    }

    if (text.includes("REFRESH COLLATION VERSION")) {
      const name = text.match(/ALTER DATABASE "([^"]+)" REFRESH COLLATION VERSION/)?.[1];

      if (!name) {
        throw new Error(`fake: unparseable REFRESH COLLATION VERSION statement: ${text}`);
      }

      this.assertExists(name);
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

      this.assertExists(from);

      if (from === database) {
        throw pgError("0A000", "current database cannot be renamed");
      }

      this.assertFree(to);
      this.assertUnused(from);

      for (const map of this.perDatabase()) {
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
      if (this.serverVersionNum < 150_000) {
        throw pgError("42703", 'column "datcollversion" does not exist');
      }

      const name = String(values?.[0]);

      return { rows: this.dbs.has(name) ? [this.collations.get(name) ?? { actual: null, recorded: null }] : [] };
    }

    if (
      /^(?:(?:GRANT|REVOKE) CONNECT, TEMPORARY ON|ALTER) DATABASE "[^"]+" (?:TO PUBLIC|FROM PUBLIC|ALLOW_CONNECTIONS true);$/.test(text)
    ) {
      return { rows: [] };
    }

    // db-grants.ts: nothing in these databases has an owner or privileges.
    if (/^(?:SET (?:search_path|session_replication_role) = |WITH mine AS |SELECT 'DATABASE')/.test(text)) {
      return { rows: [] };
    }

    // copyDbSettings: these databases have none.
    if (text.startsWith("SELECT r.rolname AS role")) {
      return { rows: [] };
    }

    if (text.startsWith("SELECT pg_drop_replication_slot")) {
      const name = String(values?.[0]);
      const dropped = this.slots.get(name) ?? [];

      this.slots.delete(name);

      return { rows: dropped.map(() => ({ pg_drop_replication_slot: "" })) };
    }

    if (text.startsWith("COMMENT ON DATABASE")) {
      const name = text.match(/COMMENT ON DATABASE "([^"]+)"/)?.[1];

      if (!name) {
        throw new Error(`fake: unparseable COMMENT statement: ${text}`);
      }

      // Postgres only warns about a database that is not there.
      if (!this.dbs.has(name)) {
        return { rows: [] };
      }

      if (text.endsWith(" IS NULL;")) {
        this.comments.delete(name);

        return { rows: [] };
      }

      if (this.failCommentDbs.has(name)) {
        throw new Error(`fake: COMMENT rejected for "${name}"`);
      }

      // Mirrors Postgres' E'' literal: '' is a quote, \\ a backslash.
      const raw = text
        .slice(text.indexOf("IS E'") + 5, text.lastIndexOf("';"))
        .replace(/''/g, "'")
        .replace(/\\\\/g, "\\");

      this.comments.set(name, JSON.parse(raw));

      return { rows: [] };
    }

    throw new Error(`fake: unhandled SQL: ${text}`);
  }

  /** Everything kept by database name, which goes along when it is renamed and goes away when it is dropped. */
  private perDatabase(): Map<string, unknown>[] {
    return [this.applied, this.drizzleApplied, this.comments, this.writes, this.slots, this.subscriptions, this.collations];
  }

  /** Several statements in one string: Postgres undoes them all when one fails, but for the clients that are gone. */
  private async runAsOneTransaction(session: Session, statements: string[]): Promise<{ rows: Record<string, unknown>[] }> {
    const { applied, collations, comments, dbs, drizzleApplied, slots, subscriptions, writes } = this;
    const before = structuredClone({ applied, collations, comments, dbs, drizzleApplied, slots, subscriptions, writes });

    try {
      for (const statement of statements) {
        const [, notInside] = statement.match(/^((?:CREATE|DROP) DATABASE)/) ?? [];

        if (notInside) {
          throw pgError("25001", `${notInside} cannot run inside a transaction block`);
        }

        await this.run(session, statement);
      }

      return { rows: [] };
    } catch (error) {
      Object.assign(this, before);

      throw error;
    }
  }

  async dumpRestore(from: string, to: string): Promise<void> {
    this.assertExists(from);
    this.assertExists(to);
    this.dumps.push({ from, to });
    const src = this.applied.get(from);

    this.applied.set(to, Array.isArray(src) ? [...src] : []);
    const drizzleSrc = this.drizzleApplied.get(from);

    this.drizzleApplied.set(to, Array.isArray(drizzleSrc) ? [...drizzleSrc] : []);
  }
}
