/**
 * A project with Django, from its first branch to a merge and a promote, against a real Postgres of its own (testcontainers). Django itself is
 * a stand-in, as it needs Python. Needs Docker and pg_dump/pg_restore on PATH; skips (never fails) without them.
 */
import { chmodSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { delimiter, join } from "node:path";

import { writeFiles } from "@branchkit/core/testing/write-files";
import { afterEach, describe, expect, it, vi } from "vitest";

import { useShop } from "./testing/shop";
import { systemPgMajor } from "./testing/system-pg";

const major = systemPgMajor();
const suite = major === null ? describe.skip : describe;

const [BASE, BRANCH] = ["shop_development", "shop_dev_add_sale"];

const SALE = "ALTER TABLE product ADD COLUMN sale int; INSERT INTO django_migrations (app, name) VALUES ('shop', '0002_sale')";
const SITES = "CREATE TABLE sites (id int); INSERT INTO django_migrations (app, name) VALUES ('sites', '0001_initial')";

/** Runs the second migration, and with `SITES` set that of a package too, as when that is newer in the checkout. */
const PYTHON = `#!${process.execPath}
const { Client } = require(${JSON.stringify(createRequire(import.meta.url).resolve("pg"))});
if (process.argv.slice(2).join(" ") !== "manage.py migrate" || !require("node:fs").existsSync("manage.py")) process.exit(4);
const client = new Client(process.env.DATABASE_URL);
const sql = process.env.SITES ? ${JSON.stringify(`${SALE}; ${SITES}`)} : ${JSON.stringify(SALE)};
client.connect().then(() => client.query(sql)).then(() => client.end());
`;

suite("a project with Django, against a real Postgres", () => {
  const shop = useShop(major as number);
  const { cli, sql, uriFor } = shop;

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  /** A branch with a migration that ran there and on the base, and with a sale. */
  const start = async () => {
    const { repo, tmp } = shop;
    const git = (...args: string[]): string => shop.git(repo, "-c", "user.name=t", "-c", "user.email=t@example.com", ...args);

    const run = async (...argv: string[]) => {
      const { code, err, out } = await cli([...argv, "--json", "--worktree", repo]);

      return { code, err, json: out === "" ? null : JSON.parse(out) };
    };

    await writeFiles(repo, {
      ".env": `DATABASE_URL=${uriFor(BASE)}\n`,
      "api/manage.py": "import django\n",
      "api/shop/migrations/0001_initial.py": "class Migration:\n",
    });

    writeFileSync(join(tmp, "python"), PYTHON);
    chmodSync(join(tmp, "python"), 0o755);
    vi.stubEnv("PATH", `${tmp}${delimiter}${process.env.PATH}`);
    git("add", "-A");
    git("commit", "-q", "-m", "products");

    await sql(
      `CREATE TABLE product (id serial PRIMARY KEY, name text, price int); INSERT INTO product (name, price) VALUES ('lamp', 10), ('rug', 30);
       CREATE TABLE django_migrations (id serial PRIMARY KEY, app text, name text);
       INSERT INTO django_migrations (app, name) VALUES ('auth', '0001_initial'), ('shop', '0001_initial')`,
      BASE
    );

    git("switch", "-q", "-c", "add-sale");
    expect(await run("new")).toMatchObject({ code: 0, json: { database: BRANCH } });
    await writeFiles(repo, { "api/shop/migrations/0002_sale.py": "class Migration:\n" });
    expect((await run("status")).json).toMatchObject({ migrations: { pending: ["shop.0002_sale"], state: "pending" } });
    await sql(`${SALE}; UPDATE product SET sale = 8 WHERE name = 'lamp'`, BRANCH);
    git("add", "-A");
    git("commit", "-q", "-m", "sale");

    return { git, run };
  };

  it("holds a promote back until the code is merged, and runs the migration on what the branch began with for a merge", async () => {
    const { git, run } = await start();

    expect((await run("status")).json).toMatchObject({ migrations: { ahead: ["shop.0002_sale"], state: "ahead" } });
    expect((await run("diff")).json).toMatchObject({ migrations: { onlyInBase: [], onlyInBranch: ["shop.0002_sale"] } });
    expect(await run("promote", "--yes")).toMatchObject({ code: 2, err: expect.stringContaining("shop.0002_sale") });

    expect(await run("merge", "--yes")).toMatchObject({
      code: 2,
      err: expect.stringMatching(/lacks migrations .*shop\.0002_sale\n.*`branchkit run -- python manage.py migrate` in .*repo\/api/),
    });

    git("branch", "-f", "main", "add-sale");
    await sql(SALE, BASE);

    expect(await run("merge", "--yes")).toMatchObject({
      code: 0,
      json: { merged: true, tables: [{ table: "product", updated: 1 }] },
    });

    expect(await sql("SELECT name, sale FROM product ORDER BY id", BASE)).toEqual([
      { name: "lamp", sale: 8 },
      { name: "rug", sale: null },
    ]);

    expect((await run("promote", "--yes")).code).toBe(0);
    git("switch", "-q", "main");
    const { json } = await run("ls");

    // What a package ran is not one too many on the base.
    const baseOf = ({ databases }: { databases: { name: string }[] }) => databases.find(({ name }) => name === BASE);

    expect(baseOf(json)).toMatchObject({ migrations: { ahead: [] } });
    await sql("INSERT INTO django_migrations (app, name) VALUES ('shop', '0003_other_branch')", BASE);
    expect(baseOf((await run("ls")).json)).toMatchObject({ migrations: { ahead: ["shop.0003_other_branch"] } });
  }, 60_000);

  it("says to run the migration of a package where manage.py is", async () => {
    const { git, run } = await start();

    git("branch", "-f", "main", "add-sale");
    await sql(SALE, BASE);
    await sql(SITES, BRANCH);

    expect(await run("merge", "--yes")).toMatchObject({
      code: 2,
      err: expect.stringMatching(/sites\.0001_initial\n.*`branchkit run -- python manage.py migrate` in .*repo\/api, on main/),
    });
  }, 60_000);

  it("stops a merge when the command runs more than the branch did, such as for a newer package", async () => {
    const { git, run } = await start();

    git("branch", "-f", "main", "add-sale");
    await sql(SALE, BASE);
    vi.stubEnv("SITES", "1");

    expect(await run("merge", "--yes")).toMatchObject({
      code: 2,
      err: expect.stringContaining(`also ran sites.0001_initial on the data the branch began with, which ${BRANCH} lacks`),
    });
  }, 60_000);
});
