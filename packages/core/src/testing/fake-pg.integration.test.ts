/**
 * Holds {@link FakePg} against a real Postgres: the same statements, one connection each, have to give the same rows or
 * the same error code, and leave the same databases. The unit tests are only worth something as long as this passes.
 */
import type { StartedPostgreSqlContainer } from "@testcontainers/postgresql";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { FakePg } from "./fake-pg";
import { hasDocker, startPostgres } from "./postgres-container";

const suite = hasDocker() ? describe : describe.skip;

const A = "fake_a";
const B = "fake_b";
const NEW = "fake_new";
const EXISTS = "SELECT 1 FROM pg_database WHERE datname = $1";
const DISCONNECT = `SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = E'${A}' AND pid <> pg_backend_pid();`;
const IN_USE = "SELECT 1 FROM pg_stat_activity WHERE datname = $1 AND backend_type = 'client backend' LIMIT 1";
const COMMENT = `COMMENT ON DATABASE "${A}" IS E'{"note":"it''s a \\\\\\\\path"}';`;
const READ_COMMENT = "SELECT pg_catalog.shobj_description(d.oid, 'pg_database') AS comment FROM pg_database d WHERE d.datname = $1";

const COLLATION =
  "SELECT datcollversion AS recorded, pg_database_collation_actual_version(oid) AS actual FROM pg_database WHERE datname = $1";

/** A query, by itself or with the database to connect to and its values. */
type Statement = string | { on?: string; sql: string; values?: unknown[] };

interface Case {
  /** Whether a client is connected to {@link A}, which exists as {@link B} does. */
  inUse?: boolean;
  name: string;
  /** Run one after the other on one connection, until one fails. */
  statements: Statement[];
}

const template = (from: string, to: string, option = ""): string => `CREATE DATABASE "${to}" TEMPLATE "${from}"${option};`;

const CASES: Case[] = [
  { name: "a database that is there, and one that is not", statements: [A, NEW].map((name) => ({ sql: EXISTS, values: [name] })) },
  {
    name: "a connection to a database that is not there",
    statements: [{ on: NEW, sql: "SELECT 1 FROM pg_database WHERE datname = $1", values: [A] }],
  },
  { name: "a new database", statements: [`CREATE DATABASE "${NEW}";`] },
  { name: "a new database with a name that is taken", statements: [`CREATE DATABASE "${A}";`] },
  { name: "a copy", statements: [template(A, NEW)] },
  { name: "a copy with the option of Postgres 15", statements: [template(A, NEW, " STRATEGY FILE_COPY")] },
  { name: "a copy to a name that is taken", statements: [template(A, B)] },
  { name: "a copy of nothing", statements: [template("fake_gone", NEW)] },
  { inUse: true, name: "a copy of a database in use", statements: [template(A, NEW)] },
  { inUse: true, name: "a copy after a disconnect", statements: [DISCONNECT, template(A, NEW)] },
  { inUse: true, name: "who is connected, before and after a disconnect", statements: [{ sql: IN_USE, values: [A] }, DISCONNECT] },
  { name: "who is connected to a database that nobody uses", statements: [{ sql: IN_USE, values: [A] }, DISCONNECT] },
  { name: "the comment does not come along with a copy", statements: [COMMENT, template(A, NEW), { sql: READ_COMMENT, values: [NEW] }] },
  { name: "a drop", statements: [`DROP DATABASE IF EXISTS "${A}";`] },
  { name: "a drop of nothing", statements: [`DROP DATABASE IF EXISTS "${NEW}";`, `DROP DATABASE IF EXISTS "${NEW}" WITH (FORCE);`] },
  { inUse: true, name: "a drop of a database in use", statements: [`DROP DATABASE IF EXISTS "${A}";`] },
  { inUse: true, name: "a forced drop of a database in use", statements: [`DROP DATABASE IF EXISTS "${A}" WITH (FORCE);`] },
  { name: "a drop of the database one is in", statements: [{ on: A, sql: `DROP DATABASE IF EXISTS "${A}" WITH (FORCE);` }] },
  { name: "a comment, with a quote and a backslash", statements: [COMMENT, { sql: READ_COMMENT, values: [A] }] },
  {
    name: "a comment that is taken away",
    statements: [COMMENT, `COMMENT ON DATABASE "${A}" IS NULL;`, { sql: READ_COMMENT, values: [A] }],
  },
  { name: "a comment on nothing", statements: [`COMMENT ON DATABASE "${NEW}" IS E'{}';`] },
  { name: "the comment of nothing", statements: [{ sql: READ_COMMENT, values: [NEW] }] },
  {
    name: "a rename, which takes the comment along",
    statements: [COMMENT, `ALTER DATABASE "${A}" RENAME TO "${NEW}";`, { sql: READ_COMMENT, values: [NEW] }],
  },
  { name: "a rename to a name that is taken", statements: [`ALTER DATABASE "${A}" RENAME TO "${B}";`] },
  { name: "a rename of nothing", statements: [`ALTER DATABASE "${NEW}" RENAME TO "fake_other";`] },
  { inUse: true, name: "a rename of a database in use", statements: [`ALTER DATABASE "${A}" RENAME TO "${NEW}";`] },
  { name: "a rename of the database one is in", statements: [{ on: A, sql: `ALTER DATABASE "${A}" RENAME TO "${NEW}";` }] },
  {
    inUse: true,
    name: "a swap in one string",
    statements: [[DISCONNECT, `ALTER DATABASE "${A}" RENAME TO "${NEW}";`, `ALTER DATABASE "${B}" RENAME TO "${A}";`].join("\n")],
  },
  {
    name: "a swap in one string that fails at the end",
    statements: [[COMMENT, `ALTER DATABASE "${A}" RENAME TO "${NEW}";`, `ALTER DATABASE "${B}" RENAME TO "${NEW}";`].join("\n")],
  },
  { name: "a copy in one string with something else", statements: [[COMMENT, template(A, NEW)].join("\n")] },
  { name: "a drop in one string with something else", statements: [[COMMENT, `DROP DATABASE IF EXISTS "${A}";`].join("\n")] },
  { name: "a reindex", statements: [{ on: A, sql: `REINDEX DATABASE "${A}";` }] },
  { name: "a reindex of another database", statements: [`REINDEX DATABASE "${A}";`] },
  { name: "the collation version of a database that is not there", statements: [{ sql: COLLATION, values: [NEW] }] },
  { name: "how files are copied", statements: ["SET file_copy_method = 'copy';", template(A, NEW)] },
  {
    name: "the migrations of a database without any",
    statements: [{ on: A, sql: 'SELECT migration_name FROM "_prisma_migrations"' }],
  },
  {
    name: "the subscriptions of a database without any",
    statements: [{ sql: "SELECT subname FROM pg_subscription JOIN pg_database d ON d.oid = subdbid WHERE d.datname = $1", values: [A] }],
  },
  {
    name: "the replication slots of a database without any",
    statements: [{ sql: "SELECT pg_drop_replication_slot(slot_name) FROM pg_replication_slots WHERE database = $1", values: [A] }],
  },
];

/** `value` with names that no other case uses, so that they can all run at the same time. */
const own = <T>(value: T, index: number): T => JSON.parse(JSON.stringify(value).replaceAll("fake_", `fake${index}_`)) as T;

type Query = (sql: string, values?: unknown[]) => Promise<{ rows: Record<string, unknown>[] }>;
type Connect = (database: string, fn: (query: Query) => Promise<void>) => Promise<void>;

/** The rows of every statement, and the code of the error that ended it. */
async function outcome(statements: Statement[], connect: Connect): Promise<unknown[]> {
  const results: unknown[] = [];
  const [first] = statements;

  try {
    await connect(typeof first === "string" ? "postgres" : (first.on ?? "postgres"), async (query) => {
      for (const statement of statements) {
        const { sql, values } = typeof statement === "string" ? { sql: statement, values: undefined } : statement;
        const { rows } = await query(sql, values);

        // The fake names a constant, and says nothing about the rows of several statements in one string.
        results.push(sql.includes("\n") ? "done" : rows.map((row) => Object.values(row)));
      }
    });
  } catch (error) {
    results.push((error as { code?: string }).code ?? error);
  }

  return results;
}

suite.concurrent.each([13, 19])("FakePg and Postgres %i", (major) => {
  let container: StartedPostgreSqlContainer;

  const open = async (database: string): Promise<Client> => {
    const url = new URL(container.getConnectionUri());

    url.pathname = `/${database}`;
    const client = new Client({ connectionString: url.toString() });

    client.on("error", () => {});
    await client.connect();

    return client;
  };

  const connect = async <T>(database: string, fn: (query: Query) => Promise<T>): Promise<T> => {
    const client = await open(database);

    try {
      return await fn((sql, values) => client.query(sql, values));
    } finally {
      await client.end();
    }
  };

  beforeAll(async () => {
    container = await startPostgres(major);
  }, 120_000);

  afterAll(() => container?.stop());

  it.each(CASES.map((one, index) => ({ ...own(one, index), index })))(
    "agree on $name",
    async ({ inUse, index, statements }) => {
      const [a, b] = own([A, B], index);
      const fake = new FakePg();

      fake.serverVersionNum = major * 10_000;
      fake.dbs.add(a).add(b);

      if (inUse) {
        fake.clients.add(a);
      }

      const faked = await outcome(statements, (database, fn) =>
        fake.withClient(database, (client) => fn((...args) => client.query(...args)))
      );

      await connect("postgres", (query) => query(`CREATE DATABASE "${a}"`).then(() => query(`CREATE DATABASE "${b}"`)));
      const user = inUse ? await open(a) : null;
      const real = await outcome(statements, connect);

      await user?.end().catch(() => {});

      const { rows } = await connect("postgres", (query) =>
        query("SELECT datname FROM pg_database WHERE starts_with(datname, $1) ORDER BY datname", [own("fake_", index)])
      );

      expect(faked).toEqual(real);
      expect([...fake.dbs].sort()).toEqual(rows.map(({ datname }) => datname));
    },
    30_000
  );
});
