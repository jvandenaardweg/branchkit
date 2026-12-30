/** Reading the tables in which Prisma notes migrations, on a real Postgres via testcontainers. Skipped without Docker. */
import { createHash } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { StartedPostgreSqlContainer } from "@testcontainers/postgresql";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { PgConnector } from "../pg-ports";
import { hasDocker, serverIn, startPostgres } from "../testing/postgres-container";
import { writeFiles } from "../testing/write-files";
import { rankPrismaFolders, readPrismaLogs } from "./prisma";

const suite = hasDocker() ? describe : describe.skip;

const FOLDERS = ["auth/migrations", "log/migrations", "shop/migrations"];

suite("the tables in which Prisma notes migrations, on a real Postgres", () => {
  let container: StartedPostgreSqlContainer;
  let connector: PgConnector;
  let dir: string;

  const run = (db: string, sql: string): Promise<unknown> => connector.withClient(db, (client) => client.query(sql));

  const note = (schema: string, name: string, sql: string | null): string => {
    const checksum = sql === null ? "NULL" : `'${createHash("sha256").update(sql).digest("hex")}'`;

    return `INSERT INTO ${schema}._prisma_migrations VALUES ('${name}', ${checksum});`;
  };

  beforeAll(async () => {
    container = await startPostgres(13);
    ({ connector } = serverIn(container));
    dir = await mkdtemp(join(tmpdir(), "branchkit-schema-"));

    await writeFiles(dir, {
      "auth/migrations/0_init/migration.sql": "CREATE TABLE login ();",
      "log/migrations/20260101000000_log/migration.sql": "CREATE TABLE log ();",
      "shop/migrations/0_init/migration.sql": "CREATE TABLE product ();",
    });

    for (const db of ["one", "none"]) {
      await run("postgres", `CREATE DATABASE ${db}`);
    }

    for (const schema of ["public", '"my auth"', "shut"]) {
      await run(
        "one",
        `CREATE SCHEMA IF NOT EXISTS ${schema}; CREATE TABLE ${schema}._prisma_migrations (migration_name text, checksum text)`
      );
    }

    await run("one", note("public", "0_init", "CREATE TABLE product ();") + note('"my auth"', "0_init", "CREATE TABLE login ();"));
    await run("one", note('"my auth"', "20260101000000_log", "edited since") + note('"my auth"', "20260102000000_gone", null));
  }, 120_000);

  afterAll(async () => {
    await container?.stop();
    await rm(dir, { force: true, recursive: true });
  });

  it("are one for each schema, the one that Prisma uses by itself first, without those that this user can't read", async () => {
    expect((await readPrismaLogs(connector, "one")).map(({ isDefault, rows, schema }) => [schema, isDefault, rows.length])).toEqual([
      ["public", true, 1],
      ["my auth", false, 3],
      ["shut", false, 0],
    ]);

    expect(await readPrismaLogs(connector, "none")).toEqual([]);
    await run("one", "CREATE ROLE reader; GRANT SELECT ON ALL TABLES IN SCHEMA public TO reader");
    await run("postgres", "ALTER DATABASE one SET role = reader");
    expect((await readPrismaLogs(connector, "one")).map(({ schema }) => schema)).toEqual(["public"]);
    await connector.withClient("postgres", (client) => client.query("ALTER DATABASE one RESET role"));
  });

  it("are of the folder with the most of what is in them, and by the names when that was edited", async () => {
    const [shop, auth] = await readPrismaLogs(connector, "one");
    const rank = (rows: typeof shop.rows): Promise<string[]> => rankPrismaFolders(FOLDERS, rows, [join(dir, "gone"), dir]);

    // Both have a `0_init`.
    expect((await rank(shop.rows))[0]).toBe("shop/migrations");
    expect((await rank(auth.rows))[0]).toBe("auth/migrations");
    expect(await rank(auth.rows.filter(({ name }) => name !== "0_init"))).toEqual(["log/migrations", "auth/migrations", "shop/migrations"]);
    // Nothing to choose, so nothing is read.
    expect(await rankPrismaFolders(["gone/migrations"], shop.rows, [dir])).toEqual(["gone/migrations"]);
  });
});
