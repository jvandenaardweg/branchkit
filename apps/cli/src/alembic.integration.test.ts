import { chmodSync, rmSync, writeFileSync } from "node:fs";
/**
 * A project with Alembic, from its first branch to a merge and a promote, against a real Postgres of its own (testcontainers). Alembic
 * itself is a stand-in, as it needs Python. Needs Docker and pg_dump/pg_restore on PATH; skips (never fails) without them.
 */
import { createRequire } from "node:module";
import { delimiter, join } from "node:path";

import { writeFiles } from "@branchkit/core/testing/write-files";
import { afterEach, describe, expect, it, vi } from "vitest";

import { useShop } from "./testing/shop";
import { systemPgMajor } from "./testing/system-pg";

const major = systemPgMajor();
const suite = major === null ? describe.skip : describe;

const [BASE, BRANCH] = ["shop_development", "shop_dev_add_sale"];

const SALE = "ALTER TABLE product ADD COLUMN sale int; UPDATE alembic_version SET version_num = 'bb'";

/** Runs the second migration on the database that the variables of the project lead to, and on no other. */
const ALEMBIC = `#!${process.execPath}
const { Client } = require(${JSON.stringify(createRequire(import.meta.url).resolve("pg"))});
const { POSTGRES_DB: database, POSTGRES_PORT: port } = process.env;
if (process.argv.slice(2).join(" ") !== "upgrade head" || !require("node:fs").existsSync("alembic.ini")) process.exit(4);
const client = new Client({ database, host: "localhost", password: process.env.POSTGRES_PASSWORD, port, user: process.env.POSTGRES_USER });
client.connect().then(() => client.query(${JSON.stringify(SALE)})).then(() => client.end());
`;

suite("a project with Alembic, against a real Postgres", () => {
  const shop = useShop(major as number);
  const { cli, sql, uriFor } = shop;

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("holds a promote back until the code is merged, and runs the migration on what the branch began with for a merge", async () => {
    const { repo, tmp } = shop;

    const git = (...args: string[]): string => shop.git(repo, "-c", "user.name=t", "-c", "user.email=t@example.com", ...args);

    const run = async (...argv: string[]) => {
      const { code, err, out } = await cli([...argv, "--json", "--worktree", repo]);

      return { code, err, json: out === "" ? null : JSON.parse(out) };
    };

    const { password, port, username } = new URL(uriFor(BASE));

    await writeFiles(repo, {
      ".env": `POSTGRES_SERVER=localhost\nPOSTGRES_PORT=${port}\nPOSTGRES_DB=${BASE}\nPOSTGRES_USER=${username}\nPOSTGRES_PASSWORD=${password}\n`,
      "api/alembic.ini": "",
      "api/alembic/script.py.mako": "",
      "api/alembic/versions/aa_init.py": 'revision = "aa"\ndown_revision = None\n',
    });

    writeFileSync(join(tmp, "alembic"), ALEMBIC);
    chmodSync(join(tmp, "alembic"), 0o755);
    vi.stubEnv("PATH", `${tmp}${delimiter}${process.env.PATH}`);
    git("add", "-A");
    git("commit", "-q", "-m", "products");

    await sql(
      `CREATE TABLE product (id serial PRIMARY KEY, name text, price int); INSERT INTO product (name, price) VALUES ('lamp', 10), ('rug', 30);
       CREATE TABLE alembic_version (version_num varchar(32) PRIMARY KEY); INSERT INTO alembic_version VALUES ('aa')`,
      BASE
    );

    git("switch", "-q", "-c", "add-sale");

    expect(await run("new", "--url", uriFor(BASE))).toMatchObject({
      code: 0,
      json: { database: BRANCH },
    });

    await writeFiles(repo, {
      "api/alembic/versions/bb_add_sale.py": 'revision = "bb"\ndown_revision = "aa"\n',
    });

    expect((await run("status")).json).toMatchObject({
      migrations: { pending: ["bb_add_sale"], state: "pending" },
    });

    await sql(`${SALE}; UPDATE product SET sale = 8 WHERE name = 'lamp'`, BRANCH);
    git("add", "-A");
    git("commit", "-q", "-m", "sale");

    expect((await run("status")).json).toMatchObject({
      migrations: { ahead: ["bb_add_sale"], state: "ahead" },
    });

    expect((await run("diff")).json).toMatchObject({
      migrations: { onlyInBase: [], onlyInBranch: ["bb_add_sale"] },
    });

    expect(await run("promote", "--yes")).toMatchObject({
      code: 2,
      err: expect.stringContaining("bb_add_sale"),
    });

    expect(await run("merge", "--yes")).toMatchObject({
      code: 2,
      err: expect.stringMatching(/lacks migrations .*bb_add_sale\n.*`branchkit run -- alembic upgrade head` in .*repo\/api/),
    });

    git("branch", "-f", "main", "add-sale");
    await sql(SALE, BASE);
    // The migrations run in this package, whose own setting would lead them elsewhere.
    await writeFiles(repo, { "api/.env": `POSTGRES_URL=${uriFor("elsewhere")}\n`, "branchkit.json": '{ "envKey": "POSTGRES_URL" }' });
    expect(await run("merge", "--yes")).toMatchObject({ code: 2, err: expect.stringContaining("POSTGRES_URL in api/.env leads them") });
    rmSync(join(repo, "branchkit.json"));
    await writeFiles(repo, { "api/.env": "POSTGRES_DB=elsewhere\n" });
    expect(await run("merge", "--yes")).toMatchObject({ code: 2, err: expect.stringContaining("POSTGRES_DB in api/.env leads them") });

    // Another setting before it that is no problem doesn't hide it.
    await writeFiles(repo, {
      ".env.local": `DATABASE_URL=${uriFor(BASE)}\n`,
      "api/.env": `DATABASE_URL=${uriFor("elsewhere")}\nPOSTGRES_DB=elsewhere\n`,
      "branchkit.json": '{ "envKey": "SHOP_URL" }',
    });

    expect(await run("merge", "--yes")).toMatchObject({ code: 2, err: expect.stringContaining("POSTGRES_DB in api/.env leads them") });
    rmSync(join(repo, "branchkit.json"));
    rmSync(join(repo, ".env.local"));
    vi.stubEnv("POSTGRES_DB", "elsewhere");
    rmSync(join(repo, "api/.env"));
    expect(await run("merge", "--yes")).toMatchObject({ code: 2, err: expect.stringContaining("POSTGRES_DB in your environment leads") });
    vi.stubEnv("POSTGRES_DB", undefined);

    expect(await run("merge", "--yes")).toMatchObject({
      code: 0,
      json: { merged: true, tables: [{ table: "product", updated: 1 }] },
    });

    expect(await sql("SELECT name, sale FROM product ORDER BY id", BASE)).toEqual([
      { name: "lamp", sale: 8 },
      { name: "rug", sale: null },
    ]);

    expect((await run("promote", "--yes")).code).toBe(0);
  }, 60_000);
});
