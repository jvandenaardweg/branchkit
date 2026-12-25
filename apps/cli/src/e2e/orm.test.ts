/**
 * A project of each migration tool that Branchkit knows, with the real tool: branches that each make a migration, whose code and
 * data then go to the main branch. Every command is a line in a shell, as its user types it, and what a refusal says to run is run
 * as it stands there.
 */
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { computerIn } from "../testing/computer";
import { addColumn, installIn, ORM_TOOLS } from "../testing/orm-tools";
import { useServer } from "../testing/server";
import { systemPgMajor } from "../testing/system-pg";

const major = systemPgMajor();

/** The command that a refusal gives for what `database` lacks. */
function adviceFor(refusal: string, database: string): string {
  const [, how = ""] = refusal.split(`${database} lacks migrations that `);
  const advice = /`(branchkit run -- [^`]+)`/.exec(how)?.[1];
  if (advice === undefined) {
    throw new Error(`nothing for ${database} in: ${refusal}`);
  }
  return advice;
}

describe.skipIf(major === null)("a project with a real migration tool", () => {
  const { sql, uriFor } = useServer(major as number);
  let tmp: string;

  beforeAll(() => {
    tmp = realpathSync(mkdtempSync(join(tmpdir(), "branchkit-orm-")));
  });
  afterAll(async () => {
    rmSync(tmp, { force: true, recursive: true });
    // Not in a test: Prisma has one for a moment, while the others run.
    expect(await sql("postgres", "SELECT datname FROM pg_database WHERE datname LIKE '%shadow%'")).toEqual([]);
  });

  it.concurrent.each(ORM_TOOLS.filter(({ oldestPostgres = 0 }) => (major as number) >= oldestPostgres))(
    "$name: takes the migrations and the data of every branch to the base",
    async (tool) => {
      const slug = tool.name.toLowerCase().replace(" ", "");
      const base = `${slug}_dev`;
      const dir = join(tmp, base);
      const [shop, sale, tax] = ["shop", "shop-add-sale", "shop-fix-tax"].map((name) => join(dir, name));
      const computer = computerIn(dir);
      const { git, json, ok, run } = computer;
      const rows = async (db: string, table: string): Promise<string> =>
        (await sql(db, `SELECT * FROM ${table} ORDER BY id`)).map((row) => Object.values(row).map(String).join(" ")).join(", ");
      const commit = (path: string, message: string): void => {
        git(path, "add", "-A");
        git(path, "commit", "-q", "-m", message);
      };

      // The project, as it is before Branchkit.
      for (const [name, text] of Object.entries(tool.files)) {
        mkdirSync(dirname(join(shop, name)), { recursive: true });
        writeFileSync(join(shop, name), text);
      }
      writeFileSync(join(shop, "package.json"), '{ "type": "module" }\n');
      writeFileSync(join(shop, ".gitignore"), "node_modules\n.env\n.env.local\n");
      writeFileSync(join(shop, ".env"), `DATABASE_URL="${uriFor(base)}"\n`);
      git(dir, "init", "-q", "-b", "main", shop);
      installIn(shop, tool);
      await sql("postgres", `CREATE DATABASE ${base}`);
      await tool.migrate(computer, shop, "init");
      commit(shop, "init");
      await sql(
        base,
        `INSERT INTO product (name, price) VALUES ('lamp', 10), ('chair', 20), ('rug', 30);
         INSERT INTO customer (name) VALUES ('Ada'), ('Grace')`
      );
      await ok(shop, "branchkit init --yes");

      // One worktree gets the env file, and there the tool finds the database by itself. The other one has none, and uses `run`.
      for (const path of [sale, tax]) {
        git(shop, "worktree", "add", "-q", "-b", path.replace(`${shop}-`, ""), path);
        installIn(path, tool);
      }
      await ok(sale, "cp ../shop/.env .env");
      const saleDb = String((await json(sale, "new")).database);
      const taxDb = String((await json(tax, "new")).database);
      await ok(sale, "branchkit checkpoint save begin");
      addColumn(sale, tool, "product", "sale");
      await tool.migrate(computer, sale, "add_sale");
      addColumn(tax, tool, "customer", "tax");
      await tool.migrate(computer, tax, "fix_tax", "branchkit run -- ");

      // Each has its own change, and the base has none.
      expect(await rows(saleDb, "product")).toBe("1 lamp 10 null, 2 chair 20 null, 3 rug 30 null");
      expect(await rows(saleDb, "customer")).toBe("1 Ada, 2 Grace");
      expect(await rows(taxDb, "product")).toBe("1 lamp 10, 2 chair 20, 3 rug 30");
      expect(await rows(taxDb, "customer")).toBe("1 Ada null, 2 Grace null");
      await Promise.all([tool.check(computer, shop), tool.check(computer, sale), tool.check(computer, tax, "branchkit run -- ")]);
      expect(await json(sale, "status")).toMatchObject({ migrations: { state: "ahead" } });

      // A database that goes back to before the migration takes it once more.
      for (const back of ["checkpoint restore begin --yes", "reset --yes"]) {
        await ok(sale, `branchkit ${back}`);
        expect(await rows(saleDb, "product")).toBe("1 lamp 10, 2 chair 20, 3 rug 30");
        await ok(sale, tool.applyCommand);
        await tool.check(computer, sale);
      }

      await sql(saleDb, "UPDATE product SET sale = 8 WHERE id = 1; DELETE FROM product WHERE id = 3");
      await sql(taxDb, "UPDATE customer SET tax = 21");
      await sql(base, "UPDATE product SET price = 25 WHERE id = 2; INSERT INTO product (name, price) VALUES ('desk', 40)");
      const before = "1 lamp 10, 2 chair 25, 3 rug 30, 4 desk 40";

      // The data can't go before the code.
      expect(await run(sale, "branchkit promote --yes")).toMatchObject({ code: 2 });
      commit(sale, "add sale");
      const early = await run(shop, "branchkit merge add-sale --yes");
      expect(early.code).toBe(2);
      expect(await rows(base, "product")).toBe(before);
      git(shop, "merge", "-q", "add-sale");
      await ok(shop, adviceFor(early.err, base));
      await tool.check(computer, shop);

      const merged = "1 lamp 10 8, 2 chair 25 null, 4 desk 40 null";
      await ok(shop, "branchkit merge add-sale --yes");
      expect(await rows(base, "product")).toBe(merged);
      await ok(shop, "branchkit merge --undo --yes");
      expect(await rows(base, "product")).toBe("1 lamp 10 null, 2 chair 25 null, 3 rug 30 null, 4 desk 40 null");
      await ok(shop, "branchkit merge add-sale --yes");
      expect(await rows(base, "product")).toBe(merged);

      // The second branch takes in what the first one brought: its code, its migration and its data.
      commit(tax, "fix tax");
      const pulled = await run(tax, "git -c user.name=t -c user.email=t@example.com merge -q -m main main");
      expect(pulled.code === 0, pulled.out).toBe(tool.settle === undefined);
      if (tool.settle) {
        await tool.settle(computer, tax);
        commit(tax, "main");
      }
      const behind = await run(tax, "branchkit merge main --yes");
      expect(behind.code).toBe(2);
      await ok(tax, adviceFor(behind.err, taxDb));
      await tool.check(computer, tax, "branchkit run -- ");
      git(shop, "merge", "-q", "fix-tax");
      await ok(shop, adviceFor(behind.err, base));
      await tool.check(computer, shop);
      await ok(tax, "branchkit merge main --yes");
      expect(await rows(taxDb, "product")).toBe(merged);
      expect(await rows(taxDb, "customer")).toBe("1 Ada 21, 2 Grace 21");

      // Now it has all there is, so it can take the place of the base.
      await sql(base, "INSERT INTO product (name, price) VALUES ('bed', 50)");
      const { backup } = await json(tax, "promote --yes");
      expect(await rows(base, "product")).toBe(merged);
      expect(await rows(base, "customer")).toBe("1 Ada 21, 2 Grace 21");
      expect(await rows(String(backup), "product")).toBe(`${merged}, 5 bed 50 null`);
      await tool.check(computer, shop);

      // The next branch is in the folder of the main one, where the env file goes along with it. It shares its ids with the base,
      // which a migration must not know of.
      await ok(shop, "branchkit hook install");
      await ok(shop, "branchkit config --shared-ids on");
      git(shop, "switch", "-q", "-c", "new-cart");
      const cartDb = String((await json(shop, "new")).database);
      addColumn(shop, tool, "customer", "cart");
      await tool.migrate(computer, shop, "new_cart");
      await tool.check(computer, shop);
      commit(shop, "new cart");
      expect(git(shop, "show", "HEAD")).not.toMatch(/branchkit|dblink|trigger/i);
      const [cartId] = await sql(cartDb, "INSERT INTO product (name, price) VALUES ('sofa', 60) RETURNING id");
      const [baseId] = await sql(base, "INSERT INTO product (name, price) VALUES ('shelf', 70) RETURNING id");
      expect(cartId).not.toEqual(baseId);
      git(shop, "switch", "-q", "main");
      git(shop, "merge", "-q", "new-cart");
      await ok(shop, tool.applyCommand);
      await tool.check(computer, shop);
      await ok(shop, "branchkit merge new-cart --yes");
      const added = [`${String(cartId.id)} sofa 60 null`, `${String(baseId.id)} shelf 70 null`].toSorted();
      expect(await rows(base, "product")).toBe(`${merged}, ${added.join(", ")}`);

      // Once the branches are gone, only the base is left, with what it was before the promote and what copies start from.
      for (const path of [sale, tax]) {
        git(shop, "worktree", "remove", "--force", path);
      }
      git(shop, "branch", "-q", "-D", "new-cart");
      await ok(shop, "branchkit prune --yes");
      const names = (await sql("postgres", "SELECT datname FROM pg_database")).map(({ datname }) => String(datname));
      const { databases } = await json(shop, "tree");
      const listed = (databases as { name: string }[]).map(({ name }) => name).toSorted();
      expect(names.filter((name) => name.includes(slug)).toSorted()).toEqual(listed);
      expect(listed).toEqual([base, backup, expect.stringMatching(/_snapshot$/)]);
    },
    300_000
  );

  it.concurrent.each(ORM_TOOLS.filter(({ oldestPostgres = 0 }) => (major as number) >= oldestPostgres))(
    "$name: says what another worktree left on the base that both use",
    async (tool) => {
      // Without the name of the tool: by that, the test above finds what it left on the server.
      const base = `both_${ORM_TOOLS.indexOf(tool)}`;
      const dir = join(tmp, base);
      const [shop, sale, tax] = ["shop", "shop-add-sale", "shop-fix-tax"].map((name) => join(dir, name));
      const computer = computerIn(dir);
      const { git, json, ok, run } = computer;
      for (const [name, text] of Object.entries(tool.files)) {
        mkdirSync(dirname(join(shop, name)), { recursive: true });
        writeFileSync(join(shop, name), text);
      }
      writeFileSync(join(shop, "package.json"), '{ "type": "module" }\n');
      writeFileSync(join(shop, ".gitignore"), "node_modules\n.env\n.env.local\n");
      writeFileSync(join(shop, ".env"), `DATABASE_URL="${uriFor(base)}"\n`);
      git(dir, "init", "-q", "-b", "main", shop);
      installIn(shop, tool);
      await sql("postgres", `CREATE DATABASE ${base}`);
      await tool.migrate(computer, shop, "init");
      git(shop, "add", "-A");
      git(shop, "commit", "-q", "-m", "init");
      for (const path of [sale, tax]) {
        git(shop, "worktree", "add", "-q", "-b", path.replace(`${shop}-`, ""), path);
        installIn(path, tool);
        await ok(path, "branchkit use-base");
      }

      // Rows leave nothing to see: only that the other one is there.
      await sql(base, "INSERT INTO product (name, price) VALUES ('lamp', 10)");
      expect(await json(tax, "status")).toMatchObject({ alsoOnBase: [{ branch: "add-sale", path: sale }], missingMigrations: [] });

      addColumn(sale, tool, "product", "sale");
      await tool.migrate(computer, sale, "add_sale", "branchkit run -- ");
      const { missingMigrations } = await json(tax, "status");
      expect(missingMigrations).toEqual([
        { name: expect.stringContaining("add_sale"), onMain: false, worktrees: [{ branch: "add-sale", path: sale }] },
      ]);
      expect((await run(tax, "branchkit use-base")).err).toMatch(
        /warning: add-sale also uses \w+, so .*\nwarning: \w+ has \w+, which this folder lacks \(add-sale has it\)/
      );
      expect(await json(sale, "status")).toMatchObject({ missingMigrations: [] });

      // Merged: the other branch is only behind, until it has it too.
      git(sale, "add", "-A");
      git(sale, "commit", "-q", "-m", "add sale");
      git(shop, "merge", "-q", "add-sale");
      expect(await json(tax, "status")).toMatchObject({ missingMigrations: [{ onMain: true }] });
      // Also when no checkout has the files of the main branch any more.
      git(shop, "worktree", "remove", "--force", sale);
      git(shop, "switch", "-q", "-c", "new-cart", "main~1");
      expect((await json(tax, "status")).missingMigrations).toEqual([
        { name: expect.stringContaining("add_sale"), onMain: true, worktrees: [] },
      ]);
      git(tax, "merge", "-q", "main");
      expect(await json(tax, "status")).toMatchObject({ missingMigrations: [] });
    },
    300_000
  );
});
