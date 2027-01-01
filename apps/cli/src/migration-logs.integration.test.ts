/** Telling which migrations a project ran, by the tables of its tools, on a real Postgres. Needs Docker, and skips without it. */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { MigrationAdapter } from "@branchkit/core/adapters/adapter";
import { writeFiles } from "@branchkit/core/testing/write-files";
import { createConnector } from "@branchkit/node/pg-client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { type CliContext, detectMigration } from "./context";
import { findMigrationLogs, type MigrationLogs } from "./migration-logs";
import { useServer } from "./testing/server";
import { systemPgMajor } from "./testing/system-pg";

const major = systemPgMajor();
const suite = major === null ? describe.skip : describe;

const sha = (text: string): string => createHash("sha256").update(text).digest("hex");
const [BASE, BRANCH] = ["logs_base", "logs_branch"];
const OWN = "drizzle.__drizzle_migrations";

suite("what the migration tools of a project ran", () => {
  const { sql, uriFor } = useServer(major as number);
  const checked = {} as MigrationAdapter;
  let tmp = "";
  /** The primary checkout, and the one of the branch. */
  let [main, branch] = ["", ""];

  beforeEach(async () => {
    tmp = realpathSync(mkdtempSync(join(tmpdir(), "branchkit-logs-")));
    [main, branch] = [join(tmp, "main"), join(tmp, "branch")];

    for (const root of [main, branch]) {
      mkdirSync(root);
      execFileSync("git", ["init", "-q", root]);
    }

    for (const db of [BASE, BRANCH]) {
      await sql("postgres", `DROP DATABASE IF EXISTS ${db} WITH (FORCE)`);
      await sql("postgres", `CREATE DATABASE ${db}`);
    }
  });

  afterEach(() => {
    rmSync(tmp, { force: true, recursive: true });
  });

  const find = async (named?: string, params = ""): Promise<MigrationLogs> => {
    const context = {
      connectionStringForDb: (name: string) => `${uriFor(name)}${params}`,
      ctx: { connector: createConnector(uriFor("postgres")), migrations: checked },
      migration: await detectMigration(main, named),
      naming: { baseDbName: BASE },
    } as unknown as CliContext;

    return findMigrationLogs(context, BRANCH, [branch, main]);
  };

  /** The table, the first folder and the schema of each. */
  const describeAll = async (named?: string, params?: string) =>
    (await find(named, params)).histories.map(({ adapter, table }) => [table, adapter.migrationsRelativePath, adapter.schema]);

  /** A folder with one migration of Prisma, in both checkouts. Its SQL names the folder. */
  const prisma = async (folder: string, name = "0_init", roots = [main, branch]): Promise<void> => {
    for (const root of roots) {
      await writeFiles(root, { [`${folder}/${name}/migration.sql`]: `-- ${folder}`, [`${folder}/migration_lock.toml`]: "" });
    }
  };

  const prisma8 = async (at: string, to: string, roots = [main, branch]): Promise<void> => {
    for (const root of roots) {
      await writeFiles(root, { [`${at}/migrations/app/20260102T0900_${to}/migration.json`]: JSON.stringify({ from: null, to }) });
    }
  };

  const drizzle = async (folder: string, when: number): Promise<void> => {
    await writeFiles(main, { [`${folder}/meta/_journal.json`]: JSON.stringify({ entries: [{ idx: 0, tag: "0000_init", when }] }) });
  };

  /** Prisma's table in the schema `schema` of `dbs`, with what it ran of `folders`. */
  const ran = async (dbs: string[], schema: string, ...folders: string[]): Promise<void> => {
    for (const db of dbs) {
      await sql(
        db,
        `CREATE SCHEMA IF NOT EXISTS ${schema}; CREATE TABLE ${schema}._prisma_migrations (migration_name text, checksum text)`
      );

      for (const folder of folders) {
        await sql(db, `INSERT INTO ${schema}._prisma_migrations VALUES ('0_init', '${sha(`-- ${folder}`)}')`);
      }
    }
  };

  const ran8 = async (dbs: string[], to: string): Promise<void> => {
    for (const db of dbs) {
      await sql(
        db,
        `CREATE SCHEMA prisma; CREATE TABLE prisma.signatures (space text, core_hash text); INSERT INTO prisma.signatures VALUES ('app', '${to}');
          CREATE TABLE prisma.ledger (id serial, space text, migration_name text, origin_core_hash text, destination_core_hash text);
          INSERT INTO prisma.ledger (space, migration_name, destination_core_hash) VALUES ('app', '20260102T0900_${to}', '${to}')`
      );
    }
  };

  const ranDrizzle = async (dbs: string[], table: string, when: number): Promise<void> => {
    for (const db of dbs) {
      await sql(
        db,
        `CREATE SCHEMA IF NOT EXISTS drizzle; CREATE TABLE ${table} (id serial PRIMARY KEY, hash text NOT NULL, created_at bigint);
          INSERT INTO ${table} (hash, created_at) VALUES ('${sha(String(when))}', ${when})`
      );
    }
  };

  it("is what the project is checked with while it has one folder, or none", async () => {
    expect(await find()).toMatchObject({ histories: [], severalFolders: false });
    await ran([BASE, BRANCH], "public", "prisma/migrations");
    await prisma("prisma/migrations");
    const { histories, severalFolders } = await find();

    expect(histories[0].adapter).toBe(checked);
    expect(histories).toEqual([{ adapter: checked }]);
    expect(severalFolders).toBe(false);
  });

  it("is of the folder that only the branch has, when the project had none", async () => {
    await prisma("db/migrations", "0_init", [branch]);
    await ran([BRANCH], "public", "db/migrations");
    expect(await describeAll()).toEqual([["public._prisma_migrations", "db/migrations", undefined]]);
  });

  it("is one for each table of Prisma, of the folder that it has the most of", async () => {
    await prisma("a/migrations");
    await prisma("b/migrations");
    await ran([BASE, BRANCH], "public", "b/migrations");
    await ran([BRANCH], "auth", "a/migrations");

    expect(await describeAll()).toEqual([
      ["public._prisma_migrations", "b/migrations", undefined],
      ["auth._prisma_migrations", "a/migrations", "auth"],
    ]);

    // Named in the connection string, so there it is the schema of the project.
    expect(await describeAll(undefined, "?schema=auth")).toEqual([
      ["public._prisma_migrations", "b/migrations", "public"],
      ["auth._prisma_migrations", "a/migrations", "auth"],
    ]);

    // The other folder is read too.
    const { histories, severalFolders } = await find();

    expect(await histories[1].adapter.locate?.([main], "0_init")).toMatchObject({ folder: "a/migrations" });
    expect(severalFolders).toBe(true);
  });

  it("is not of a tool that the project has no folder of", async () => {
    await prisma("a/migrations");
    await prisma("b/migrations");
    await ranDrizzle([BASE, BRANCH], OWN, 1);
    expect(await describeAll()).toEqual([]);

    for (const folder of ["a", "b"]) {
      rmSync(join(main, folder), { recursive: true });
      rmSync(join(branch, folder), { recursive: true });
    }

    await drizzle("a/drizzle", 1);
    await drizzle("b/drizzle", 2);
    await ran([BASE, BRANCH], "public", "a/migrations");
    expect(await describeAll()).toEqual([[OWN, "a/drizzle", undefined]]);
  });

  it("is one for each table of Drizzle, also when that got another name on the branch only", async () => {
    await drizzle("a/drizzle", 1);
    await drizzle("b/drizzle", 2);
    await ranDrizzle([BASE, BRANCH], OWN, 1);
    await ranDrizzle([BASE], "public.log", 2);
    await ranDrizzle([BRANCH], "public.renamed", 2);

    expect(await describeAll()).toEqual([
      [OWN, "a/drizzle", undefined],
      ["public.renamed", "b/drizzle", undefined],
    ]);

    const connector = createConnector(uriFor("postgres"));
    const { histories } = await find();
    const read = (db: string) => Promise.all(histories.map(({ adapter }) => adapter.listAppliedMigrations(connector, db, [main])));

    expect(await read(BASE)).toEqual([["0000_init"], ["0000_init"]]);
    expect(await read(BRANCH)).toEqual([["0000_init"], ["0000_init"]]);
  });

  it("is of the folder with the same SQL, when Drizzle 1.0 made two with one name", async () => {
    const name = "20260101000000_tenant";

    for (const folder of ["a", "b"]) {
      await writeFiles(main, { [`${folder}/drizzle/${name}/migration.sql`]: folder, [`${folder}/drizzle/${name}/snapshot.json`]: "{}" });
    }

    for (const [table, folder] of [
      [OWN, "b"],
      ["public.log", "a"],
    ]) {
      await ranDrizzle([BASE, BRANCH], table, 1);
      await sql(BRANCH, `UPDATE ${table} SET hash = '${sha(folder)}', created_at = ${Date.UTC(2026, 0, 1)}`);
    }

    expect(await describeAll()).toEqual([
      ["public.log", "a/drizzle", undefined],
      [OWN, "b/drizzle", undefined],
    ]);
  });

  it("is one for all projects of Django, beside another tool, once it ran", async () => {
    await prisma("prisma/migrations");
    await ran([BASE, BRANCH], "public", "prisma/migrations");

    for (const at of ["api", "admin"]) {
      await writeFiles(main, { [`${at}/manage.py`]: "import django\n", [`${at}/shop/migrations/0001_initial.py`]: "class Migration:\n" });
    }

    expect(await find()).toMatchObject({ severalFolders: false });
    await sql(BRANCH, "CREATE TABLE django_migrations (id serial, app text, name text)");

    expect(await describeAll()).toEqual([
      ["public._prisma_migrations", "prisma/migrations", undefined],
      ["django_migrations", "admin", undefined],
    ]);
  });

  describe("with Alembic", () => {
    it("says nothing of a folder beside Prisma that is for the database of another program", async () => {
      await prisma("prisma/migrations");
      await ran([BASE, BRANCH], "public", "prisma/migrations");
      await alembic("jobs/alembic", "aa");
      expect(await find()).toMatchObject({ folders: [{ tool: "prisma7" }], severalFolders: false });

      await ranAlembic([BASE], "public.alembic_version", "aa");
      expect(await find()).toMatchObject({ severalFolders: true });
    });

    const alembic = async (folder: string, revision: string, roots = [main, branch]): Promise<void> => {
      for (const root of roots) {
        await writeFiles(root, {
          [`${folder}/script.py.mako`]: "",
          [`${folder}/versions/${revision}_init.py`]: `revision = "${revision}"`,
        });
      }
    };

    const ranAlembic = async (dbs: string[], table: string, revision: string): Promise<void> => {
      for (const db of dbs) {
        await sql(
          db,
          `CREATE SCHEMA IF NOT EXISTS audit; CREATE TABLE ${table} (version_num varchar(32) PRIMARY KEY);
            INSERT INTO ${table} VALUES ('${revision}')`
        );
      }
    };

    const logsOf = ({ logs }: MigrationLogs): string[] => [...new Set(logs.map(({ schema, table }) => `${schema}.${table}`))];

    it("is what the project is checked with, and knows the table that got another name", async () => {
      await alembic("alembic", "aa");
      await ranAlembic([BASE, BRANCH], "audit.migrated", "aa");
      const found = await find();

      expect(found.histories).toEqual([{ adapter: checked }]);
      expect(logsOf(found)).toEqual(["audit.migrated"]);
    });

    it("is of the folder that only the branch has, also before anything ran", async () => {
      await alembic("api/alembic", "aa", [branch]);
      expect(await describeAll()).toEqual([["api/alembic (Alembic)", "api/alembic", undefined]]);
    });

    it("is one for each folder that ran, and none has what ran of another", async () => {
      await alembic("a/alembic", "aa");
      await alembic("b/alembic", "bb");
      await alembic("c/alembic", "cc");
      await ranAlembic([BASE, BRANCH], "public.alembic_version", "aa");
      await ranAlembic([BRANCH], "audit.b_version", "bb");

      const found = await find();
      const connector = createConnector(uriFor("postgres"));
      const read = (db: string) => Promise.all(found.histories.map(({ adapter }) => adapter.listAppliedMigrations(connector, db, [main])));

      expect(found.severalFolders).toBe(true);
      expect(found.histories.map(({ table }) => table)).toEqual(["a/alembic (Alembic)", "b/alembic (Alembic)"]);
      expect(logsOf(found)).toEqual(["public.alembic_version", "audit.b_version"]);
      expect(await read(BASE)).toEqual([["aa_init"], []]);
      expect(await read(BRANCH)).toEqual([["aa_init"], ["bb_init"]]);
    });

    it("is of the folder that the project names, also when no checkout has it", async () => {
      await alembic("old/alembic", "aa", [main]);
      const context = await detectMigration(main);

      rmSync(join(main, "old"), { recursive: true });
      expect(context).toMatchObject({ migrationsPath: "old/alembic" });

      const { histories } = await findMigrationLogs(
        {
          ctx: { connector: createConnector(uriFor("postgres")), migrations: checked },
          migration: context,
          naming: { baseDbName: BASE },
        } as unknown as CliContext,
        BRANCH,
        [branch, main]
      );

      expect(histories).toEqual([{ adapter: checked }]);
    });
  });

  describe("with Prisma 8", () => {
    it("is one history with the Prisma 7 that its package comes from, where a database never had that", async () => {
      const listed = async () => (await find("a/migrations/app")).histories[0].adapter.listOnDiskMigrations(main);

      for (const at of ["a", "b"]) {
        await prisma(`${at}/prisma/migrations`);
        await writeFiles(main, { [`${at}/package.json`]: "" });
        await writeFiles(branch, { [`${at}/package.json`]: "" });
      }

      await prisma8("a", "h1");
      await ran8([BASE, BRANCH], "h1");
      await ran([BASE], "public", "a/prisma/migrations");
      expect(await describeAll("a/migrations/app")).toEqual([["prisma.ledger", "a/migrations/app", undefined]]);
      expect(await listed()).toEqual(["0_init", "20260102T0900_h1"]);

      // Not that of another package.
      await sql(BASE, `UPDATE _prisma_migrations SET checksum = '${sha("-- b/prisma/migrations")}'`);

      expect(await describeAll("a/migrations/app")).toEqual([
        ["prisma.ledger", "a/migrations/app", undefined],
        ["public._prisma_migrations", "b/prisma/migrations", undefined],
      ]);

      expect(await listed()).toEqual(["20260102T0900_h1"]);

      // Both have it, so each table can be compared by itself.
      await ran([BRANCH], "public", "a/prisma/migrations");
      await sql(BASE, `UPDATE _prisma_migrations SET checksum = '${sha("-- a/prisma/migrations")}'`);
      expect((await describeAll("a/migrations/app")).map(([table]) => table)).toEqual(["prisma.ledger", "public._prisma_migrations"]);
    });

    it("is of the package that has what was run, whichever is checked", async () => {
      await prisma8("a", "h1");
      await prisma8("b", "h2");
      expect(await describeAll("a/migrations/app")).toEqual([]);
      await ran8([BASE, BRANCH], "h2");
      expect(await describeAll("a/migrations/app")).toEqual([["prisma.ledger", "b/migrations/app", undefined]]);
      expect((await find("a/migrations/app")).histories[0].needsConfig).toBe(false);
      // Its command takes the first one by itself, and that can be for the other folder.
      await writeFiles(branch, { "prisma.b.config.ts": "", "prisma.config.ts": "" });
      expect((await find("a/migrations/app")).histories[0].needsConfig).toBe(true);
    });

    it("is what the project is checked with after an upgrade, also while each checkout has one of the two folders", async () => {
      await prisma("prisma/migrations", "0_init", [branch]);
      await prisma8(".", "h1", [main]);
      expect(await find()).toMatchObject({ histories: [{ adapter: checked }], severalFolders: false });
      await prisma("other/migrations", "0_init");
      expect((await find()).severalFolders).toBe(true);
    });
  });
});
