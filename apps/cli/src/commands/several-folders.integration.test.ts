/**
 * A repo with more than one folder of migrations, for the same database: a migration of any of them that ran on only one of the two
 * databases stops a merge. Against a real Postgres of its own (testcontainers) and real git worktrees. Needs Docker and
 * pg_dump/pg_restore on PATH; skips (never fails) without them.
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { writeFiles } from "@branchkit/core/testing/write-files";
import { describe, expect, it } from "vitest";

import { useProject } from "../testing/project";
import { systemPgMajor } from "../testing/system-pg";

const major = systemPgMajor();
const suite = major === null ? describe.skip : describe;

/** One of the tools, as far as Branchkit can tell. The migration of `day` is the newest one that its folder has then. */
interface Tool {
  /** What makes the table in which it notes what it ran. */
  createLog: string;
  files(name: string, day: number, sql: string): Record<string, string>;
  nameOf(name: string, day: number): string;
  /** What it notes when it has run that one. */
  note(name: string, day: number, sql: string): string;
  /** Where it runs a migration. */
  schema: string;
}

const sha = (text: string): string => createHash("sha256").update(text).digest("hex");
const dated = (name: string, day: number): string => `202601${String(day).padStart(2, "0")}120000_${name}`;
const whenOf = (day: number): number => Date.UTC(2026, 0, day, 12);

const prisma = (schema = "public"): Tool => ({
  createLog: `CREATE SCHEMA IF NOT EXISTS ${schema}; CREATE TABLE IF NOT EXISTS ${schema}._prisma_migrations (id serial PRIMARY KEY, checksum text NOT NULL,
    migration_name text NOT NULL, finished_at timestamptz)`,
  files: (name, day, sql) => ({ "migration_lock.toml": 'provider = "postgresql"\n', [`${dated(name, day)}/migration.sql`]: sql }),
  nameOf: dated,
  note: (name, day, sql) =>
    `INSERT INTO ${schema}._prisma_migrations (checksum, migration_name, finished_at) VALUES ('${sha(sql)}', '${dated(name, day)}', now())`,
  schema,
});

const LOG = "drizzle.__drizzle_migrations";

const createLog = (more: string): string =>
  `CREATE SCHEMA IF NOT EXISTS drizzle; CREATE TABLE IF NOT EXISTS ${LOG} (id serial PRIMARY KEY, hash text NOT NULL, created_at bigint${more})`;

const drizzle0: Tool = {
  createLog: createLog(""),
  files: (name, day, sql) => ({ [`${drizzle0.nameOf(name, day)}.sql`]: sql, "meta/_journal.json": "" }),
  nameOf: (name) => `${name === "init" ? "0000" : "0001"}_${name}`,
  note: (_, day, sql) => `INSERT INTO ${LOG} (hash, created_at) VALUES ('${sha(sql)}', ${whenOf(day)})`,
  schema: "public",
};

const drizzle1: Tool = {
  createLog: createLog(", name text, applied_at timestamptz DEFAULT now()"),
  files: (name, day, sql) => ({
    [`${dated(name, day)}/migration.sql`]: sql,
    [`${dated(name, day)}/snapshot.json`]: '{ "dialect": "postgres" }',
  }),
  nameOf: dated,
  note: (name, day, sql) => `INSERT INTO ${LOG} (hash, created_at, name) VALUES ('${sha(sql)}', ${whenOf(day)}, '${dated(name, day)}')`,
  schema: "public",
};

suite("several folders with migrations", () => {
  const project = useProject(major as number);
  const { cli, sql } = project;
  const own = "shop_dev_feature";
  const run = (command: string, ...argv: string[]) => cli([command, ...argv, "--worktree", project.feature]);
  const json = async (command: string, ...argv: string[]) => JSON.parse((await run(command, "--json", ...argv)).out);

  const names = async (db: string, table: string): Promise<unknown[]> =>
    (await sql(db, `SELECT name FROM ${table} ORDER BY id`)).map(({ name }) => name);

  /** Writes a migration in the folder `at` of `checkouts`. */
  const write = (checkouts: string[], at: string, tool: Tool, name: string, day: number, text: string): void => {
    for (const checkout of checkouts) {
      for (const [file, content] of Object.entries(tool.files(name, day, text))) {
        const path = join(checkout, at, file);
        const isJournal = file.endsWith("_journal.json");
        const { entries } = isJournal && existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : { entries: [] };

        mkdirSync(dirname(path), { recursive: true });
        entries.push({ idx: entries.length, tag: tool.nameOf(name, day), when: whenOf(day) });
        writeFileSync(path, isJournal ? JSON.stringify({ dialect: "postgresql", entries }) : content);
      }
    }
  };

  const migrate = (db: string, tool: Tool, name: string, day: number, text: string): Promise<unknown> =>
    sql(db, `${tool.createLog}; SET search_path TO ${tool.schema}; ${text}; ${tool.note(name, day, text)}`);

  /** The same, on the databases `dbs`, of a migration in the folder `at` of `checkouts`. */
  const change = async (checkouts: string[], dbs: string[], at: string, ...migration: [Tool, string, number, string]): Promise<void> => {
    write(checkouts, at, ...migration);

    for (const db of dbs) {
      await migrate(db, ...migration);
    }
  };

  const [FIRST, SECOND] = ["shop/migrations", "users/migrations"];
  const [PRODUCT, CUSTOMER] = ["product", "customer"].map((table) => `CREATE TABLE ${table} (id serial PRIMARY KEY, name text)`);
  const CHANGE = "INSERT INTO customer (name) VALUES ('seeded')";
  const both = (): string[] => [project.repo, project.feature];

  /** The two folders with a migration each that the base ran, and a branch of that. */
  const start = async (first: Tool, second: Tool): Promise<void> => {
    await change(both(), ["shop"], FIRST, first, "init", 1, PRODUCT);
    await change(both(), ["shop"], SECOND, second, "init", 2, CUSTOMER);
    await project.ok("reset", "--yes", "--worktree", project.feature);

    for (const at of both()) {
      await writeFiles(at, {
        "shop/drizzle.config.ts": "",
        "shop/package.json": "",
        "users/drizzle.config.ts": "",
        "users/package.json": "",
      });
    }
  };

  describe.each([
    ["Prisma, and Drizzle before 1.0", prisma(), drizzle0, "npx drizzle-kit migrate"],
    ["Prisma, and Drizzle 1.0", prisma(), drizzle1, "npx drizzle-kit migrate"],
    ["Prisma twice, in one table", prisma(), prisma(), "npx prisma migrate deploy"],
    ["Prisma twice, each in a schema", prisma(), prisma("users"), "npx prisma migrate deploy"],
    ["Drizzle before 1.0 twice, in one table", drizzle0, drizzle0, "npx drizzle-kit migrate"],
    ["Drizzle 1.0 twice, in one table", drizzle1, drizzle1, "npx drizzle-kit migrate"],
  ])("%s", (_, first, second, command) => {
    it("stops while a migration of the second ran on only one of the two databases, and merges when it ran on both", async () => {
      // With the name that one of the other folder gets, where a tool can give two the same.
      const [text, day] = [
        "ALTER TABLE customer ADD COLUMN age int; INSERT INTO customer (name) VALUES ('seeded')",
        second.schema === first.schema ? 4 : 3,
      ];

      const name = first === drizzle0 ? `${SECOND}/0001_change` : second.nameOf("change", day);

      await start(first, second);
      await sql("shop", `INSERT INTO ${second.schema}.customer (name) VALUES ('ann')`);
      await project.ok("reset", "--yes", "--worktree", project.feature);
      await change(both(), ["shop", own], FIRST, first, "change", 3, "ALTER TABLE product ADD COLUMN price int");
      await sql(own, "INSERT INTO product (name) VALUES ('chair')");
      expect(await json("merge", "--yes")).toMatchObject({ merged: true, tables: [{ inserted: 1, table: "product" }] });

      await change([project.feature], [own], SECOND, second, "change", day, text);
      await sql(own, "INSERT INTO product (name) VALUES ('rug')");
      expect(await json("diff")).toMatchObject({ migrations: { onlyInBase: [], onlyInBranch: [name] } });

      expect(await run("merge", "--yes")).toMatchObject({
        code: 2,
        err: [
          `error: shop lacks migrations that ${own} has: ${name}`,
          `Merge the code first and run \`branchkit run -- ${command}\` in ${project.repo}/users, then merge the data`,
        ].join("\n"),
      });

      await change([project.repo], ["shop"], SECOND, second, "change", day, text);
      expect(await json("merge", "--yes")).toMatchObject({ merged: true, tables: [{ inserted: 1, table: "product" }] });
      expect(await names("shop", "product")).toEqual(["chair", "rug"]);
      expect(await names("shop", `${second.schema}.customer`)).toEqual(["ann", "seeded"]);
      await sql("shop", `INSERT INTO ${second.schema}.customer (name, age) VALUES ('bob', 40)`);
      expect(await json("sync", "--yes")).toMatchObject({ merged: true, tables: [{ inserted: 1 }] });
      expect(await names(own, `${second.schema}.customer`)).toEqual(["ann", "seeded", "bob"]);
    }, 60_000);
  });

  it("names what each database lacks of every folder, the oldest first, and where to run that", async () => {
    await start(prisma(), drizzle1);
    await change([project.feature], [own], FIRST, prisma(), "price", 5, "ALTER TABLE product ADD COLUMN price int");
    await change([project.feature], [own], "log/migrations", prisma("log"), "log", 3, "CREATE TABLE entry ()");
    await change([project.feature], [own], SECOND, drizzle1, "age", 4, "ALTER TABLE customer ADD COLUMN age int");
    await change([project.repo], ["shop"], SECOND, drizzle1, "city", 4, "ALTER TABLE customer ADD COLUMN city text");
    writeFileSync(join(project.feature, "users", "drizzle.other.config.ts"), "");
    writeFileSync(join(project.feature, "log", "package.json"), "");
    const { code, error } = await json("merge", "--yes");
    const deploy = "`branchkit run -- npx prisma migrate deploy` in";

    expect(code).toBe("MIGRATIONS_DIFFER");

    expect(error.split("\n")).toEqual([
      `shop lacks migrations that ${own} has: 20260103120000_log, 20260104120000_age, 20260105120000_price`,
      // The main checkout has no folder `log` yet. Two configs beside the second one are a choice.
      `Merge the code first and run ${deploy} ${project.repo}/log and then \`branchkit run -- npx drizzle-kit migrate\` in ` +
        `${project.repo}/users with the config of ${SECOND} (\`--config\`) and then ${deploy} ${project.repo}/shop, then merge the data`,
      `${own} lacks migrations that shop has: 20260104120000_city`,
      `Merge the main branch into the code of ${project.feature} and run \`branchkit run -- npx drizzle-kit migrate\` in ` +
        `${project.feature}/users with the config of ${SECOND} (\`--config\`), then merge the data`,
    ]);

    // What no checkout has, nobody can look up.
    project.git("worktree", "remove", "--force", project.feature);
    const { err } = await project.cli(["merge", "feature", "--yes", "--worktree", project.repo]);

    expect(err).toContain(`in the package of ${project.repo} that 20260103120000_log comes from`);
    expect(err).toContain("into the code of its worktree and run `branchkit run -- npx drizzle-kit migrate` in its worktree/users, then");
  }, 60_000);

  it("says which of two folders a command is for, and which has a migration that both have a name for", async () => {
    const [shop, users] = ["prisma/shop/migrations", "prisma/users/migrations"];

    await change(both(), ["shop"], shop, prisma(), "init", 1, PRODUCT);
    await change(both(), ["shop"], users, prisma("users"), "init", 2, CUSTOMER);
    await project.ok("reset", "--yes", "--worktree", project.feature);
    const text = "SELECT 1";

    await change([project.feature], [own], users, prisma("users"), "same", 3, text);
    const deploy = `\`branchkit run -- npx prisma migrate deploy\` in ${project.repo}`;

    expect((await run("merge", "--yes")).err).toContain(`run ${deploy} with the schema of ${users} (\`--schema\`), then merge the data`);
    await change([project.feature], [own], shop, prisma(), "same", 3, text);
    const labels = [`${shop}/20260103120000_same`, `${users}/20260103120000_same`];

    expect((await json("diff")).migrations.onlyInBranch.toSorted()).toEqual(labels);
    expect((await run("merge", "--yes")).err).toContain(labels.join(", "));
  }, 60_000);

  it("gives the statement for a migration that Drizzle before 1.0 never runs any more", async () => {
    await start(prisma(), drizzle0);
    await change([project.repo], ["shop"], SECOND, drizzle0, "city", 6, "ALTER TABLE customer ADD COLUMN city text");
    await change([project.feature], [own], SECOND, drizzle0, "age", 5, "ALTER TABLE customer ADD COLUMN age int");
    const { err } = await run("merge", "--yes");

    expect(err).toContain(`-f users/migrations/0001_age.sql -c "INSERT INTO ${LOG} (hash, created_at) VALUES (`);
    expect(err).toContain(`in ${project.repo}, then merge the data\n\`npx drizzle-kit migrate\` never runs 0001_age on shop`);
  }, 60_000);

  it("runs that statement at the top of the worktree, also after a command for one of its packages", async () => {
    await start(prisma(), drizzle0);
    await change([project.repo], ["shop"], FIRST, prisma(), "price", 4, "ALTER TABLE product ADD COLUMN price int");
    await change([project.repo], ["shop"], SECOND, drizzle0, "city", 5, "ALTER TABLE customer ADD COLUMN city text");
    await change([project.feature], [own], SECOND, drizzle0, "age", 6, "ALTER TABLE customer ADD COLUMN age int");
    const { err } = await run("merge", "--yes");

    expect(err).toContain(`\`branchkit run -- npx prisma migrate deploy\` in ${project.feature}/shop and then \`branchkit run -- psql`);
    expect(err).toContain(`"\` in ${project.feature}, then merge the data`);
  }, 60_000);

  it("knows what the branch began with when a folder of Drizzle gets a table of its own", async () => {
    await start(drizzle0, drizzle0);

    for (const db of ["shop", own]) {
      await sql(db, `CREATE TABLE log (LIKE ${LOG} INCLUDING ALL); INSERT INTO log SELECT * FROM ${LOG} WHERE created_at = ${whenOf(2)}`);
      await sql(db, `DELETE FROM ${LOG} WHERE created_at = ${whenOf(2)}`);
      await sql(db, `${CHANGE}; ${drizzle0.note("change", 3, CHANGE).replace(LOG, "log")}`);
    }

    write(both(), SECOND, drizzle0, "change", 3, CHANGE);
    await sql(own, "INSERT INTO product (name) VALUES ('chair')");
    expect(await json("merge", "--yes")).toMatchObject({ merged: true, tables: [{ inserted: 1, table: "product" }] });
  }, 60_000);

  it.each([
    ["Prisma", prisma()],
    ["Drizzle before 1.0", drizzle0],
    ["Drizzle 1.0", drizzle1],
  ])(
    "doesn't take a folder of %s for another one while only one of the checkouts has it moved",
    async (_, tool) => {
      const [text, moved] = ["UPDATE product SET name = name || '!'", "db/migrations"];

      await change(both(), ["shop"], FIRST, tool, "init", 1, PRODUCT);
      await sql("shop", "INSERT INTO product (name) VALUES ('lamp')");
      await project.ok("reset", "--yes", "--worktree", project.feature);
      mkdirSync(join(project.feature, "db"));
      renameSync(join(project.feature, FIRST), join(project.feature, moved));
      await change([project.feature], [own], moved, tool, "change", 3, text);
      expect(await json("merge", "--yes")).toMatchObject({ code: "MIGRATIONS_DIFFER" });
      await change([project.repo], ["shop"], FIRST, tool, "change", 3, text);
      await sql(own, "INSERT INTO product (name) VALUES ('rug')");
      // Twice on the data that the branch began with, and `lamp` would be a change.
      expect(await json("merge", "--yes")).toMatchObject({ merged: true, tables: [{ inserted: 1, updated: 0 }] });
      expect(await names("shop", "product")).toEqual(["lamp!", "rug"]);
    },
    60_000
  );

  it.each([
    ["Prisma", prisma()],
    ["another folder of Drizzle", drizzle0],
  ])(
    "beside %s, goes on when Drizzle's table gets another name on the branch, and then on the base too",
    async (_, first) => {
      await start(first, drizzle0);

      for (const [id, db] of [own, "shop"].entries()) {
        await sql(db, `ALTER TABLE ${LOG} RENAME TO log`);
        await sql(own, `INSERT INTO product (name) VALUES ('chair ${id}')`);
        expect(await json("diff")).toMatchObject({ migrations: { onlyInBase: [], onlyInBranch: [] } });
        expect(await json("merge", "--yes")).toMatchObject({ merged: true, tables: [{ inserted: 1, table: "product" }] });
      }

      expect(await names("shop", "product")).toEqual(["chair 0", "chair 1"]);
    },
    60_000
  );

  it("says nothing of a folder that is for another database, also with a migration of the same name", async () => {
    await change(both(), ["shop"], FIRST, prisma(), "init", 1, PRODUCT);
    await project.ok("reset", "--yes", "--worktree", project.feature);
    write(both(), SECOND, drizzle0, "init", 2, CUSTOMER);
    write(both(), "log/migrations", prisma(), "init", 1, CUSTOMER);
    await change(both(), ["shop", own], FIRST, prisma(), "price", 2, "ALTER TABLE product ADD COLUMN price int DEFAULT 1");
    write(both(), "log/migrations", prisma(), "price", 2, "ALTER TABLE customer ADD COLUMN price int");
    await sql(own, "INSERT INTO product (name) VALUES ('chair')");
    const { code, err } = await run("merge", "--yes");

    expect(code, err).toBe(0);
    expect(err).not.toContain("migrations");
    expect(await names("shop", "product")).toEqual(["chair"]);
  }, 60_000);

  it.each([
    ["Prisma", prisma(), "npx prisma migrate deploy"],
    ["Drizzle before 1.0", drizzle0, "npx drizzle-kit migrate"],
    ["Drizzle 1.0", drizzle1, "npx drizzle-kit migrate"],
  ])(
    "stops at the first migrations of a project with %s, while only the branch has their folder",
    async (_, tool, command) => {
      await change([project.feature], [own], FIRST, tool, "init", 1, "CREATE VIEW cheap AS SELECT 1 AS one");
      await writeFiles(project.feature, { "shop/drizzle.config.ts": "", "shop/package.json": "" });
      await sql(own, "INSERT INTO item VALUES (3)");

      expect(await run("merge", "--yes")).toMatchObject({
        code: 2,
        err: [
          `error: shop lacks migrations that ${own} has: ${tool.nameOf("init", 1)}`,
          `Merge the code first and run \`branchkit run -- ${command}\` in ${project.repo}/shop, then merge the data`,
        ].join("\n"),
      });
    },
    60_000
  );

  it("stops when it can't read what was run on one of the databases", async () => {
    await change(both(), ["shop"], FIRST, prisma(), "init", 1, PRODUCT);
    await project.ok("reset", "--yes", "--worktree", project.feature);
    await sql("shop", "ALTER TABLE _prisma_migrations DROP COLUMN finished_at");
    expect(await json("merge", "--yes")).toMatchObject({ code: "MIGRATIONS_UNREADABLE" });
  }, 60_000);

  it("doesn't say that a promote works without, when a migration can't be run on the data that the branch began with", async () => {
    const text = "INSERT INTO item SELECT max(id) + 1 FROM item; ALTER TABLE item ADD CHECK (id > 1)";

    write(both(), FIRST, prisma(), "init", 1, PRODUCT);
    await sql("shop", "DELETE FROM item WHERE id = 1");
    await sql(own, "DELETE FROM item WHERE id = 1");
    await change(both(), ["shop", own], SECOND, drizzle1, "positive", 2, text);
    const { code, error } = await json("merge", "--yes");

    expect(code).toBe("MIGRATIONS_FAILED");
    expect(error).not.toContain("promote");
  }, 60_000);
});
