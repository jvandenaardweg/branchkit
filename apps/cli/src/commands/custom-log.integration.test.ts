/**
 * A project whose `drizzle.config.ts` gives the table that Drizzle notes its migrations in another name. Branchkit doesn't read that
 * file, so it has to find the table. Against a real Postgres of its own (testcontainers) and real git worktrees. Needs Docker and
 * pg_dump/pg_restore on PATH; skips (never fails) without them.
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { beforeEach, describe, expect, it } from "vitest";

import { type Ran, useProject } from "../testing/project";
import { systemPgMajor } from "../testing/system-pg";

const major = systemPgMajor();
const suite = major === null ? describe.skip : describe;

suite("a log of Drizzle with another name", () => {
  const project = useProject(major as number);
  const { cli, ok, sql } = project;
  const own = "shop_dev_feature";
  const LOG = `audit."My log"`;
  const run = (command: string, at: string, ...argv: string[]): Promise<Ran> => cli([command, ...argv, "--worktree", at]);
  const json = async (command: string, at: string, ...argv: string[]) => JSON.parse((await run(command, at, "--json", ...argv)).out);
  const names = async (db: string): Promise<unknown[]> => (await sql(db, "SELECT name FROM product ORDER BY id")).map(({ name }) => name);

  const count = async (db: string, table: string): Promise<unknown> =>
    (await sql(db, `SELECT count(*)::int AS count FROM ${table}`))[0].count;

  describe.each([
    ["before 1.0", false],
    ["1.0", true],
  ])("with Drizzle Kit %s", (_, isNew) => {
    const nameOf = (name: string, day: number): string => (isNew ? `2026010${day}120000_${name}` : `000${day - 1}_${name}`);
    const whenOf = (day: number): number => Date.UTC(2026, 0, day, 12, 0, 0, isNew ? 0 : 345);

    /** Writes a migration in `checkouts`, in the folder `drizzle` of `inside`. The first one is of day 1, and so on. */
    const generate = (checkouts: string[], name: string, day: number, text: string, inside = ""): void => {
      for (const checkout of checkouts) {
        const folder = join(checkout, inside, "drizzle");

        if (isNew) {
          mkdirSync(join(folder, nameOf(name, day)), { recursive: true });
          writeFileSync(join(folder, nameOf(name, day), "migration.sql"), text);
          writeFileSync(join(folder, nameOf(name, day), "snapshot.json"), '{ "dialect": "postgres" }');
        } else {
          const hasInit = existsSync(join(folder, `${nameOf("init", 1)}.sql`));
          const tags = [...(hasInit ? [["init", 1] as const] : []), [name, day] as const];
          const entries = tags.map(([tag, of], idx) => ({ idx, tag: nameOf(tag, of), when: whenOf(of) }));

          mkdirSync(join(folder, "meta"), { recursive: true });
          writeFileSync(join(folder, "meta", "_journal.json"), JSON.stringify({ entries }));
          writeFileSync(join(folder, `${nameOf(name, day)}.sql`), text);
        }
      }
    };

    /** Runs a migration as Drizzle does. */
    const migrate = async (db: string, name: string, day: number, text: string, log = LOG): Promise<void> => {
      const hash = createHash("sha256").update(text).digest("hex");
      const [more, values] = isNew ? [", name", `, '${nameOf(name, day)}'`] : ["", ""];

      await sql(db, `${text}; INSERT INTO ${log} (hash, created_at${more}) VALUES ('${hash}', ${whenOf(day)}${values})`);
    };

    const createLog = (log: string): string =>
      `CREATE SCHEMA IF NOT EXISTS audit; CREATE TABLE ${log} (id serial PRIMARY KEY, hash text NOT NULL, created_at bigint${
        isNew ? ", name text, applied_at timestamptz DEFAULT now()" : ""
      })`;

    const INIT = "CREATE TABLE product (id serial PRIMARY KEY, name text NOT NULL)";
    const VIEW = "CREATE VIEW cheap AS SELECT 1 AS one";

    beforeEach(async () => {
      await sql("shop", createLog(LOG));
      generate([project.repo, project.feature], "init", 1, INIT);
      await migrate("shop", "init", 1, INIT);
      await sql("shop", "INSERT INTO product (name) VALUES ('lamp')");
      await ok("reset", "--yes", "--worktree", project.feature);
    }, 60_000);

    it("is not merged, and is what the migrations are checked by", async () => {
      expect(await json("status", project.feature)).toMatchObject({ migrations: { ahead: [], pending: [], state: "in_sync" } });
      generate([project.feature], "cheap", 2, VIEW);
      expect(await json("status", project.feature)).toMatchObject({ migrations: { pending: [nameOf("cheap", 2)], state: "pending" } });
      expect((await run("promote", project.feature, "--yes")).err).toContain(`pending migration(s) on disk but not applied in "${own}"`);
      await migrate(own, "cheap", 2, VIEW);
      await sql(own, "INSERT INTO product (name) VALUES ('chair')");
      expect(await json("status", project.feature)).toMatchObject({ migrations: { ahead: [nameOf("cheap", 2)], state: "ahead" } });

      const diff = await json("diff", project.feature);

      expect(diff.migrations).toEqual({ onlyInBase: [], onlyInBranch: [nameOf("cheap", 2)] });
      expect(diff.data.tables.map(({ ref }: { ref: { table: string } }) => ref.table)).toEqual(["product"]);
      expect((await run("diff", project.feature, "My log")).err).toContain(`neither shop nor ${own} has a table My log`);

      for (const command of ["merge", "promote"]) {
        expect(await run(command, project.feature, "--yes")).toMatchObject({ code: 2, err: expect.stringContaining(nameOf("cheap", 2)) });
      }

      expect(await count("shop", LOG)).toBe(1);

      // The code is merged, and the migration run.
      generate([project.repo], "cheap", 2, VIEW);
      await migrate("shop", "cheap", 2, VIEW);
      expect(await json("merge", project.feature, "--yes")).toMatchObject({ merged: true, tables: [{ inserted: 1, table: "product" }] });
      expect(await names("shop")).toEqual(["lamp", "chair"]);
      expect(await count("shop", LOG)).toBe(2);
      await sql("shop", "INSERT INTO product (name) VALUES ('rug')");
      expect((await run("sync", project.feature, "--yes")).code).toBe(0);
      expect(await count(own, LOG)).toBe(2);
      await sql(own, `UPDATE ${LOG} SET hash = 'edited' WHERE id = 1`);
      expect(await run("promote", project.feature, "--yes")).toMatchObject({ code: 0, err: expect.not.stringContaining("My log") });
    }, 60_000);

    it("keeps the first migration of a project from a merge and a promote, while only the branch has its folder", async () => {
      await sql("shop", `DROP TABLE ${LOG}, product`);
      rmSync(join(project.repo, "drizzle"), { recursive: true });
      await ok("reset", "--yes", "--worktree", project.feature);
      await sql(own, createLog(LOG));
      await migrate(own, "init", 1, INIT);

      for (const [command, why] of [
        ["merge", `shop lacks migrations that ${own} has: `],
        ["promote", "Drizzle ran migrations on only one of the two databases"],
      ]) {
        expect(await run(command, project.feature, "--yes")).toMatchObject({ code: 2, err: expect.stringContaining(why) });
      }
    }, 60_000);

    it("is the one in use when the project moved to another table", async () => {
      await sql("shop", `${createLog("done")}; INSERT INTO done TABLE ${LOG}; SELECT setval('done_id_seq', 1)`);
      await ok("reset", "--yes", "--worktree", project.feature);
      // Its code was taken back.
      await migrate(own, "cheap", 2, VIEW, "done");
      expect(await json("status", project.feature)).toMatchObject({ migrations: { state: "ahead" } });

      for (const command of ["merge", "promote"]) {
        expect((await run(command, project.feature, "--yes")).code).toBe(2);
      }

      expect(await count("shop", "done")).toBe(1);
    }, 60_000);

    it("is where a command notes a migration that Drizzle passes over", async () => {
      const LATE = "CREATE VIEW late AS SELECT 1 AS one";

      generate([project.feature], "cheap", 2, VIEW);
      await migrate(own, "cheap", 2, VIEW);
      generate([project.repo], "late", 3, LATE);
      await migrate("shop", "late", 3, LATE);
      const { err } = await run("merge", project.feature, "--yes");

      expect(err).toContain(`shop lacks migrations that ${own} has: ${nameOf("cheap", 2)}`);
      expect(err.includes(String.raw`-c "INSERT INTO audit.\"My log\" (hash, created_at) VALUES`)).toBe(!isNew);
    }, 60_000);

    it("does not take a table of the project for one, with the same columns", async () => {
      await sql("shop", createLog("file"));
      await sql("shop", `INSERT INTO file (hash, created_at) VALUES ('${"a".repeat(64)}', 1)`);
      await ok("reset", "--yes", "--worktree", project.feature);
      await sql(own, `INSERT INTO file (hash, created_at) VALUES ('${"b".repeat(64)}', 2)`);
      expect(await json("status", project.feature)).toMatchObject({ migrations: { state: "in_sync" } });
      expect(await json("merge", project.feature, "--yes")).toMatchObject({ merged: true, tables: [{ inserted: 1, table: "file" }] });
      expect(await count("shop", "file")).toBe(2);
    }, 60_000);

    it("stops at what can be one when nothing in it is known, unless it is skipped", async () => {
      await sql("shop", `UPDATE ${LOG} SET created_at = 1, hash = '${"a".repeat(64)}'${isNew ? ", name = 'gone'" : ""}`);
      // An empty one of Drizzle itself is no reason to go on.
      await sql("shop", `CREATE SCHEMA drizzle; ${createLog("drizzle.__drizzle_migrations")}`);
      await ok("reset", "--yes", "--worktree", project.feature);
      await sql(own, "INSERT INTO product (name) VALUES ('chair')");
      expect((await run("promote", project.feature, "--yes")).code).toBe(2);
      // The same in both, so there is nothing to bring over.
      expect((await run("merge", project.feature, "--yes")).code).toBe(0);
      await sql(own, `INSERT INTO product (name) VALUES ('rug'); INSERT INTO ${LOG} (hash, created_at) VALUES ('${"b".repeat(64)}', 5)`);

      expect(await run("merge", project.feature, "--yes")).toMatchObject({
        code: 2,
        err: expect.stringContaining("audit.My log has changes, but it may be where Drizzle notes its migrations"),
      });

      expect(await names("shop")).toEqual(["lamp", "chair"]);
      expect((await run("merge", project.feature, "--yes", "--skip", "audit.My log")).code).toBe(0);
      expect(await names("shop")).toEqual(["lamp", "chair", "rug"]);
      expect(await count("shop", LOG)).toBe(1);
    }, 60_000);

    it("counts what ran on only one of the two while it is empty in the other", async () => {
      await sql("shop", `DELETE FROM ${LOG}`);
      await ok("reset", "--yes", "--worktree", project.feature);
      expect(await json("merge", project.feature, "--yes")).toMatchObject({ tables: [] });
      generate([project.feature], "cheap", 2, VIEW);
      await migrate(own, "cheap", 2, VIEW);
      expect(await run("merge", project.feature, "--yes")).toMatchObject({ code: 2, err: expect.stringContaining(nameOf("cheap", 2)) });
      expect(await count("shop", LOG)).toBe(0);
    }, 60_000);

    it("is found for a folder that is not checked too", async () => {
      const [log, text] = ["public.other_log", "CREATE TABLE store (id serial PRIMARY KEY, name text)"];

      generate([project.repo, project.feature], "init", 1, text, "packages/b");
      await sql("shop", createLog(log));
      await migrate("shop", "init", 1, text, log);
      await ok("reset", "--yes", "--worktree", project.feature);
      expect(await json("status", project.feature)).toMatchObject({ migrations: { state: "in_sync" } });
      generate([project.feature], "cheap", 2, VIEW, "packages/b");
      await migrate(own, "cheap", 2, VIEW, log);
      await sql(own, "INSERT INTO store (name) VALUES ('amsterdam')");

      expect(await json("diff", project.feature)).toMatchObject({
        data: { tables: [{ ref: { table: "store" } }] },
        migrations: { onlyInBase: [], onlyInBranch: [nameOf("cheap", 2)] },
      });

      expect(await run("merge", project.feature, "--yes")).toMatchObject({ code: 2, err: expect.stringContaining(nameOf("cheap", 2)) });
      generate([project.repo], "cheap", 2, VIEW, "packages/b");
      await migrate("shop", "cheap", 2, VIEW, log);
      expect(await json("merge", project.feature, "--yes")).toMatchObject({ merged: true, tables: [{ inserted: 1, table: "store" }] });
      expect(await count("shop", log)).toBe(2);
    }, 60_000);

    it("is another one for a folder that only the branch has", async () => {
      const text = "CREATE TABLE store (id serial PRIMARY KEY, name text)";
      const [ofShop, log] = ["drizzle.__drizzle_migrations", "public.other_log"];

      // Newer than what the other folder has.
      await sql("shop", `CREATE SCHEMA drizzle; ${createLog(ofShop)}; INSERT INTO ${ofShop} TABLE ${LOG}; DROP TABLE ${LOG}`);
      generate([project.repo, project.feature], "cheap", 2, VIEW);
      await sql("shop", `SELECT setval('drizzle.__drizzle_migrations_id_seq', 1)`);
      await migrate("shop", "cheap", 2, VIEW, ofShop);
      await ok("reset", "--yes", "--worktree", project.feature);
      generate([project.feature], "store", 3, text, "packages/b");
      await sql(own, createLog(log));
      await migrate(own, "store", 3, text, log);
      const { code, err } = await run("merge", project.feature, "--yes");

      expect(code).toBe(2);
      expect(err).toContain(`shop lacks migrations that ${own} has: ${nameOf("store", 3)}`);

      expect(err).toContain(
        `npx drizzle-kit migrate\` in the folder of ${project.repo} with the Drizzle config of packages/b/drizzle, then`
      );

      expect(err).not.toContain("psql");
      expect(err).not.toContain(`${own} lacks`);
    }, 60_000);
  });

  it("is a table like any other in a project without Drizzle, until that has its config", async () => {
    const insert = (letter: string): string => `INSERT INTO file (hash, created_at) VALUES ('${letter.repeat(64)}', 1)`;

    await sql("shop", `CREATE TABLE file (id serial PRIMARY KEY, hash text NOT NULL, created_at bigint); ${insert("a")}`);
    await ok("reset", "--yes", "--worktree", project.feature);
    await sql(own, insert("b"));
    expect(await json("merge", project.feature, "--yes")).toMatchObject({ merged: true, tables: [{ inserted: 1, table: "file" }] });
    writeFileSync(join(project.feature, "drizzle.config.ts"), "");
    await sql(own, insert("c"));

    expect((await run("merge", project.feature, "--yes")).err).toContain(
      "file has changes, but it may be where Drizzle notes its migrations"
    );
  }, 60_000);
});
