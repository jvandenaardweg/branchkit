/**
 * What `merge` says and does when something is off. Against a real Postgres of its own
 * (testcontainers) and real git worktrees. Needs Docker and pg_dump/pg_restore on PATH; skips (never fails) without them.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { beforeEach, describe, expect, it, vi } from "vitest";

import { useProject } from "../testing/project";
import { systemPgMajor } from "../testing/system-pg";

const major = systemPgMajor();
const suite = major === null ? describe.skip : describe;

suite("merge when something is off", () => {
  const project = useProject(major as number);
  const { cli, git, ok, sql } = project;
  const own = "shop_dev_feature";
  const items = async (db: string): Promise<number> => Number((await sql(db, "SELECT count(*)::int AS count FROM item"))[0].count);

  describe("merge", () => {
    /** Give both databases what `text` makes, as what the branch began with. */
    const begin = async (text: string): Promise<void> => {
      await sql("shop", text);
      await ok("reset", "--yes", "--worktree", project.feature);
    };

    const migrate = async (name: string, dbs: string[], checkouts: string[]): Promise<void> => {
      for (const checkout of checkouts) {
        mkdirSync(join(checkout, "prisma", "migrations", name), { recursive: true });
        writeFileSync(join(checkout, "prisma", "migrations", name, "migration.sql"), "");
      }

      for (const db of dbs) {
        await sql(db, `INSERT INTO _prisma_migrations VALUES ('${name}', now())`);
      }
    };

    const merge = (at: string, argv: string[], answer?: boolean): ReturnType<typeof cli> =>
      cli(["merge", ...argv, "--worktree", at], answer);

    it("writes nothing when the other side makes a conflict while it asks", async () => {
      await begin("CREATE TABLE price (id int PRIMARY KEY, amount int); INSERT INTO price VALUES (1, 10)");
      await sql(own, "UPDATE price SET amount = 20");

      const { code, out } = await cli(["merge", "feature", "--worktree", project.repo], true, {
        confirm: async () => {
          await sql("shop", "UPDATE price SET amount = 30");

          return true;
        },
      });

      expect({ code, out }).toEqual({ code: 2, out: expect.stringContaining("nothing is merged yet, as shop changed in the meantime") });
      expect(out).toContain("price 1: both changed it");
      expect(await sql("shop", "SELECT amount FROM price")).toEqual([{ amount: 30 }]);
    }, 60_000);

    it("--undo puts back what the merge wrote, keeps what was written since, and refuses once that is the same value", async () => {
      await begin(
        "CREATE TABLE products (id serial PRIMARY KEY, name text, price int); INSERT INTO products (name, price) VALUES ('Lamp', 10)"
      );

      const product = async (): Promise<unknown> => (await sql("shop", "SELECT name, price FROM products"))[0];
      const undo = ["--undo", "--yes"];

      await sql(own, "UPDATE products SET price = 50 WHERE id = 1");
      expect((await merge(project.repo, ["feature", "--yes"])).code).toBe(0);
      await sql("shop", "UPDATE products SET name = 'Lamp2' WHERE id = 1");

      expect(await merge(project.repo, undo)).toMatchObject({
        code: 0,
        out: `took the merge of ${own} out of shop\n\n  TABLE     ROWS\n  products  1 changed`,
      });

      expect(await product()).toEqual({ name: "Lamp2", price: 10 });

      expect((await merge(project.repo, ["feature", "--yes"])).code).toBe(0);
      expect(await product()).toEqual({ name: "Lamp2", price: 50 });
      await sql("shop", "UPDATE products SET price = 60 WHERE id = 1");
      const error = "what the merge wrote changed again after it, so undoing it would lose that: products 1 (price)";
      const { code, out } = await merge(project.repo, [...undo, "--json"]);

      expect({ code, json: JSON.parse(out) }).toEqual({ code: 2, json: { code: "CHANGED_SINCE_MERGE", error, refused: true } });
      expect(await product()).toEqual({ name: "Lamp2", price: 60 });

      // Put back by hand already.
      await sql("shop", "UPDATE products SET price = 10 WHERE id = 1");

      expect(await merge(project.repo, undo)).toMatchObject({
        code: 0,
        out: `took the merge of ${own} out of shop: no row had to change`,
      });

      expect((await merge(project.repo, undo)).err).toContain("there is no merge into shop to undo");
    }, 60_000);

    it("--list shows the last merge of every branch, and --undo takes back that of the branch it is given", async () => {
      const limit =
        "Only the last merge or sync of a branch can be undone, until a migration changes the tables or its database is gone.\nOne from before another that can't be undone, can't be either.";

      const undo = async (...argv: string[]): Promise<Record<string, unknown>> => {
        const { code, out } = await merge(project.repo, ["--undo", ...argv, "--yes", "--json"]);

        return { code, json: JSON.parse(out) };
      };

      expect(await merge(project.repo, ["--list"])).toEqual({ code: 0, err: "", out: `no merge or sync can be undone\n\n${limit}` });
      expect(JSON.parse((await merge(project.repo, ["--list", "--json"])).out)).toEqual({ merges: [] });

      const other = "shop_dev_hotfix";

      await ok("new", "--worktree", project.hotfix);
      await sql(own, "INSERT INTO item VALUES (3), (4); DELETE FROM item WHERE id = 1");
      await sql(other, "INSERT INTO item VALUES (5)");
      await ok("merge", "feature", "--yes", "--worktree", project.repo);
      await ok("merge", "hotfix", "--yes", "--worktree", project.repo);

      expect((await merge(project.hotfix, ["--list"])).out.split("\n")).toEqual([
        "  WHEN      FROM              INTO  ROWS",
        `  just now  ${other}   shop  1 new`,
        `  just now  ${own}  shop  2 new · 1 deleted`,
        "",
        "To undo one: `branchkit undo <branch>`, also with the name of its database.",
        ...limit.split("\n"),
      ]);

      const date = expect.stringMatching(/^\d{4}-\d\d-\d\dT/);

      const [latest, first] = [
        { from: other, into: "shop", mergedAt: date, tables: [{ deleted: 0, inserted: 1, table: "item", updated: 0 }] },
        { from: own, into: "shop", mergedAt: date, tables: [{ deleted: 1, inserted: 2, table: "item", updated: 0 }] },
      ];

      expect(JSON.parse((await merge(project.repo, ["--list", "--json"])).out)).toEqual({ merges: [latest, first] });

      // The older of the two. The other one stays, and is still the last one into the base.
      expect(await merge(project.repo, ["--undo", "feature"])).toMatchObject({
        err: expect.stringMatching(/^This takes what was merged from shop_dev_feature just now out of shop again\.\naborted$/),
      });

      const taken = { into: "shop", undone: true };
      const tables = [{ deleted: 2, inserted: 1, table: "item", updated: 0 }];

      expect(await undo("feature")).toEqual({ code: 0, json: { ...taken, from: own, tables } });
      const ids = async (): Promise<unknown[]> => (await sql("shop", "SELECT id FROM item ORDER BY id")).map(({ id }) => id);

      expect(await ids()).toEqual([1, 2, 5]);
      expect(JSON.parse((await merge(project.repo, ["--list", "--json"])).out)).toEqual({ merges: [latest] });

      const code = "NOTHING_TO_UNDO";
      const already = `there is no merge of ${own} into shop that can be undone. Only the last merge of a branch can, where a sync of it counts too. A migration that changes the tables ends that, and so does a later merge into shop that can't be undone itself`;
      const others = "\n`branchkit undo --list` shows what can be undone, and how";

      expect(await undo("feature")).toEqual({ code: 2, json: { code, error: already + others, refused: true } });
      // By the name that the list has for it, which is the last one now.
      await ok("merge", "feature", "--yes", "--worktree", project.repo);
      expect(await undo(own)).toEqual({ code: 0, json: { ...taken, from: own, tables } });
      await ok("merge", "feature", "--yes", "--worktree", project.repo);
      // Without a name it is the last one, once.
      expect(await undo()).toEqual({ code: 0, json: { ...taken, from: own, tables } });
      const none = "there is no merge into shop to undo";

      expect(await undo()).toEqual({ code: 2, json: { code, error: none + others, refused: true } });

      // What it needs goes with the database of the branch.
      await ok("rm", "--yes", "--worktree", project.hotfix);
      const gone = "What an undo puts back goes when the branch's database does\nBranches that have a database: feature";

      expect(await undo("hotfix")).toEqual({
        code: 2,
        json: { code: "NO_DATABASE", error: `branch "hotfix" has no database to undo a merge of. ${gone}`, refused: true },
      });

      expect(await undo()).toEqual({ code: 2, json: { code, error: none, refused: true } });
      expect(await undo("main")).toMatchObject({ code: 2, json: { code: "PRIMARY_CHECKOUT" } });

      expect((await merge(project.repo, ["feature", "--list", "--undo", "--skip", "item"])).err).toContain(
        "--list shows everything that can be undone: leave feature, --undo, --skip out"
      );

      // The other way round, it is undone in the worktree.
      await ok("merge", "main", "--yes", "--worktree", project.feature);

      const back = {
        merges: [{ from: "shop", into: own, mergedAt: date, tables: [{ deleted: 0, inserted: 1, table: "item", updated: 0 }] }],
      };

      expect(JSON.parse((await merge(project.repo, ["--list", "--json"])).out)).toEqual(back);
      // Also in the database that takes its place when a checkpoint of after the merge is restored.
      await ok("checkpoint", "save", "merged", "--worktree", project.feature);
      await ok("checkpoint", "restore", "merged", "--yes", "--worktree", project.feature);
      expect(JSON.parse((await merge(project.repo, ["--list", "--json"])).out)).toEqual(back);
      await ok("merge", "--undo", "--yes", "--worktree", project.feature);
      expect(JSON.parse((await merge(project.repo, ["--list", "--json"])).out)).toEqual({ merges: [] });
    }, 90_000);

    describe("--undo accepts what --list shows, and --list shows nothing that can't be undone", () => {
      const other = "shop_dev_hotfix";
      const inBase = (...argv: string[]): Promise<unknown> => ok("merge", ...argv, "--yes", "--worktree", project.repo);
      const onFeature = (...argv: string[]): Promise<unknown> => ok(...(argv as [string]), "--worktree", project.feature);
      const add = (db: string, id: number): Promise<unknown> => sql(db, `INSERT INTO item VALUES (${id})`);

      const listed = async (): Promise<string[]> => {
        const { merges } = JSON.parse((await merge(project.repo, ["--list", "--json"])).out) as { merges: { from: string }[] };

        return merges.map(({ from }) => from);
      };

      const undo = async (name?: string, where = project.repo): Promise<string> => {
        const { code, out } = await merge(where, ["--undo", ...(name === undefined ? [] : [name]), "--yes", "--json"]);

        return `${code} ${(JSON.parse(out) as { code?: string }).code ?? "undone"}`;
      };

      it("after a checkpoint of before the last merge was restored", async () => {
        await add(own, 3);
        await inBase("feature");
        await onFeature("checkpoint", "save", "one");
        await add(own, 4);
        await inBase("feature");
        expect(await listed()).toEqual([own]);
        // The base still has what that merge brought, and nothing says any more what that was.
        await onFeature("checkpoint", "restore", "one", "--yes");
        expect([await listed(), await undo("feature"), await undo()]).toEqual([[], "2 UNDO_LOST", "2 UNDO_LOST"]);

        // In the worktree, the merge of then is the last one again.
        await onFeature("reset", "--yes");
        await add("shop", 5);
        await onFeature("merge", "main", "--yes");
        await onFeature("checkpoint", "save", "two");
        await add("shop", 6);
        await onFeature("merge", "main", "--yes");
        await onFeature("checkpoint", "restore", "two", "--yes");
        expect([await listed(), await undo(undefined, project.feature), await listed()]).toEqual([["shop"], "0 undone", []]);
      }, 60_000);

      it("after a promote of the branch, and its undo", async () => {
        await add("shop", 5);
        await onFeature("sync", "--yes");
        const start = async (): Promise<unknown> => (await project.editMeta(own)).start;
        const before = await start();

        await onFeature("promote", "--yes");
        expect([await listed(), await undo(undefined, project.feature)]).toEqual([[], "2 UNDO_LOST"]);
        await ok("promote", "--undo", "--yes", "--worktree", project.repo);
        expect([await start(), await listed()]).toEqual([before, ["shop"]]);
        expect(await items(own)).toBe(3);
      }, 90_000);

      it("of another branch than the promoted one, which was made again since", async () => {
        await ok("new", "--worktree", project.hotfix);
        await onFeature("promote", "--yes");
        await onFeature("rm", "--yes");
        await add(other, 3);
        await inBase("hotfix");
        await onFeature("new");
        const { promotedFrom, start } = await project.editMeta("shop");

        expect(await undo("hotfix")).toBe("0 undone");
        expect(await project.editMeta("shop")).toMatchObject({ kind: "base", promotedFrom, start });
        expect(await ok("status", "--worktree", project.hotfix)).toMatchObject({ code: 0 });
      }, 90_000);

      it("after a merge that found that both sides changed the same", async () => {
        await ok("new", "--worktree", project.hotfix);
        await add(own, 3);
        await add(other, 3);
        await inBase("feature");
        await inBase("hotfix");
        expect(await listed()).toEqual([other, own]);
        expect([await undo(), await undo("feature")]).toEqual(["2 CHANGED_SINCE_MERGE", "2 CHANGED_SINCE_MERGE"]);
        expect([await undo("hotfix"), await listed(), await undo("feature")]).toEqual(["0 undone", [own], "0 undone"]);
        expect(await items("shop")).toBe(2);
      }, 60_000);

      it("after the branch of a later merge is gone, or was merged again", async () => {
        await ok("new", "--worktree", project.hotfix);
        await add(own, 3);
        await add(other, 4);
        await inBase("feature");
        await inBase("hotfix");
        await add(other, 5);
        expect(await listed()).toEqual([other, own]);
        await inBase("hotfix");
        expect([await listed(), await undo("feature")]).toEqual([[other], "2 NOTHING_TO_UNDO"]);
        await ok("rm", "--yes", "--worktree", project.hotfix);
        expect([await listed(), await undo("feature")]).toEqual([[], "2 NOTHING_TO_UNDO"]);
      }, 60_000);

      it("after a migration of the base", async () => {
        await add(own, 3);
        await inBase("feature");
        expect(await listed()).toEqual([own]);
        await sql("shop", "ALTER TABLE item ADD COLUMN note text");
        expect([await listed(), await undo("feature")]).toEqual([[], "2 TABLES_DIFFER"]);
      }, 60_000);
    });

    describe("with --plan", () => {
      const SHOP = `CREATE TABLE products (id serial PRIMARY KEY, name text, price int); CREATE TABLE items (id serial PRIMARY KEY, name text);
        INSERT INTO products (name, price) SELECT 'P' || g, 10 FROM generate_series(1, 5) g; INSERT INTO items (name) SELECT 'I' || g FROM generate_series(1, 5) g`;

      const count = async (table: string): Promise<number> =>
        Number((await sql("shop", `SELECT count(*)::int AS count FROM ${table}`))[0].count);

      const prices = async (): Promise<unknown[]> =>
        (await sql("shop", "SELECT price FROM products ORDER BY id")).map(({ price }) => price);

      const planOf = async (...flags: string[]): Promise<string> =>
        JSON.parse((await merge(project.repo, ["feature", "--dry-run", "--json", ...flags])).out).plan as string;

      const withPlan = (plan: string, ...flags: string[]): ReturnType<typeof cli> =>
        merge(project.repo, ["feature", "--yes", "--plan", plan, ...flags]);

      it.each(["off", "on"])(
        "merges what the dry run showed, and nothing that came after it, with shared ids %s",
        async (shared) => {
          await ok("init", "--no-snapshot", "--worktree", project.repo);
          await ok("config", "set", "shared-ids", shared, "--worktree", project.repo);
          await begin(SHOP);
          expect(JSON.parse((await ok("status", "--json", "--worktree", project.feature)).out).sharedIds).toBe(shared === "on");
          await sql(own, "UPDATE products SET price = 11 WHERE id = 1");
          const dry = await ok("merge", "feature", "--dry-run", "--worktree", project.repo);
          const plan = await planOf();

          expect(plan).toMatch(/^[0-9a-f]{8}$/);

          expect(dry.out).toBe(
            `${own} into shop, if you merged it now\n\n  TABLE     ROWS\n  products  1 changed\n\nWith --plan ${plan}, a merge does only this: it stops when something in it changed since`
          );

          await sql(own, "DELETE FROM items");
          const stopped = await withPlan(plan);
          const now = await planOf();

          expect(now).not.toBe(plan);
          expect(stopped).toMatchObject({ code: 2, out: "" });
          expect(stopped.err).toContain("  TABLE     ROWS\n  products  1 changed\n  items     5 deleted\n");

          expect(stopped.err).toContain(
            `error: nothing is merged, as this is not plan ${plan} any more: ${own} or shop changed since, or --take or --skip is another. Show the user what it does now, and pass --yes --plan ${now} once they agree to that`
          );

          expect(await count("items")).toBe(5);
          expect(await prices()).toEqual([10, 10, 10, 10, 10]);

          // As for another row, so for another value in the same one.
          await sql(own, "UPDATE products SET price = 12 WHERE id = 1");
          expect((await withPlan(now)).code).toBe(2);
          const { code, out } = await withPlan(await planOf(), "--json");

          expect({ code, json: JSON.parse(out) }).toMatchObject({ code: 0, json: { merged: true, plan: null } });
          expect(await count("items")).toBe(0);
          expect(await prices()).toEqual([12, 10, 10, 10, 10]);
          // Nothing is left of it.
          const again = await withPlan(plan);

          expect(again).toMatchObject({
            code: 2,
            err: expect.stringContaining(`nothing to merge: shop has what changed in ${own}\nerror:`),
          });
        },
        60_000
      );

      it("holds while the base changes other things, and not once that is in its way", async () => {
        await begin(SHOP);
        await sql(own, "UPDATE products SET price = 11 WHERE id = 1; INSERT INTO items (name) VALUES ('new')");
        const plan = await planOf();

        await sql("shop", "UPDATE products SET name = 'Lamp' WHERE id = 1; UPDATE products SET price = 9 WHERE id = 2");
        expect(await planOf()).toBe(plan);
        // An app takes the number of the new row, which then stays behind.
        await sql("shop", "INSERT INTO items (name) VALUES ('of an app')");
        const stopped = await withPlan(plan);

        expect(stopped).toMatchObject({ code: 2, err: expect.stringContaining("items 6  its number is taken") });
        expect(await prices()).toEqual([10, 9, 10, 10, 10]);
      }, 60_000);

      it("holds for what --take says of a conflict that was shown, as long as both sides stay the same", async () => {
        await begin(SHOP);
        await sql(own, "UPDATE products SET price = 11, name = 'Lamp' WHERE id = 1");
        await sql("shop", "UPDATE products SET price = 13 WHERE id = 1");
        const open = await merge(project.repo, ["feature", "--yes", "--json"]);
        const { conflicts, plan } = JSON.parse(open.out);

        expect({ code: open.code, conflicts }).toMatchObject({ code: 2, conflicts: [{ take: "products:1" }] });
        const take = ["--take", "products:1=branch"];

        expect(await planOf()).toBe(plan);
        // What a run with --take shows is settled, so that has a code of its own.
        const settled = await planOf(...take);

        expect(settled).not.toBe(plan);
        expect((await withPlan(settled)).err).toContain(`not plan ${settled} any more`);
        expect((await withPlan(settled, "--take", "products:1=base")).err).toContain(`not plan ${settled} any more`);

        for (const change of ["price = 14", "price = 13, name = 'Base'"]) {
          await sql("shop", `UPDATE products SET ${change} WHERE id = 1`);
          expect(await withPlan(plan, ...take)).toMatchObject({ code: 2, err: expect.stringContaining(`not plan ${plan} any more`) });
        }

        // Not that there is nothing to take there, which says less.
        await sql("shop", "UPDATE products SET price = 10, name = 'P1' WHERE id = 1");
        expect((await withPlan(plan, ...take)).err).toContain(`not plan ${plan} any more`);
        await sql("shop", "UPDATE products SET price = 13 WHERE id = 1");
        expect(await withPlan(plan, ...take)).toMatchObject({ code: 0, out: expect.stringContaining("products 1  the branch wins") });
        expect(await sql("shop", "SELECT name, price FROM products WHERE id = 1")).toEqual([{ name: "Lamp", price: 11 }]);
      }, 60_000);

      describe("when a settled conflict brings up something else", () => {
        const take = ["--take", "branch"];
        const products = (): Promise<unknown[]> => sql("shop", "SELECT id, price, sku FROM products WHERE id IN (1, 70) ORDER BY id");
        const OTHER = "INSERT INTO products (id, name, price, sku) VALUES (70, 'Other', 1, 'a')";

        beforeEach(async () => {
          await begin(`${SHOP}; ALTER TABLE products ADD sku text UNIQUE; CREATE TABLE notes (id serial PRIMARY KEY, product_id int)`);
          await sql(own, "UPDATE products SET price = 11, sku = 'a' WHERE id = 1");
          await sql("shop", "UPDATE products SET price = 13 WHERE id = 1");
        });

        it("stops when that came after the dry run with --take", async () => {
          const plan = await planOf(...take);

          await sql("shop", OTHER);

          expect(await withPlan(plan, ...take)).toMatchObject({
            code: 2,
            err: expect.stringMatching(new RegExp(`products 1  its sku is taken[^]*not plan ${plan} any more`)),
          });

          expect(await products()).toEqual([
            { id: 1, price: 13, sku: null },
            { id: 70, price: 1, sku: "a" },
          ]);
        }, 60_000);

        it("stops when a dry run without --take did not show that, and merges with the code it then gives", async () => {
          await sql("shop", OTHER);
          const plan = await planOf();
          const stopped = await withPlan(plan, ...take);
          const now = await planOf(...take);

          expect(stopped).toMatchObject({ code: 2, out: "" });
          expect(stopped.err).toContain("products 1  its sku is taken");

          expect(stopped.err).toContain(
            `error: nothing is merged, as --take brings up what plan ${plan} did not show. Show the user what it does now, and pass --yes --plan ${now} once they agree to that`
          );

          // It was not put aside as a row that somebody was asked about.
          expect(JSON.parse((await merge(project.repo, ["feature", "--dry-run", "--json"])).out).conflicts).toHaveLength(1);
          // It does what the plan says, and that leaves the row in the branch.
          expect(await withPlan(now, ...take)).toMatchObject({ code: 1, out: expect.stringContaining("products 1  its sku is taken") });
        }, 60_000);

        it("stops for a new row that then stays behind, and that another one seems to point at", async () => {
          await sql(own, "INSERT INTO products (id, name, sku) VALUES (71, 'New', 'b'); INSERT INTO notes (product_id) VALUES (71)");
          await sql("shop", OTHER.replace("'a'", "'b'"));
          const plan = await planOf();
          const stopped = await withPlan(plan, ...take);

          expect(stopped).toMatchObject({ code: 2, err: expect.stringContaining(`--take brings up what plan ${plan} did not show`) });
          expect(stopped.err).toMatch(/notes\.product_id/);
          expect((await withPlan(await planOf(...take), ...take)).code).toBe(1);
        }, 60_000);
      });

      it("names the plan where nobody can say yes", async () => {
        await begin(SHOP);
        await sql(own, "UPDATE products SET price = 11 WHERE id = 1");
        const { code, out } = await merge(project.repo, ["feature", "--json"]);
        const plan = await planOf();

        expect({ code, json: JSON.parse(out) }).toEqual({
          code: 2,
          json: {
            error: expect.stringContaining(` Ask first, then pass --yes --plan ${plan}`),
            code: "NEEDS_YES",
            refused: true,
          },
        });

        expect((await withPlan(plan)).code).toBe(0);
      }, 60_000);

      it.each([
        [[], "nothing is merged yet, as shop changed in the meantime"],
        [["--plan"], "this is not plan"],
      ])(
        "writes only what was on the screen when somebody said yes to it, given %j",
        async (flags, says) => {
          await begin(SHOP);
          await sql(own, "INSERT INTO items (name) VALUES ('new'); UPDATE products SET price = 11 WHERE id = 1");
          const plan = flags.length > 0 ? [await planOf()] : [];

          const { code, err, out } = await cli(["merge", "feature", ...flags, ...plan, "--worktree", project.repo], true, {
            confirm: async () => {
              await sql("shop", "INSERT INTO items (name) VALUES ('of an app')");

              return true;
            },
          });

          expect({ code, said: `${out}\n${err}` }).toEqual({ code: 2, said: expect.stringContaining(says) });
          expect(`${out}\n${err}`).toContain("items 6  its number is taken");
          expect(await prices()).toEqual([10, 10, 10, 10, 10]);
        },
        60_000
      );
    });

    it("says that a base that was replaced can lack what came over before, and how to bring it back", async () => {
      const { feature, hotfix, repo } = project;

      await ok("new", "--worktree", hotfix);
      await sql(own, "INSERT INTO item VALUES (100)");
      await sql("shop_dev_hotfix", "INSERT INTO item VALUES (200)");
      await merge(repo, ["feature"], true);
      await ok("promote", "--yes", "--worktree", hotfix);
      expect(await items("shop")).toBe(3);

      const lost = await merge(repo, ["feature", "--dry-run"]);

      expect(lost.out).toBe(
        `nothing new to merge: ${own} was merged into shop before that was replaced\n\nwarning: shop was replaced since ${own} was merged into it, so what came over then can be missing there`
      );

      expect(lost.err).toContain("first run `branchkit sync feature`: it asks about each row");
      expect(lost.err).toContain("Then run `branchkit merge feature` again");
      const { code, out } = await merge(feature, ["shop"]);

      expect({ code, out }).toEqual({ code: 2, out: expect.stringContaining("--take item:100=branch") });
      await ok("merge", "shop", "--take", "item:100=branch", "--yes", "--worktree", feature);
      await ok("merge", own, "--yes", "--worktree", repo);
      expect(await sql("shop", "SELECT id FROM item WHERE id > 99 ORDER BY id")).toEqual([{ id: 100 }, { id: 200 }]);
      expect((await merge(repo, ["feature", "--dry-run"])).out).toBe(`nothing to merge: shop has what changed in ${own}`);

      await ok("promote", "--yes", "--worktree", hotfix);
      git("worktree", "remove", "--force", feature);
      expect((await merge(repo, ["feature", "--dry-run"])).err).toContain("first run `branchkit sync feature`: it asks");
    }, 60_000);

    it("does not take a side that would break a rule of the tables", async () => {
      await begin("CREATE TABLE product (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), slug text UNIQUE)");
      const add = "INSERT INTO product (slug) VALUES ('mug') RETURNING id";
      const [[{ id }], [{ id: inBase }]] = [await sql(own, add), await sql("shop", add)];
      const intoBase = await merge(project.repo, ["feature", "--take", `product:${String(id)}=branch`, "--yes"]);

      expect(intoBase).toMatchObject({ code: 2, err: expect.stringContaining(`product:${String(id)} can't be taken from the branch`) });
      expect(intoBase.err).toContain(`--take product:${String(id)}=base leaves the row as it is there`);
      const intoBranch = await merge(project.feature, ["main", "--take", `product:${String(inBase)}=base`, "--yes"]);

      expect(intoBranch).toMatchObject({ code: 2, err: expect.stringContaining(`product:${String(inBase)} can't be taken from the base`) });
      expect(intoBranch.err).toContain(`--take product:${String(inBase)}=branch leaves the row as it is there`);
      // For the whole table it is no refusal: such a row goes the only way it can, and the merge says so.
      const all = await merge(project.repo, ["feature", "--take", "product=branch", "--yes"]);

      expect(all).toMatchObject({ code: 1, out: expect.stringContaining(`1 conflict settled:\n  product ${String(id)}  the base wins`) });
      expect(await sql("shop", "SELECT id FROM product")).toEqual([{ id: inBase }]);
    }, 60_000);

    it("says that a row stays as it is in the branch when the base can't take its change, until that is dropped", async () => {
      await begin("CREATE TABLE product (id int PRIMARY KEY, slug text UNIQUE); INSERT INTO product VALUES (1, 'cup')");
      await sql(own, "UPDATE product SET slug = 'mug'");
      await sql("shop", "INSERT INTO product VALUES (2, 'mug')");
      expect((await merge(project.repo, ["feature", "--take", "base", "--yes"])).code).toBe(1);
      const { code, out } = await merge(project.repo, ["feature", "--dry-run"]);

      expect({ code, title: out.split("\n")[0] }).toEqual({
        code: 0,
        title: `nothing to merge: shop has what changed in ${own}, except for what stays behind`,
      });

      expect(await ok("rm", "--worktree", project.feature, "--yes")).toMatchObject({
        err: expect.stringContaining(`warning: 1 row is only in ${own}: the last merge into shop left it behind`),
      });
    }, 60_000);

    it("ends with 1 when rows stay behind in the branch, and a sync with 0 as the base keeps its own", async () => {
      await begin("CREATE TABLE items (id serial PRIMARY KEY, name text); INSERT INTO items (name) VALUES ('first')");
      await sql(own, "UPDATE items SET name = 'renamed'; INSERT INTO items (name) VALUES ('of the branch')");
      await sql("shop", "INSERT INTO items (name) VALUES ('of the base')");
      const stays = "items 2  its number is taken";

      expect(await merge(project.repo, ["feature", "--dry-run"])).toMatchObject({ code: 0, out: expect.stringContaining(stays) });

      // What can come over does.
      expect(await merge(project.repo, ["feature", "--yes"])).toMatchObject({
        code: 1,
        out: expect.stringContaining(`merged ${own} into shop: 0 of 1 new row came over\n\n  TABLE  ROWS\n  items  1 changed`),
      });

      expect(await sql("shop", "SELECT name FROM items ORDER BY id")).toEqual([{ name: "renamed" }, { name: "of the base" }]);

      // The row is still only in the branch when nothing is left to write.
      const again = await merge(project.repo, ["feature", "--yes", "--json"]);

      expect({ code: again.code, json: JSON.parse(again.out) }).toMatchObject({
        code: 1,
        json: { merged: true, stayed: [{ isNew: true, key: ["2"], reason: "its number is taken", table: "items" }], tables: [] },
      });

      expect(await cli(["sync", "--yes", "--worktree", project.feature])).toMatchObject({
        code: 0,
        out: expect.stringContaining(`1 new row stays in shop: an id never changes, and ${own} gave out the number already\n  ${stays}`),
      });
    }, 60_000);

    it("ends with 1 too when a row still points where it did, as the new row it should point at is in a table that is left out", async () => {
      await begin(
        `CREATE TABLE category (id serial PRIMARY KEY, name text); CREATE TABLE product (id serial PRIMARY KEY, category_id int REFERENCES category);
         INSERT INTO category (name) VALUES ('old'); INSERT INTO product (category_id) VALUES (1)`
      );

      await sql(own, "INSERT INTO category (name) VALUES ('new'); UPDATE product SET category_id = 2");
      const { code, out } = await merge(project.repo, ["feature", "--skip", "category", "--yes", "--json"]);

      expect({ code, json: JSON.parse(out) }).toMatchObject({
        code: 1,
        json: { heldBack: [{ columns: ["category_id"], key: ["1"], table: "product" }], merged: true, stayed: [], tables: [] },
      });

      expect(await sql("shop", "SELECT category_id FROM product")).toEqual([{ category_id: 1 }]);
    }, 60_000);

    it("warns of an id in a text, which can have no foreign key", async () => {
      await begin("CREATE TABLE topic (id serial PRIMARY KEY, name text); CREATE TABLE note (id uuid PRIMARY KEY, body text)");
      await sql("shop", "INSERT INTO topic (name) VALUES ('of the base')");
      await sql(own, "INSERT INTO topic (name) VALUES ('of the branch'); INSERT INTO note VALUES (gen_random_uuid(), 'see /topics/1')");
      const { out } = await merge(project.repo, ["feature", "--dry-run"]);

      expect(out).toMatch(
        /warning: note\.body seems to hold the id of a row of topic that stays behind.* or none\. If it is one, leave the table out with --skip note$/m
      );
    }, 60_000);

    it("warns of numbers that can be ids before it writes them, also with --yes", async () => {
      await begin(
        `CREATE TABLE person (id serial PRIMARY KEY, name text); CREATE TABLE team (id serial PRIMARY KEY, name text);
         CREATE TABLE post (id uuid PRIMARY KEY, author_id int)`
      );

      const add = (name: string): string => `INSERT INTO person (name) VALUES ('${name}'); INSERT INTO team (name) VALUES ('${name}')`;

      await sql("shop", add("base"));
      await sql(own, `${add("branch")}; INSERT INTO post VALUES (gen_random_uuid(), 1)`);

      const warning =
        "warning: post.author_id seems to hold the id of a row of person or team that stays behind, in 1 row (1). In shop that is another row, or none. If it is one, leave the table out with --skip post, or give the column a foreign key";

      const { code, err, out } = await merge(project.repo, ["feature", "--yes"]);

      // A person and a team of the branch have a number that the base gave out.
      expect({ code, out }).toEqual({ code: 1, out: expect.stringContaining(warning) });
      const lines = err.split("\n");

      expect(lines).toContain(warning);
      expect(lines.indexOf(warning)).toBeLessThan(lines.indexOf("→ write to shop"));
    }, 60_000);

    it("takes another branch's changes through the base, and says how", async () => {
      await ok("new", "--worktree", project.hotfix);
      const { code, err } = await merge(project.hotfix, ["feature"]);

      expect(code).toBe(2);

      expect(err).toBe(
        `error: a branch gets another one's changes through shop: first \`branchkit merge feature --worktree ${project.repo}\`, then \`branchkit sync\` here`
      );
    }, 60_000);

    describe("from a branch", () => {
      const product = async (db: string): Promise<unknown> => (await sql(db, "SELECT name, price FROM products"))[0];
      const ran = (argv: string[], at = project.feature): ReturnType<typeof cli> => cli([...argv, "--yes", "--worktree", at]);

      beforeEach(async () => {
        await begin("CREATE TABLE products (id int PRIMARY KEY, name text, price int); INSERT INTO products VALUES (1, 'Lamp', 10)");
        await sql(own, "UPDATE products SET price = 50");
        await sql("shop", "UPDATE products SET name = 'Big lamp'");
      });

      it("`sync` brings what the base changed into it, `merge` what it changed into the base, the same from any folder", async () => {
        const plans = async (at: string, sync: string[], merges: string[]): Promise<unknown[]> => {
          const runs = await Promise.all([sync, merges].map((argv) => ran([...argv, "--dry-run", "--json"], at)));

          return runs.map(({ out }) => JSON.parse(out) as unknown);
        };

        const here = await plans(project.feature, ["sync"], ["merge"]);

        expect(here).toMatchObject([
          { from: "shop", into: own, tables: [{ table: "products", updated: 1 }] },
          { from: own, into: "shop", tables: [{ table: "products", updated: 1 }] },
        ]);

        expect(await plans(project.feature, ["sync", "main"], ["merge", "feature"])).toEqual(here);
        expect(await plans(project.feature, ["merge", "main"], ["merge", own])).toEqual(here);
        expect(await plans(project.repo, ["sync", "feature"], ["merge", "feature"])).toEqual(here);
        expect((await ran(["sync", "feature", "--dry-run", "--json"], project.hotfix)).out).toBe(JSON.stringify(here[0]));

        const asked = await cli(["sync", "--worktree", project.feature], false);

        expect(asked).toMatchObject({ code: 0, out: "" });
        expect(asked.err).toContain(`shop into ${own}\n\n  TABLE     ROWS\n  products  1 changed\n`);

        expect(asked.err).toContain(
          `This writes these changes to ${own}. \`branchkit undo\` takes them back.\nSync is experimental.\naborted`
        );

        expect((await cli(["sync", "feature", "--worktree", project.repo], false)).err).toContain(
          "`branchkit undo feature` takes them back"
        );

        expect((await cli(["merge", "--worktree", project.feature], false)).err).toContain("`branchkit undo` takes them back");

        expect((await ran(["sync"])).out).toBe(`synced shop into ${own}\n\n  TABLE     ROWS\n  products  1 changed`);
        expect(await product(own)).toEqual({ name: "Big lamp", price: 50 });
        expect((await ran(["sync"])).out).toBe(`nothing to sync: ${own} has what changed in shop`);
        expect((await ran(["merge"])).out).toBe(`merged ${own} into shop\n\n  TABLE     ROWS\n  products  1 changed`);
        expect(await product("shop")).toEqual({ name: "Big lamp", price: 50 });
      }, 90_000);

      it("asks without what only a script needs, and says how to clean up once the base has everything", async () => {
        const next = (name: string): string => `Done with this branch? \`branchkit rm${name}\` drops its database.`;

        const again = async (price: number, argv: string[], at = project.repo): Promise<string> => {
          await sql(own, `UPDATE products SET price = ${price}`);
          const { code, err } = await merge(at, argv, true);

          expect(code, err).toBe(0);

          return err;
        };

        const first = await again(51, ["feature"]);

        expect(first).toContain(next(" feature"));
        expect(first).not.toMatch(/--plan|promote/);
        expect(await again(52, [], project.feature)).toContain(next(` ${own}`));
        vi.spyOn(process, "cwd").mockReturnValue(project.feature);
        await sql(own, "UPDATE products SET price = 56");
        expect((await cli(["merge"], true)).err).toContain(next(""));
        vi.restoreAllMocks();
        expect((await cli(["rm", own, "--worktree", project.repo], false)).err).toContain(`This DROPS database "${own}"`);

        // Nothing was asked, as there is nothing to merge.
        expect((await merge(project.repo, ["feature"], true)).err).not.toContain("Done with");
        // Not when the branch still has something, when nobody was asked, or when `rm` would refuse.
        await sql(own, "INSERT INTO item VALUES (77)");
        expect(await again(53, ["feature", "--skip", "item"])).not.toContain("Done with");
        expect((await merge(project.repo, ["feature", "--yes"])).err).not.toContain("Done with");
        await sql(own, "INSERT INTO products VALUES (2, 'Desk', 5)");
        await sql("shop", "INSERT INTO products VALUES (2, 'Chair', 7)");
        expect(await again(54, ["feature", "--take", "base"])).not.toContain("Done with");
        await ok("protect", "--worktree", project.feature);
        expect(await again(55, ["feature", "--take", "branch"])).not.toContain("Done with");
      }, 90_000);

      it("`sync --undo` takes a sync back, and `merge --undo` what was done last, which can be a sync", async () => {
        await ran(["sync"]);
        const synced = { from: "shop", into: own, undone: true };

        expect((await cli(["merge", "--undo", "--worktree", project.feature], false)).err).toBe(
          `This takes what was synced from shop just now out of ${own} again.\naborted`
        );

        expect((await ran(["sync", "--undo"])).out).toBe(
          `took the sync with shop out of ${own}\n\n  TABLE     ROWS\n  products  1 changed`
        );

        expect(await product(own)).toEqual({ name: "Lamp", price: 50 });
        expect(await ran(["sync", "--undo"])).toMatchObject({ code: 2, err: `error: there is no sync of ${own} to undo` });

        for (const [argv, at] of [
          [["merge", "--undo"], project.feature],
          [["merge", "--undo", "feature"], project.feature],
          [["merge", "--undo", "main"], project.feature],
          [["sync", "--undo", "main"], project.feature],
          [["sync", "--undo", "feature"], project.repo],
        ] as const) {
          await ran(["sync"]);
          expect(JSON.parse((await ran([...argv, "--json"], at)).out), argv.join(" ")).toMatchObject(synced);
        }

        await ran(["sync"]);
        await ran(["merge"]);

        expect((await cli(["merge", "--undo", "--worktree", project.feature], false)).err).toBe(
          `This takes what was merged from ${own} just now out of shop again.\naborted`
        );

        // The merge has what the undo of the sync needs.
        expect(JSON.parse((await ran(["sync", "--undo", "--json"])).out)).toMatchObject({ code: "UNDO_LOST" });
        expect((await ran(["merge", "--undo", "main"])).err).toContain("can't be undone any more");

        // Also from the folder of another branch, by name.
        expect(JSON.parse((await ran(["merge", "--undo", "feature", "--json"], project.hotfix)).out)).toMatchObject({
          from: own,
          into: "shop",
        });

        expect(await product("shop")).toEqual({ name: "Big lamp", price: 10 });
      }, 120_000);

      it("has no `sync` of the base with itself, and none without a database", async () => {
        const which =
          "say which branch to bring the changes of shop into: `branchkit sync <branch>`\nBranches that have a database: feature";

        for (const argv of [["sync"], ["sync", "main"], ["sync", "shop"], ["sync", "--undo"]]) {
          expect(await ran(argv, project.repo), argv.join(" ")).toMatchObject({ code: 2, err: `error: ${which}` });
        }

        expect((await ran(["sync"], project.hotfix)).err).toContain("this worktree has no database of its own to sync");
        expect((await ran(["sync", "nope"])).err).toContain('there is no branch "nope"');
        expect((await ran(["sync", "--undo", "--dry-run"])).err).toContain("--undo takes back all of it: leave --dry-run out");
        expect((await ran(["sync", "feature", "--list"])).err).toContain("leave feature out");
        expect((await ran(["sync", "--list"])).out).toContain("no merge or sync can be undone");
        // A database that no folder has checked out is enough.
        git("worktree", "remove", "--force", project.feature);
        expect(JSON.parse((await ran(["sync", "feature", "--json"], project.repo)).out)).toMatchObject({ into: own, merged: true });
      }, 60_000);
    });

    it("goes by the names of the databases where there is no branch to name", async () => {
      const detached = join(project.tmp, "detached");

      git("worktree", "add", "-q", "--detach", detached);
      await ok("new", "--worktree", detached);
      git("switch", "-q", "--detach");
      git("branch", "-m", "main", "trunk");
      expect((await merge(detached, [])).out).toBe("nothing to merge: shop has what changed in shop_dev_wt_detached");
      expect((await merge(detached, ["shop"])).out).toBe("nothing to sync: shop_dev_wt_detached has what changed in shop");

      expect((await cli(["sync", "shop_dev_wt_detached", "--worktree", project.repo])).out).toBe(
        "nothing to sync: shop_dev_wt_detached has what changed in shop"
      );
    }, 60_000);

    it("needs the migrations of the base in the branch, also in one whose worktree is gone", async () => {
      await sql("shop", "CREATE TABLE _prisma_migrations (migration_name text, finished_at timestamptz)");
      await migrate("20260101000000_init", ["shop"], [project.repo, project.feature]);
      await ok("reset", "--yes", "--worktree", project.feature);
      await migrate("20260102000000_coupons", ["shop"], [project.repo]);
      const lacks = `error: ${own} lacks migrations that shop has: 20260102000000_coupons\nMerge the main branch into the code of`;

      expect(await merge(project.repo, ["feature"])).toMatchObject({
        code: 2,
        err: expect.stringContaining(`${lacks} ${project.feature} and run \`branchkit run -- npx prisma migrate deploy\` there`),
      });

      expect(JSON.parse((await merge(project.repo, ["feature", "--json"])).out)).toMatchObject({ code: "MIGRATIONS_DIFFER" });
      // As it says, in a shell that leads to another branch's database.
      const bin = join(project.tmp, "bin");
      const seen = join(project.tmp, "seen");

      mkdirSync(bin);
      writeFileSync(join(bin, "npx"), `#!/bin/sh\necho "$DATABASE_URL $*" > '${seen}'\n`, { mode: 0o755 });
      vi.stubEnv("PATH", `${bin}:${process.env.PATH}`);
      vi.stubEnv("DATABASE_URL", project.uriFor("shop_dev_hotfix"));
      await ok("run", "--worktree", project.feature, "--", "npx", "prisma", "migrate", "deploy");
      expect(readFileSync(seen, "utf8")).toBe(`${project.uriFor(own)} prisma migrate deploy\n`);
      vi.stubEnv("DATABASE_URL", "");
      git("worktree", "remove", "--force", project.feature);
      expect(await merge(project.repo, ["feature"])).toMatchObject({ code: 2, err: expect.stringContaining(`${lacks} its worktree and`) });
    }, 60_000);

    it("compares what Drizzle ran when it does not know the folder", async () => {
      const log = "drizzle.__drizzle_migrations";
      const note = (name: string): string => `INSERT INTO ${log} (hash, name) VALUES ('${name}', '${name}')`;

      await sql("shop", `CREATE SCHEMA drizzle; CREATE TABLE ${log} (id serial, hash text, created_at bigint, name text); ${note("init")}`);
      await ok("reset", "--yes", "--worktree", project.feature);
      await sql(own, "INSERT INTO item VALUES (3)");
      await sql(own, note("add_sale"));

      for (const at of [project.repo, project.feature]) {
        expect(await merge(at, at === project.repo ? ["feature"] : ["main"])).toMatchObject({
          code: 2,
          err: expect.stringContaining(
            `as it doesn't know their folder\nonly on ${own}: add_sale\nIf that folder is not on the main branch yet`
          ),
        });
      }

      await sql("shop", note("add_sale"));
      expect((await merge(project.repo, ["feature"], true)).out).toContain(`merged ${own} into shop`);
    }, 60_000);

    it.each([
      ["reset", [["reset", "--yes"]]],
      ["rm", [["rm", "--yes"], ["new"]]],
      ["checkpoint restore", [["checkpoint", "restore", "before", "--yes"]]],
    ])(
      "can't undo a merge after %s, and says what it needs for that",
      async (_, steps) => {
        const why = `can't be undone any more: that needs what ${own} kept of it, which goes with its next merge or migration, with \`reset\`, \`rm\` or \`promote\`, and when a checkpoint of before the merge is restored`;

        await ok("checkpoint", "save", "before", "--worktree", project.feature);
        await sql(own, "INSERT INTO item VALUES (3)");
        await merge(project.repo, ["feature"], true);

        for (const argv of steps) {
          await ok(...argv, "--worktree", project.feature);
        }

        expect(await merge(project.repo, ["--undo"], true)).toMatchObject({
          code: 2,
          err: expect.stringContaining(`the last merge into shop ${why}`),
        });

        expect(JSON.parse((await merge(project.repo, ["--undo", "--yes", "--json"])).out)).toMatchObject({ code: "UNDO_LOST" });
        expect(await items("shop")).toBe(3);
      },
      60_000
    );

    it("can't undo a merge without the branch it came from, or without a base", async () => {
      await sql(own, "INSERT INTO item VALUES (3)");
      await merge(project.repo, ["feature"], true);
      expect(await items("shop")).toBe(3);

      expect(await merge(project.repo, ["--undo"])).toMatchObject({
        code: 0,
        err: expect.stringMatching(/^This takes what was merged from shop_dev_feature .* out of shop again\.\naborted$/),
      });

      expect(await items("shop")).toBe(3);
      await ok("rm", "--yes", "--worktree", project.feature);

      expect(await merge(project.repo, ["--undo"], true)).toMatchObject({
        code: 2,
        err: `error: ${own}, whose changes were merged into shop, is gone, and with it the rows that an undo puts back`,
      });

      await sql("postgres", 'DROP DATABASE "shop"');
      expect((await merge(project.repo, ["--undo"], true)).err).toContain("there is no merge into shop to undo");
    }, 60_000);
  });
});
