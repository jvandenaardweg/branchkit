/**
 * What a copy of a database keeps that is not in its rows or its schema, against real servers: the oldest that Branchkit works
 * with, and a recent one, as Postgres keeps these things in other columns since.
 */
import type { StartedPostgreSqlContainer } from "@testcontainers/postgresql";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { NoneAdapter } from "./adapters/none";
import type { PgConnector, PgToolRunner, SnapshotSync } from "./pg-ports";
import { hasDocker, serverIn, startPostgres } from "./testing/postgres-container";
import type { NamingConfig } from "./worktree-naming";
import { createWorktreeDb, promoteWorktreeDb, type WorktreeOpsContext } from "./worktree-ops";

const TIMEOUT = 60_000;
const NAMING: NamingConfig = { backupInfix: "_bak_", baseDbName: "itest_base", devDbPrefix: "itest_dev_", snapshotDbName: "itest_snap" };

const suite = hasDocker() ? describe : describe.skip;

suite.each([13, 19])("a copy on Postgres %i", (major) => {
  let container: StartedPostgreSqlContainer;
  let connector: PgConnector;
  let tools: PgToolRunner;

  beforeAll(async () => {
    container = await startPostgres(major);
    ({ connector, tools } = serverIn(container));
  }, 120_000);

  afterAll(() => container?.stop(), 120_000);

  const makeCtx = (server = { connector, tools }, onEvent: WorktreeOpsContext["onEvent"] = () => {}): WorktreeOpsContext => ({
    ...server,
    migrations: new NoneAdapter(),
    naming: NAMING,
    onEvent,
  });

  async function run(db: string, sql: string, values?: unknown[]): Promise<Record<string, unknown>[]> {
    return connector.withClient(db, async (client) => (await client.query(sql, values)).rows);
  }

  async function dropAllItest(): Promise<void> {
    for (const { datname } of await run("postgres", "SELECT datname FROM pg_database WHERE datname ~ '^(start_)?itest_'")) {
      await run("postgres", `DROP DATABASE "${datname}" WITH (FORCE)`);
    }
  }

  it(
    "a dump lands in a database with the encoding and locale of its source, and without what template1 has",
    async () => {
      const ctx = makeCtx();

      const localeOf = async (db: string) => {
        const [{ row }] = await run("postgres", "SELECT to_jsonb(d) AS row FROM pg_database d WHERE datname = $1", [db]);
        const { datcollate, datctype, daticulocale, daticurules, datlocale, datlocprovider, encoding } = row as Record<string, unknown>;

        return { datcollate, datctype, daticulocale, daticurules, datlocale, datlocprovider, encoding };
      };

      const locales = [
        "ENCODING 'LATIN1' LC_COLLATE 'C' LC_CTYPE 'C'",
        ...(major >= 15 ? ["LOCALE_PROVIDER icu ICU_LOCALE 'nl-NL'"] : []),
        ...(major >= 16 ? ["LOCALE_PROVIDER icu ICU_LOCALE 'und' ICU_RULES '&V << w <<< W'"] : []),
        ...(major >= 17 ? ["LOCALE_PROVIDER builtin BUILTIN_LOCALE 'C.UTF-8'"] : []),
      ];

      await run("template1", "CREATE TABLE IF NOT EXISTS word (own text)");

      try {
        for (const locale of locales) {
          await dropAllItest();
          await run("postgres", `CREATE DATABASE itest_base TEMPLATE template0 ${locale}`);
          await run("itest_base", "CREATE TABLE word (name text); INSERT INTO word VALUES ('a'), ('B'), ('c')");
          const sorted = () => run("itest_base", "SELECT string_agg(name, ',' ORDER BY name) AS words FROM word");
          const [before, words] = [await localeOf("itest_base"), await sorted()];

          await createWorktreeDb(ctx, "itest_dev_a");
          expect(await localeOf("itest_dev_a")).toEqual(before);
          await promoteWorktreeDb(ctx, { mainWorktreePath: "/main", source: "itest_dev_a", worktreePath: "/a" });
          expect(await localeOf("itest_base")).toEqual(before);
          expect(await sorted()).toEqual(words);
        }
      } finally {
        await run("template1", "DROP TABLE word");
      }
    },
    TIMEOUT
  );

  describe("a promote, and who owns what and may use it", () => {
    const allowed = async (role: string, what: string, db = "itest_base"): Promise<unknown> =>
      (await run(db, `SELECT has_${what} AS ok`.replace("(", `('${role}', `)))[0].ok;

    const ownerOf = async (relation: string): Promise<unknown> =>
      (await run("itest_base", "SELECT relowner::regrole::text AS owner FROM pg_class WHERE oid = $1::regclass", [relation]))[0].owner;

    const databaseRow = async (): Promise<unknown> =>
      (
        await run("postgres", "SELECT datdba::regrole::text AS owner, datacl::text AS acl FROM pg_database WHERE datname = 'itest_base'")
      )[0];

    const promote = (ctx: WorktreeOpsContext) =>
      promoteWorktreeDb(ctx, { mainWorktreePath: "/main", source: "itest_dev_a", worktreePath: "/a" });

    beforeAll(async () => {
      await run(
        "postgres",
        `CREATE ROLE reader; CREATE ROLE writer; CREATE ROLE "App Owner"; CREATE ROLE dev LOGIN CREATEDB PASSWORD 'dev';
         CREATE ROLE team; GRANT team TO dev;`
      );
    });

    beforeEach(dropAllItest);

    it(
      "keeps those of the base, and what only the branch has keeps its own",
      async () => {
        const warnings: string[] = [];
        const ctx = makeCtx(undefined, ({ data }) => warnings.push(...(data.includes("could not keep") ? [data] : [])));

        // Only for the record of what the branch began with, as the CLI keeps it.
        ctx.snapshotSync = {
          check: () => Promise.resolve({ schemaChanged: true, state: "rebuild" }),
          readPoint: () => Promise.resolve("0/1"),
          readStartPoint: () => Promise.resolve("0/1"),
          update: () => Promise.resolve("unused"),
        } as unknown as SnapshotSync;

        await run("postgres", 'CREATE DATABASE itest_base OWNER "App Owner"');
        await run("postgres", "REVOKE CONNECT ON DATABASE itest_base FROM PUBLIC; GRANT CONNECT ON DATABASE itest_base TO reader");

        await run(
          "itest_base",
          `CREATE SCHEMA "My shop";
           CREATE TABLE "My shop".item (id serial PRIMARY KEY, name text, secret text);
           CREATE TABLE gone (id int);
           CREATE VIEW names AS SELECT name FROM "My shop".item;
           CREATE TYPE mood AS ENUM ('ok');
           CREATE FUNCTION price(item "My shop".item, n int DEFAULT 1) RETURNS int LANGUAGE sql AS 'SELECT 1';
           GRANT SELECT, DELETE ON "My shop".item TO writer; GRANT UPDATE ON "My shop".item TO reader;
           GRANT SELECT (id) ON "My shop".item TO writer; ALTER DEFAULT PRIVILEGES GRANT USAGE ON TYPES TO reader;
           CREATE SCHEMA old; ALTER DEFAULT PRIVILEGES GRANT USAGE ON SEQUENCES TO reader;`
        );

        await createWorktreeDb(ctx, "itest_dev_a");

        // Base goes on after the branch was made.
        await run(
          "itest_base",
          `ALTER SCHEMA "My shop" OWNER TO "App Owner"; ALTER TABLE "My shop".item OWNER TO "App Owner";
           ALTER TYPE mood OWNER TO "App Owner"; ALTER ROUTINE price OWNER TO "App Owner";
           GRANT USAGE ON SCHEMA "My shop" TO reader WITH GRANT OPTION;
           REVOKE UPDATE ON "My shop".item FROM reader; REVOKE SELECT (id) ON "My shop".item FROM writer;
           ALTER DEFAULT PRIVILEGES REVOKE USAGE ON TYPES FROM reader;
           GRANT SELECT (name), UPDATE (name) ON "My shop".item TO reader;
           GRANT USAGE ON SEQUENCE "My shop".item_id_seq TO reader;
           REVOKE SELECT ON "My shop".item FROM writer;
           ALTER DEFAULT PRIVILEGES GRANT SELECT ON SEQUENCES TO writer;
           ALTER DEFAULT PRIVILEGES IN SCHEMA old GRANT SELECT ON TABLES TO writer;
           REVOKE EXECUTE ON FUNCTION price FROM PUBLIC;
           GRANT SELECT ON names, gone TO reader;
           ALTER DEFAULT PRIVILEGES GRANT SELECT ON TABLES TO reader;
           ALTER DEFAULT PRIVILEGES IN SCHEMA "My shop" GRANT SELECT ON TABLES TO writer;
           ALTER DEFAULT PRIVILEGES REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC;`
        );

        await run(
          "itest_dev_a",
          `DROP TABLE gone; DROP SCHEMA old; GRANT DELETE ON "My shop".item TO writer WITH GRANT OPTION;
           GRANT UPDATE (id) ON "My shop".item TO reader; CREATE TABLE added (id int); ALTER TABLE added OWNER TO writer; GRANT SELECT ON added TO reader;
           GRANT INSERT ON "My shop".item TO writer;`
        );

        const before = await databaseRow();

        await promote(ctx);

        expect(warnings).toEqual([]);
        expect(await databaseRow()).toEqual(before);

        expect([await ownerOf('"My shop".item'), await ownerOf('"My shop".item_id_seq'), await ownerOf("added")]).toEqual([
          '"App Owner"',
          '"App Owner"',
          "writer",
        ]);

        const may = {
          "reader column_privilege('\"My shop\".item', 'id', 'UPDATE')": true,
          "reader column_privilege('\"My shop\".item', 'name', 'UPDATE')": true,
          "reader column_privilege('\"My shop\".item', 'secret', 'SELECT')": false,
          "reader function_privilege('price(\"My shop\".item, int)', 'EXECUTE')": false,
          "reader schema_privilege('My shop', 'USAGE WITH GRANT OPTION')": true,
          "reader sequence_privilege('\"My shop\".item_id_seq', 'USAGE')": true,
          "reader table_privilege('added', 'SELECT')": true,
          "reader table_privilege('names', 'SELECT')": true,
          "writer column_privilege('\"My shop\".item', 'id', 'SELECT')": false,
          "writer table_privilege('\"My shop\".item', 'DELETE WITH GRANT OPTION')": true,
          "writer table_privilege('\"My shop\".item', 'INSERT')": true,
          "writer table_privilege('\"My shop\".item', 'SELECT')": false,
        };

        for (const [question, answer] of Object.entries(may)) {
          const [role, what] = [question.slice(0, question.indexOf(" ")), question.slice(question.indexOf(" ") + 1)];

          expect(await allowed(role, what), question).toBe(answer);
        }

        expect(await run("itest_base", "SELECT FROM pg_default_acl WHERE defaclobjtype = 'T'")).toEqual([]);
        // What is made from now on, in base and in a new branch.
        await run("itest_base", `CREATE TABLE "My shop".later (id int); CREATE FUNCTION later() RETURNS int LANGUAGE sql AS 'SELECT 1'`);
        expect(await allowed("reader", "table_privilege('\"My shop\".later', 'SELECT')")).toBe(true);
        expect(await allowed("writer", "table_privilege('\"My shop\".later', 'SELECT')")).toBe(true);
        expect(await allowed("reader", "function_privilege('later()', 'EXECUTE')")).toBe(false);
        await createWorktreeDb(ctx, "itest_dev_a");
        expect(await allowed("reader", "column_privilege('\"My shop\".item', 'name', 'UPDATE')", "itest_dev_a")).toBe(true);
      },
      TIMEOUT
    );

    it(
      "sets them once everything is there, and without running the event triggers of the project",
      async () => {
        const warnings: string[] = [];
        const ctx = makeCtx(undefined, ({ data }) => warnings.push(...(data.includes("could not keep") ? [data] : [])));

        await run("postgres", "CREATE DATABASE itest_base");

        // An index runs its function as the owner of the table, which needs the grant on the schema.
        await run(
          "itest_base",
          `CREATE SCHEMA util;
           CREATE FUNCTION util.clean(t text) RETURNS text LANGUAGE sql IMMUTABLE AS 'SELECT lower(t)';
           CREATE FUNCTION slug(t text) RETURNS text LANGUAGE plpgsql IMMUTABLE AS 'BEGIN RETURN util.clean(t); END';
           GRANT USAGE ON SCHEMA util TO writer;
           CREATE TABLE post (id int, title text); ALTER TABLE post OWNER TO writer; INSERT INTO post VALUES (1, 'A');
           CREATE INDEX ON post (public.slug(title));
           CREATE TABLE ddl_log (tag text);
           CREATE FUNCTION log_ddl() RETURNS event_trigger LANGUAGE plpgsql AS 'BEGIN INSERT INTO public.ddl_log VALUES (tg_tag); END';
           CREATE EVENT TRIGGER log_ddl ON ddl_command_end EXECUTE FUNCTION log_ddl();
           CREATE ROLE once_super SUPERUSER; ALTER EVENT TRIGGER log_ddl OWNER TO once_super; ALTER ROLE once_super NOSUPERUSER;
           TRUNCATE ddl_log;`
        );

        const logged = (db: string) => run(db, "SELECT tag FROM ddl_log");

        await createWorktreeDb(ctx, "itest_dev_a");
        expect(await logged("itest_dev_a")).toEqual([]);
        await run("itest_base", "GRANT SELECT ON post TO reader; ALTER TABLE ddl_log OWNER TO writer");
        expect(await logged("itest_base")).not.toEqual([]);

        await promote(ctx);

        expect(await logged("itest_base")).toEqual([]);
        expect([await ownerOf("post"), await ownerOf("ddl_log")]).toEqual(["writer", "writer"]);
        expect(await allowed("reader", "table_privilege('post', 'SELECT')")).toBe(true);
        expect(warnings).toEqual([]);
      },
      TIMEOUT
    );

    it.each([
      ["a superuser", undefined],
      ["an ordinary role", { name: "dev", password: "dev" }],
    ])(
      "lets nobody else into a copy by %s before those are set",
      async (_who, role) => {
        const server = serverIn(container, role);
        const isOpen: unknown[] = [];

        const mayConnect = async (db: string): Promise<unknown> =>
          (await run("postgres", "SELECT has_database_privilege('reader', $1, 'CONNECT, TEMPORARY') AS ok", [db]))[0].ok;

        const dumpRestore: PgToolRunner["dumpRestore"] = async (from, to, onEvent) => {
          await server.tools.dumpRestore(from, to, onEvent);
          isOpen.push(await mayConnect(to));
        };

        const ctx = makeCtx({ ...server, tools: { dumpRestore } });

        await server.connector.withClient("postgres", (client) => client.query("CREATE DATABASE itest_base"));
        await run("itest_base", "CREATE TABLE theirs (id int); ALTER TABLE theirs OWNER TO writer; GRANT SELECT ON theirs TO dev");

        await createWorktreeDb(ctx, "itest_dev_a");
        expect([await mayConnect("itest_snap"), await mayConnect("itest_dev_a")]).toEqual([true, true]);
        await promote(ctx);
        expect([await mayConnect("itest_snap"), await mayConnect("itest_base")]).toEqual([true, true]);
        expect(isOpen).toEqual([false, false]);
      },
      TIMEOUT
    );

    it.each([
      ["owner", "ALTER ROUTINE"],
      ["permissions", "REVOKE"],
    ])(
      "makes no copy without the %s of a function that runs with the rights of its owner",
      async (what, tag) => {
        const ctx = makeCtx();

        await run("postgres", "CREATE DATABASE itest_base");

        await run(
          "itest_base",
          `CREATE FUNCTION risky() RETURNS int LANGUAGE sql SECURITY DEFINER AS 'SELECT 1'; ALTER ROUTINE risky OWNER TO writer;
           REVOKE EXECUTE ON FUNCTION risky FROM PUBLIC;
           CREATE FUNCTION refuse() RETURNS event_trigger LANGUAGE plpgsql AS 'BEGIN RAISE EXCEPTION ''not now''; END';
           CREATE EVENT TRIGGER refuse ON ddl_command_start WHEN TAG IN ('${tag}') EXECUTE FUNCTION refuse();
           ALTER EVENT TRIGGER refuse ENABLE ALWAYS;`
        );

        await expect(createWorktreeDb(ctx, "itest_dev_a")).rejects.toThrow(
          `could not set the ${what} of ROUTINE public.risky() in the copy, which runs with the rights of its owner: not now`
        );

        // The next command drops what is left of it, and until then nobody else gets in.
        const left = "SELECT datname, has_database_privilege('reader', oid, 'CONNECT') AS open FROM pg_database WHERE datname ~ 'itest_'";

        expect(await run("postgres", `${left} ORDER BY datname`)).toEqual([
          { datname: "itest_base", open: true },
          { datname: "itest_snap_next", open: false },
        ]);
      },
      TIMEOUT
    );

    it(
      "goes on for a role without superuser rights, and names what that one can't set",
      async () => {
        const warnings: string[] = [];
        const server = serverIn(container, { name: "dev", password: "dev" });
        const ctx = makeCtx(server, ({ data }) => warnings.push(...(data.startsWith("warning:") ? [data] : [])));
        const asDev = (db: string, sql: string) => server.connector.withClient(db, (client) => client.query(sql));

        await asDev("postgres", "CREATE DATABASE itest_base");
        await asDev("postgres", "REVOKE CONNECT ON DATABASE itest_base FROM PUBLIC");
        await run("itest_base", "GRANT ALL ON SCHEMA public TO dev, team");

        await asDev(
          "itest_base",
          `CREATE TABLE item (id int); CREATE TABLE shared (id int); CREATE TABLE theirs (id int);
           CREATE TABLE theirs2 (id int); CREATE TABLE theirs3 (id int); CREATE TABLE theirs4 (id int);
           ALTER TABLE shared OWNER TO team; GRANT SELECT ON item, theirs TO reader;`
        );

        await createWorktreeDb(ctx, "itest_dev_a");
        // As a copy by TEMPLATE has them.
        expect(await allowed("reader", "table_privilege('item', 'SELECT')", "itest_dev_a")).toBe(true);
        expect(await allowed("team", "table_privilege('shared', 'INSERT')", "itest_dev_a")).toBe(true);
        warnings.length = 0;

        await run(
          "itest_base",
          `ALTER TABLE theirs OWNER TO writer; GRANT SELECT ON theirs TO dev; ALTER TABLE theirs2 OWNER TO writer;
           ALTER TABLE theirs3 OWNER TO writer; ALTER TABLE theirs4 OWNER TO writer; ALTER DEFAULT PRIVILEGES GRANT SELECT ON TABLES TO writer;`
        );

        await run("postgres", "ALTER ROLE reader IN DATABASE itest_base SET statement_timeout = '1s'");
        const before = await databaseRow();

        await promote(ctx);

        expect(await databaseRow()).toEqual(before);
        expect([await ownerOf("item"), await ownerOf("shared"), await ownerOf("theirs")]).toEqual(["dev", "team", "dev"]);
        expect(await allowed("reader", "table_privilege('item', 'SELECT')")).toBe(true);
        expect(await allowed("reader", "table_privilege('theirs', 'SELECT')")).toBe(true);
        const [, lost] = warnings;

        expect(warnings).toEqual([
          expect.stringContaining("no migration adapter"),
          expect.stringContaining("could not keep all owners and permissions of itest_base: "),
          expect.stringContaining("the setting statement_timeout of role reader"),
        ]);

        // Up to Postgres 14 the schema public is not of the database's owner, who may use it, but not let others use it.
        expect(lost).toContain(
          major < 15 ? "of SCHEMA public (only its owner can change them), the owner of TABLE" : "the owner of TABLE public.theirs ("
        );

        expect(lost).toMatch(/, and [23] more\. A superuser can set them, and the backup still has them$/);
        expect(await run("itest_base", "SELECT count(*)::int AS count FROM theirs")).toEqual([{ count: 0 }]);
      },
      TIMEOUT
    );

    it.skipIf(major < 16)(
      "says so when the database itself gets another owner",
      async () => {
        const warnings: string[] = [];
        const server = serverIn(container, { name: "dev", password: "dev" });
        const ctx = makeCtx(server, ({ data }) => warnings.push(...(data.includes("could not keep") ? [data] : [])));

        await run("postgres", "CREATE ROLE owners; GRANT owners TO dev WITH INHERIT TRUE, SET FALSE");
        await run("postgres", "CREATE DATABASE itest_base OWNER owners");
        await createWorktreeDb(ctx, "itest_dev_a");

        await promote(ctx);

        expect(await databaseRow()).toMatchObject({ owner: "dev" });

        expect(warnings).toEqual([
          expect.stringMatching(
            / of itest_base: the owner of the database \(must be able to SET ROLE "owners"\)\. A superuser can set them/
          ),
        ]);
      },
      TIMEOUT
    );
  });
});
