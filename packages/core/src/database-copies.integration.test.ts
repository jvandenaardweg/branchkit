/**
 * What a copy of a database keeps that is not in its rows or its schema, against real servers: the oldest that Branchkit works
 * with, and a recent one, as Postgres keeps these things in other columns since.
 */
import type { StartedPostgreSqlContainer } from "@testcontainers/postgresql";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { NoneAdapter } from "./adapters/none";
import type { PgConnector, PgToolRunner } from "./pg-ports";
import { hasDocker, serverIn, startPostgres } from "./testing/postgres-container";
import type { NamingConfig } from "./worktree-naming";
import { createWorktreeDb, promoteWorktreeDb, type WorktreeOpsContext } from "./worktree-ops";

const TIMEOUT = 60_000;
const NAMING: NamingConfig = { backupInfix: "_bak_", baseDbName: "itest_base", devDbPrefix: "itest_dev_", snapshotDbName: "itest_snap" };

const suite = hasDocker() ? describe : describe.skip;

suite.each([13, 18])("a copy on Postgres %i", (major) => {
  let container: StartedPostgreSqlContainer;
  let connector: PgConnector;
  let tools: PgToolRunner;

  beforeAll(async () => {
    container = await startPostgres(major);
    ({ connector, tools } = serverIn(container));
  }, 120_000);
  afterAll(() => container?.stop(), 120_000);

  const makeCtx = (): WorktreeOpsContext => ({ connector, migrations: new NoneAdapter(), naming: NAMING, onEvent: () => {}, tools });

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
});
