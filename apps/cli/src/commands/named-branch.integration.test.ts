/**
 * A branch that is given by name, from any folder: the same as in the folder of that branch. Against a real Postgres of its
 * own (testcontainers) and real git worktrees. Needs Docker and pg_dump/pg_restore on PATH; skips (never fails) without them.
 */
import { mkdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it, vi } from "vitest";

import { type Ran, useProject } from "../testing/project";
import { systemPgMajor } from "../testing/system-pg";

const major = systemPgMajor();
const suite = major === null ? describe.skip : describe;
const own = "shop_dev_feature";

suite("a branch that is given by name", () => {
  const project = useProject(major as number);
  const { cli, dbNames, git, ok, sql } = project;
  /** From the primary checkout, which works on the base. */
  const here = (...argv: string[]): Promise<Ran> => cli([...argv, "--worktree", project.repo]);
  /** Without what differs between two runs a moment apart, or is said to who is elsewhere. */
  const result = ({ code, out }: Ran): unknown => ({ code, out: JSON.parse(out.replaceAll(/"20\d\d-[\d:T.-]+Z"/g, "null")) as unknown });

  it("is the same as in the folder of that branch, for every command that takes one", async () => {
    await sql(own, "INSERT INTO item VALUES (7); CREATE MATERIALIZED VIEW item_count AS SELECT count(*) FROM item; SELECT lo_create(0)");

    // What this database has and a comparison does not look at is named too.
    const notCompared = ["views", "functions", "triggers", "sequences", "row level security", "large objects", "materialized views"];
    const lines = `Not compared: ${notCompared.slice(0, 5).join(", ")}\nAlso not compared: ${notCompared.slice(5).join(", ")}`;

    expect((await here("diff", "feature")).out).toContain(`\n${lines}\n`);
    expect(JSON.parse((await here("diff", "feature", "--json")).out)).toMatchObject({ notCompared });

    for (const argv of [["status"], ["check"], ["diff"], ["diff", "--table", "item"], ["new"], ["protect"], ["reset"], ["unprotect"]]) {
      const byName = await here(...argv, "feature", "--json", "--yes");
      const there = await cli([...argv, "--json", "--yes", "--worktree", project.feature]);

      expect(result(byName), argv.join(" ")).toEqual(result(there));
      // From another worktree too, and by the name of the database.
      const elsewhere = await cli([...argv, own, "--json", "--yes", "--worktree", project.hotfix]);

      expect(result(elsewhere), argv.join(" ")).toEqual(result(there));
    }

    const { code, out } = await here("reset", "feature", "--json", "--yes");

    expect({ code, out: JSON.parse(out) }).toMatchObject({ code: 0, out: { database: own } });
    expect(await sql(own, "SELECT * FROM item WHERE id = 7")).toEqual([]);
  }, 120_000);

  it("calls it by its name, also in the command that goes on from there", async () => {
    expect((await here("status", "feature")).out).toMatch(
      /^feature has its own database: shop_dev_feature\n[^]*See what changed: branchkit diff feature$/
    );

    expect((await here("status", "hotfix")).out).toMatch(
      /^hotfix has no database of its own yet\n[^]*Create one: branchkit new hotfix\. Or keep the shared shop: branchkit use-base hotfix$/
    );

    expect((await here("status", "main")).out).toContain("main is in the primary checkout, which works on the base database: shop");
    expect((await cli(["status", "shop", "--worktree", project.feature])).out).toContain("main is in the primary checkout");
    expect((await here("check", "feature")).out).toContain("`branchkit status feature --wait 30` waits for that");

    expect(await here("check", "hotfix")).toMatchObject({
      code: 2,
      err: expect.stringContaining(
        "hotfix has no database of its own. Ask the user which one to use: `branchkit new hotfix` creates a branched database, `branchkit use-base hotfix` keeps the shared shop"
      ),
    });

    expect((await here("reset", "hotfix")).err).toContain(
      "hotfix has no database of its own to reset — `branchkit new hotfix` creates one"
    );

    expect((await here("rm", "hotfix")).out).toBe("nothing to drop — hotfix has no database of its own");
    expect((await here("protect", "feature")).out).toContain("until `branchkit unprotect feature`");
    await ok("unprotect", "feature", "--worktree", project.repo);

    await ok("use-base", "--worktree", project.hotfix);
    expect((await here("status", "hotfix")).out).toMatch(/^hotfix uses the shared database: shop\n[^]*branchkit new hotfix$/);
    expect((await here("reset", "hotfix")).err).toContain("`branchkit new hotfix` would change that choice");

    const made = await here("new", "hotfix");

    expect(made).toMatchObject({ code: 0, out: expect.stringContaining("created shop_dev_hotfix") });
    expect(readFileSync(join(project.hotfix, ".env"), "utf8")).toContain("shop_dev_hotfix");
  }, 120_000);

  it("asks before it replaces or drops, with the name of the database", async () => {
    await ok("checkpoint", "save", "before", "--worktree", project.feature);
    expect(await here("reset", "feature")).toMatchObject({ code: 0, err: expect.stringContaining(`This REPLACES database "${own}"`) });

    expect(await here("rm", "feature")).toMatchObject({
      code: 0,
      err: expect.stringContaining(`This DROPS database "${own}" and its checkpoints.\naborted`),
    });

    expect(await dbNames()).toContain(own);
    // As `new` ends: with how old the data of the copy is.
    expect((await here("reset", "feature", "--yes")).out).toBe(`reset ${own}\n  a copy of shop as of just now`);
    expect((await here("rm", "feature", "--yes")).out).toBe(`dropped ${own}`);
    expect(await dbNames()).not.toContain(own);

    // The primary checkout works on the base, whatever its name is here.
    for (const name of ["main", "shop"]) {
      expect((await here("rm", name, "--yes")).out).toBe(
        "nothing to drop — the primary checkout works on the base database shop, which is never dropped"
      );

      expect(await here("reset", name, "--yes")).toMatchObject({ code: 2, err: expect.stringContaining("is the primary checkout") });
    }
  }, 120_000);

  it("takes the name for `env`, `use-base` and `checkpoint ls` too", async () => {
    expect(JSON.parse((await here("env", "feature", "--json")).out)).toMatchObject({ database: own });
    expect(JSON.parse((await here("env", "main", "--json")).out)).toMatchObject({ database: null });

    expect((await here("checkpoint", "ls", "feature")).out).toBe(`no checkpoints of ${own}`);
    await ok("checkpoint", "save", "before", "--worktree", project.feature);
    expect((await here("checkpoint", "ls", "feature")).out).toMatch(/^NAME +SAVED\nbefore +just now$/);
    expect((await here("checkpoint", "ls", "main")).out).toContain("which has no checkpoints");

    expect((await here("use-base", "hotfix")).out).toBe("hotfix uses the shared shop — `branchkit new hotfix` gives it its own database");
    expect((await here("status", "hotfix")).out).toMatch(/^hotfix uses the shared database: shop\n/);

    expect((await cli(["use-base", "main", "--worktree", project.hotfix])).out).toContain(
      "main uses the base database shop. Nothing is remembered"
    );

    expect(await cli(["use-base", "feature", "--worktree", project.hotfix])).toMatchObject({
      code: 2,
      err: `error: feature has its own database, ${own} — \`branchkit rm ${own}\` drops it first`,
    });

    expect(await here("use-base", "hotfixes")).toMatchObject({ code: 2, err: expect.stringContaining('there is no branch "hotfixes"') });
  }, 120_000);

  it("diff takes the branch after the table as well, unless a row is called like it", async () => {
    const table = async (...argv: string[]): Promise<unknown> => result(await cli(["diff", ...argv, "--json"]));
    const [atFeature, atHotfix, atMain] = [project.feature, project.hotfix, project.repo].map((path) => ["--worktree", path]);
    const wanted = await table("item", ...atFeature);

    expect(wanted).toMatchObject({ code: 0, out: { database: own } });
    expect(await table("item", "feature", ...atFeature)).toEqual(wanted);
    expect(await table("item", "feature", ...atMain)).toEqual(wanted);
    expect(await table("item", "feature", ...atHotfix)).toEqual(wanted);
    await ok("new", ...atHotfix);
    expect(await table("item", "feature", ...atHotfix)).toEqual(wanted);

    await sql(own, "CREATE TABLE tag (name text PRIMARY KEY)");
    await sql("shop", "CREATE TABLE tag (name text PRIMARY KEY)");
    await sql(own, "INSERT INTO tag VALUES ('feature')");

    expect(await table("tag", "feature", ...atFeature)).toMatchObject({
      out: { row: { base: null, branch: {}, pk: { name: "feature" } } },
    });

    expect((await cli(["diff", "item", "nothing", ...atFeature])).err).toContain("has a row nothing in item");
    // A table that only the other branch has.
    await sql(own, "CREATE TABLE fresh (id int PRIMARY KEY)");
    expect(await table("fresh", "feature", ...atHotfix)).toEqual(await table("feature", "fresh", ...atHotfix));
    expect((await cli(["diff", "--table", "nowhere", "feature", ...atHotfix])).err).toContain("has a table nowhere");
    expect((await cli(["diff", "nowhere", "feature", ...atHotfix])).err).toContain(`neither shop nor ${own} has a table nowhere`);
  }, 120_000);

  it("has a database without a folder once its worktree is gone, and only what needs a folder refuses that", async () => {
    await ok("checkpoint", "save", "before", "--worktree", project.feature);
    git("worktree", "remove", "--force", project.feature);
    const { out } = await here("status", "feature");

    expect(out).toMatch(/^feature has its own database: shop_dev_feature\n\n {2}Checked out +in no folder\n {2}Copied from +shop, /);
    expect((await here("checkpoint", "ls", "feature")).out).toContain("before");

    expect(out).not.toMatch(/App|Branch /);

    expect(JSON.parse((await here("status", "feature", "--json")).out)).toMatchObject({
      apps: null,
      branch: "feature",
      database: own,
      state: "own",
      worktree: null,
    });

    expect(JSON.parse((await here("status", own, "--json")).out)).toMatchObject({ branch: null, database: own });

    for (const verb of ["check", "env", "new", "promote", "reset", "use-base"]) {
      expect(await here(verb, "feature"), verb).toMatchObject({
        code: 2,
        err: expect.stringContaining(
          `feature has the database ${own}, but is not checked out in any folder\nTo work on it: \`git switch feature\`, or \`git worktree add <path> feature\` for a folder of its own`
        ),
      });
    }

    expect(await here("rm", "feature")).toMatchObject({ code: 0, err: expect.stringContaining(`This DROPS database "${own}"`) });
    expect((await here("rm", "feature", "--yes")).out).toBe(`dropped ${own}`);

    expect(await here("rm", "feature", "--yes")).toMatchObject({
      code: 2,
      err: expect.stringContaining("feature has no database, and is not checked out in any folder"),
    });
  }, 120_000);

  it("refuses a name that is of no branch: git makes those", async () => {
    expect(await here("new", "add-sale")).toMatchObject({
      code: 2,
      err: `error: there is no branch "add-sale" yet
Git makes the branch: \`git switch -c add-sale\`, or \`git worktree add <path> -b add-sale\` for a folder of its own. Then \`branchkit new\` on it`,
    });

    expect((await here("reset", "featur")).err).toBe(`error: there is no branch "featur"\nBranches that have a database: feature`);
    git("branch", "add-login");
    expect((await here("new", "add-login")).err).toContain("add-login has no database, and is not checked out in any folder");

    // An option without its dashes reads as such a name.
    for (const [words, option] of [
      ["pull dry-run", "As an option it is `branchkit sync --dry-run`"],
      ["merge undo", "`branchkit undo` takes the last merge, sync or promote back"],
      ["sync list", "`branchkit undo --list` shows which merges and syncs can be undone"],
      ["promote undo", "`branchkit undo` takes the last merge, sync or promote back"],
    ]) {
      expect((await here(...words.split(" "))).err, words).toContain(`\n${option}`);
    }

    for (const words of ["merge take", "rm undo"]) {
      expect((await here(...words.split(" "))).err, words).not.toContain("As an option");
    }

    // Off main, that has no folder.
    git("switch", "-q", "-c", "side");

    expect(await here("status", "main")).toMatchObject({
      code: 2,
      err: expect.stringContaining("main works on the base database shop, and is not checked out in any folder"),
    });
  }, 60_000);

  it("is not one whose name only makes the same database, or that it had before", async () => {
    git("-C", project.hotfix, "switch", "-q", "-c", "fix/tax");
    await ok("new", "--worktree", project.hotfix);

    const refuses = async (name: string, why: string): Promise<void> => {
      for (const verb of ["status", "reset", "rm"]) {
        const { code, err } = await here(verb, name, "--yes");

        expect({ code, err }, `${verb} ${name}`).toEqual({ code: 2, err: `error: there is no branch "${name}"${why}` });
      }
    };

    await refuses("fix-tax", "\nBranches that have a database: feature, fix/tax");

    for (const folder of [project.feature, project.hotfix]) {
      git("worktree", "remove", "--force", folder);
    }

    git("branch", "-m", "feature", "add-sale");
    await refuses("fix-tax", ": shop_dev_fix_tax is the database of fix/tax");
    await refuses("feature", ": shop_dev_feature is the database of add-sale");
    expect((await here("rm", "fix/tax", "--yes")).out).toBe("dropped shop_dev_fix_tax");
  }, 120_000);

  it("merges it from the folder of a branch without a database of its own", async () => {
    await sql(own, "INSERT INTO item VALUES (7)");
    const inHotfix = (...argv: string[]): Promise<Ran> => cli([...argv, "--worktree", project.hotfix]);

    for (const argv of [["merge"], ["merge", "hotfix"], ["merge", "main"]]) {
      expect((await inHotfix(...argv)).err, argv.join(" ")).toContain("this worktree has no database of its own to merge");
    }

    expect(await inHotfix("merge", "feature", "--yes")).toMatchObject({
      code: 0,
      out: expect.stringContaining("merged shop_dev_feature into shop"),
    });

    expect(await sql("shop", "SELECT * FROM item WHERE id = 7")).toEqual([{ id: 7 }]);
  }, 60_000);

  it("does for `diff` what the folder does not: another branch, beside a table of its own", async () => {
    await ok("new", "--worktree", project.hotfix);
    await sql("shop_dev_hotfix", "INSERT INTO item VALUES (8); CREATE TABLE feature (id int PRIMARY KEY)");
    await sql(own, "INSERT INTO item VALUES (7)");
    const inHotfix = (...argv: string[]): Promise<Ran> => cli([...argv, "--worktree", project.hotfix]);

    expect(JSON.parse((await inHotfix("diff", own, "item", "--json")).out)).toMatchObject({ database: own, rows: [{ pk: { id: "7" } }] });
    expect(JSON.parse((await inHotfix("diff", "hotfix", "--table", "item", "8", "--json")).out)).toMatchObject({ row: { base: null } });
    // Here `feature` is a table.
    expect((await inHotfix("diff", "feature")).out).toMatch(/^feature /);
    expect(JSON.parse((await inHotfix("diff", "feature", "--table", "item", "--json")).out)).toMatchObject({ database: own });

    expect(JSON.parse((await inHotfix("diff", "--table", "item", "8", "--json")).out)).toMatchObject({
      database: "shop_dev_hotfix",
      row: { base: null },
    });

    expect((await inHotfix("diff", own)).out).toContain(`One table: branchkit diff ${own} item`);
    // Without a database of its own there is only that of another.
    await ok("rm", "hotfix", "--yes", "--worktree", project.hotfix);
    expect(JSON.parse((await inHotfix("diff", "feature", "--json")).out)).toMatchObject({ database: own });
    expect((await inHotfix("diff", "item")).err).toContain("this worktree has no database of its own to compare");
  }, 120_000);

  it("has no folder either while git still lists one that is gone", async () => {
    git("worktree", "lock", project.feature);
    rmSync(project.feature, { recursive: true });
    expect((await here("status", "feature")).out).toContain("Checked out  in no folder");
    expect(await here("reset", "feature")).toMatchObject({ code: 2, err: expect.stringContaining("is not checked out in any folder") });
  }, 60_000);

  describe("--worktree", () => {
    it("takes the branch too, for the commands that don't take a name", async () => {
      vi.spyOn(process, "cwd").mockReturnValue(project.repo);
      expect(JSON.parse((await ok("env", "--json", "--worktree", "feature")).out)).toMatchObject({ database: own });
      await ok("checkpoint", "save", "before", "--worktree", "feature");

      expect((await ok("use-base", "--worktree", "hotfix")).out).toBe(
        "hotfix uses the shared shop — `branchkit new hotfix` gives it its own database"
      );

      // A folder comes first, and a path is never a branch.
      mkdirSync(join(project.tmp, "outside"));
      expect((await cli(["env", "--worktree", "./feature"])).err).toContain("is not inside a git repository");
      expect((await cli(["env", "--worktree", "featur"])).err).toContain("there is no folder featur here, and no branch with that name");
      git("branch", "add-login");

      expect(await cli(["env", "--worktree", "add-login"])).toMatchObject({
        code: 2,
        err: expect.stringContaining("add-login is not checked out in any folder\nTo work on it: `git switch add-login`"),
      });

      // Its folder can be gone without a word to git.
      rmSync(project.hotfix, { recursive: true });
      expect((await cli(["env", "--worktree", "hotfix"])).err).toContain("hotfix is not checked out in any folder");
      vi.mocked(process.cwd).mockReturnValue(join(project.tmp, "outside"));
      expect((await cli(["env", "--worktree", "feature"])).err).toContain("is not inside a git repository");
      vi.mocked(process.cwd).mockRestore();
    }, 60_000);
  });
});
