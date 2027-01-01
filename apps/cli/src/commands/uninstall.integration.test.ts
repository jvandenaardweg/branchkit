/**
 * `branchkit uninstall` of a project end to end: the real `runCli()` against a real Postgres of its own (testcontainers) and
 * real git worktrees. Branchkit itself is never removed here: ../installed.test.ts has that.
 */
import { appendFileSync, chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { Client } from "pg";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { useShop } from "../testing/shop";
import { systemPgMajor } from "../testing/system-pg";

interface Result {
  base: string | null;
  databases: Array<{ kind: string; name: string; otherClone: string | null }>;
  dropped: string[];
  envFiles: Array<{ database: string; file: string; keys: string[] }>;
  failed: Array<{ code: string; error: string; name: string }>;
  kept: string[];
  parts: string[];
  project: string | null;
  projects: Array<{ base: string; paths: string[] }>;
  removed: string[];
}

const major = systemPgMajor();
const suite = major === null ? describe.skip : describe;
const yes = { confirm: () => Promise.resolve(true) };

suite("uninstall against a real Postgres", () => {
  const shop = useShop(major as number);
  const { cli, git, sql, uriFor } = shop;
  let repo: string;
  let tmp: string;

  beforeEach(async () => {
    ({ repo, tmp } = shop);

    for (const name of ["XDG_DATA_HOME", "BRANCHKIT_BIN_DIR", "ZDOTDIR", "CODEX_HOME", "XDG_CONFIG_HOME"]) {
      vi.stubEnv(name, join(tmp, "nothing"));
    }

    await sql("CREATE TABLE products (id serial PRIMARY KEY, name text); INSERT INTO products (name) VALUES ('tea')", "shop_development");
  });

  const databases = async (): Promise<string[]> =>
    (await sql("SELECT datname FROM pg_database WHERE NOT datistemplate AND datname <> 'postgres' ORDER BY datname"))
      .map((row) => String(row.datname))
      .filter((name) => /shop|start_/.test(name));

  async function ok(...argv: string[]): Promise<string> {
    const { code, err, out } = await cli(argv, yes);

    expect(code, `${err}\n${out}`).toBe(0);

    return `${err}\n${out}`;
  }

  async function uninstall(...flags: string[]): Promise<Result & { code: number; err: string }> {
    const { code, err, out } = await cli(["uninstall", "--json", "--worktree", repo, ...flags]);

    expect(out, err).not.toBe("");

    return { code, err, ...(JSON.parse(out) as Result) };
  }

  async function worktree(branch: string): Promise<string> {
    const path = join(tmp, branch);

    git(repo, "worktree", "add", "-q", "-b", branch, path);
    await ok("new", "--worktree", path);

    return path;
  }

  async function metaOf(name: string): Promise<Record<string, string>> {
    const [{ comment }] = await sql(`SELECT shobj_description(oid, 'pg_database') AS comment FROM pg_database WHERE datname = '${name}'`);

    return JSON.parse(String(comment)) as Record<string, string>;
  }

  /** Everything in the git folder with our name on it. */
  const inGit = (): string[] => [
    ...git(repo, "config", "--local", "--list")
      .split("\n")
      .filter((line) => /branchkit/i.test(line)),
    ...["branchkit.json", "branchkit-repo-id"].filter((file) => existsSync(join(repo, ".git", file))),
  ];

  it("drops all that Branchkit made and nothing else, and leaves env files and what the team shares", async () => {
    await ok("init", "--worktree", repo, "--url", uriFor("shop_development"));
    await ok("config", "set", "shared-ids", "on", "--worktree", repo);
    await ok("hook", "install", "--worktree", repo);
    const sale = await worktree("add-sale");

    await ok("checkpoint", "save", "before", "--worktree", sale);
    await sql("INSERT INTO products (name) VALUES ('mug')", "shop_dev_add_sale");
    await ok("promote", "--worktree", sale);
    git(repo, "switch", "-q", "-c", "fix-tax");
    await ok("new", "--worktree", repo);
    await sql("INSERT INTO products (name) VALUES ('cup')", "shop_dev_fix_tax");
    writeFileSync(join(repo, "AGENTS.md"), "# Shop\n\n<!-- branchkit -->\nnote\n<!-- /branchkit -->\n");
    writeFileSync(join(repo, "branchkit.json"), '{ "envKey": "DATABASE_URL" }\n');
    mkdirSync(join(repo, ".claude", "skills", "branchkit"), { recursive: true });
    // The user's own, with names like ours, and another project.
    await sql("CREATE DATABASE shop_dev_test");
    await sql("CREATE DATABASE shop_blog");
    await sql(`CREATE DATABASE shop_blog_snapshot`);

    await sql(
      `COMMENT ON DATABASE shop_blog_snapshot IS '{"kind":"snapshot","clonedFrom":"shop_blog","snapshotAt":"2026-12-01T00:00:00.000Z"}'`
    );

    await sql("CREATE DATABASE shop_blog_dev_x");

    await sql(
      `COMMENT ON DATABASE shop_blog_dev_x IS '{"kind":"branch","clonedFrom":"shop_blog_snapshot","worktreeRepo":"repo_aaaaaaaaaaaa@/code/blog/.git"}'`
    );

    const envs = [join(sale, ".env"), join(sale, ".env.local"), join(repo, ".env")].filter((file) => existsSync(file));
    const before = envs.map((file) => readFileSync(file, "utf8"));
    const all = await databases();

    const refused = await cli(["uninstall", "--worktree", repo]);

    expect(refused.code).toBe(2);

    expect(refused.err).toMatch(
      /^These \d databases are about to be dropped:\n {2}ckpt_shop_dev_add_sale_before +[\d.]+ MB\n {2}shop_dev_add_sale +[\d.]+ MB\n/
    );

    expect(refused.err).toMatch(/\n {2}shop_dev_fix_tax +[\d.]+ MB\n/);
    expect(refused.err).toMatch(/\nThis DROPS \d databases\.\n/);
    expect(refused.err).not.toContain(".env");
    expect(refused.err).not.toContain("only in");
    expect(refused.err).not.toContain("Removes Branchkit itself");
    expect(await databases()).toEqual(all);

    const planned = await uninstall("--dry-run");

    expect(planned.err).toContain("which a promote made");
    expect(planned.err).toContain("Leaves these settings alone");

    expect(planned).toMatchObject({ base: "shop_development", code: 0, dropped: [], failed: [], project: repo, removed: [] });
    expect([...new Set(planned.databases.map(({ kind }) => kind))].toSorted()).toEqual(["backup", "branch", "checkpoint", "copy"]);

    expect((await cli(["uninstall", "--everything", "--dry-run", "--worktree", repo])).err).toContain(
      "so run `branchkit uninstall` there first:\n  shop_blog · /code/blog"
    );

    expect(planned.projects).toEqual([{ base: "shop_blog", paths: ["/code/blog/.git"] }]);
    expect(planned.envFiles.map(({ database }) => database).toSorted()).toEqual(["shop_dev_add_sale", "shop_dev_fix_tax"]);
    expect(await databases()).toEqual(all);

    const done = await uninstall("--yes");

    expect(done).toMatchObject({ code: 0, failed: [] });
    expect(done.dropped.toSorted()).toEqual(planned.databases.map(({ name }) => name).toSorted());
    expect(done.removed).toEqual(planned.parts);
    expect(done.kept).toHaveLength(3);
    expect(done.err).toContain("`branchkit uninstall --everything` removes that too");
    expect(await databases()).toEqual(["shop_blog", "shop_blog_dev_x", "shop_blog_snapshot", "shop_dev_test", "shop_development"]);

    expect((await sql("SELECT name FROM products ORDER BY id", "shop_development")).map(({ name }) => name)).toEqual(["tea", "mug"]);
    expect(await sql("SELECT 1 FROM pg_proc WHERE proname LIKE 'branchkit%'", "shop_development")).toEqual([]);
    expect(await sql("SELECT 1 FROM pg_roles WHERE rolname = 'branchkit_counter'")).toEqual([]);

    expect(await sql("SELECT shobj_description(oid, 'pg_database') AS c FROM pg_database WHERE datname = 'shop_development'")).toEqual([
      { c: null },
    ]);

    expect(inGit()).toEqual([]);
    expect(existsSync(join(repo, ".git", "worktrees", "add-sale", "branchkit-id"))).toBe(false);
    expect(envs.map((file) => readFileSync(file, "utf8"))).toEqual(before);

    const again = await cli(["uninstall", "--worktree", repo]);

    expect(again.code, again.err).toBe(0);
    expect(again.err).toContain("Branchkit has nothing to remove in ");
    // Many runs of the CLI in a row, which take longer on a Postgres 13.
  }, 30_000);

  it("never prints a password", async () => {
    await sql("CREATE ROLE shopper SUPERUSER LOGIN PASSWORD 'hunter2secret'").catch(() => []);
    const url = uriFor("shop_development", { name: "shopper", password: "hunter2secret" });

    writeFileSync(join(repo, ".env"), `DATABASE_URL=${url}\n`);
    await worktree("add-sale");

    const printed = [
      await cli(["uninstall", "--worktree", repo]),
      await cli(["uninstall", "--worktree", repo, "--dry-run", "--json"]),
      await cli(["uninstall", "--worktree", repo, "--url", url.replace(/:\d+\//, ":1/")]),
      await cli(["uninstall", "--worktree", repo], yes),
    ];

    expect(printed.map(({ code }) => code)).toEqual([2, 0, 1, 0]);
    expect(printed[3].out).toMatch(/^Successfully removed Branchkit from [^\n]+$/);
    expect(printed[2].err).toContain("`branchkit uninstall --keep-databases`");
    expect(JSON.stringify(printed)).not.toContain("hunter2secret");
    await sql("DROP ROLE shopper");
  });

  it("refuses while a database is protected, and says how to go on", async () => {
    const sale = await worktree("add-sale");

    await sql("CREATE DATABASE shop_development_bak_20261201000000");
    await sql(`COMMENT ON DATABASE shop_development_bak_20261201000000 IS '{"kind":"backup","protectedAt":"2026-12-01T00:00:00.000Z"}'`);
    await ok("protect", "--worktree", sale);
    const all = await databases();
    const refused = await cli(["uninstall", "--yes", "--worktree", repo]);

    expect(refused.code).toBe(2);
    expect(refused.err).toContain("2 databases are protected, so nothing is done");
    expect(refused.err).toContain("`branchkit unprotect shop_dev_add_sale`");
    expect(refused.err).toContain("shop_development_bak_20261201000000 in the list that `branchkit` opens");
    expect(await databases()).toEqual(all);
  });

  it("does nothing on a no, or when a database was replaced while it asked", async () => {
    await worktree("add-sale");
    const all = await databases();

    expect(await cli(["uninstall", "--worktree", repo], { confirm: () => Promise.resolve(false) })).toMatchObject({ code: 0, out: "" });

    const changed = await cli(["uninstall", "--worktree", repo], {
      confirm: async () => {
        await sql("DROP DATABASE shop_dev_add_sale");
        await sql("CREATE DATABASE shop_dev_add_sale");

        return true;
      },
    });

    expect(changed.code).toBe(2);
    expect(changed.err).toContain("nothing done");
    expect(await databases()).toEqual(all);
  });

  it("keeps the setup when a database can't be dropped, so that it can be tried again", async () => {
    await ok("init", "--worktree", repo, "--url", uriFor("shop_development"));
    await worktree("add-sale");
    const app = new Client({ application_name: "shop-app", connectionString: uriFor("shop_dev_add_sale") });

    app.on("error", () => {});
    await app.connect();
    await sql("ALTER DATABASE shop_dev_add_sale IS_TEMPLATE true");
    const failed = await uninstall("--yes");

    expect(failed).toMatchObject({ code: 1, dropped: [], removed: [] });
    expect(failed.failed.map(({ name }) => name)).toEqual(["shop_dev_add_sale", "shop_snapshot"]);
    expect(failed.err).toContain("warning: this closes 1 open connection to shop_dev_add_sale");
    expect(failed.err).toContain("error: 2 things could not be removed");
    expect(inGit()).toContain("branchkit.json");

    const moving: string[] = [];

    const loading = (what: (() => string) | null): void => {
      moving.push(what?.() ?? "");
    };

    expect((await cli(["uninstall", "--worktree", repo], { ...yes, loading })).out).toContain("Not removed:\n  shop_dev_add_sale: ");
    expect(moving.some((line) => line.startsWith("drop "))).toBe(true);

    await sql("ALTER DATABASE shop_dev_add_sale IS_TEMPLATE false");
    expect(await uninstall("--yes")).toMatchObject({ code: 0, dropped: ["shop_dev_add_sale", "shop_snapshot"] });
    expect(inGit()).toEqual([]);
    await app.end().catch(() => undefined);
  });

  it("asks about what there is: only a setup, or only a backup", async () => {
    await ok("hook", "install", "--worktree", repo);

    expect((await cli(["uninstall", "--worktree", repo])).err).toContain("This removes Branchkit from ");

    expect(await uninstall("--yes")).toMatchObject({ code: 0, dropped: [], removed: ["the git hook"] });
    await sql("CREATE DATABASE shop_development_bak_20261201000000");
    expect((await cli(["uninstall", "--worktree", repo])).err).toContain("This DROPS 1 database.");
    expect(await uninstall("--yes")).toMatchObject({ code: 0, dropped: ["shop_development_bak_20261201000000"] });
  });

  it("only removes the setup with --keep-databases, also from a setup that can't be read", async () => {
    await ok("init", "--worktree", repo, "--url", uriFor("shop_development"));
    await worktree("add-sale");
    const all = await databases();

    writeFileSync(join(repo, ".git", "branchkit.json"), "{");
    expect((await cli(["uninstall", "--worktree", repo, "--yes"])).err).toContain("--keep-databases");

    const asked = await cli(["uninstall", "--worktree", repo, "--keep-databases"]);

    expect(asked.err).toMatch(/This removes Branchkit from .*\./);
    expect(await uninstall("--keep-databases", "--yes")).toMatchObject({ base: null, code: 0, databases: [], envFiles: [] });
    expect(inGit()).toEqual([]);
    expect(await databases()).toEqual(all);
  });

  it("says when git can't be changed", async () => {
    await ok("hook", "install", "--worktree", repo);
    await worktree("add-sale");
    git(repo, "switch", "-q", "-c", "fix-tax");
    await ok("new", "--worktree", repo);
    writeFileSync(join(repo, ".git", "config.lock"), "");
    const failed = await uninstall("--keep-databases", "--yes");

    expect(failed.code).toBe(1);
    expect(failed.failed.map(({ code }) => code)).toEqual(["GIT_CONFIG", "GIT_CONFIG"]);
  });

  it("says that only a part of it is gone", async () => {
    await ok("promote", "--worktree", await worktree("add-sale"));
    writeFileSync(join(repo, ".git", "config.lock"), "");
    const { code, out } = await cli(["uninstall", "--worktree", repo, "--yes"]);

    expect(code).toBe(1);
    expect(out).toMatch(/^removed only a part\n\nNot removed:\n {2}the ids /);
  }, 30_000);

  it("names a line of the hook that somebody added, and leaves it", async () => {
    // Before the hook is there: git would run it, and it needs an installed Branchkit.
    await worktree("add-sale");
    const hook = join(repo, ".git", "hooks", "post-checkout");

    mkdirSync(join(repo, ".git", "hooks"), { recursive: true });
    writeFileSync(hook, "#!/bin/sh\necho mine\n");
    appendFileSync(hook, 'branchkit hook post-checkout "$@"\n');
    chmodSync(hook, 0o755);

    expect((await uninstall("--yes")).kept).toEqual([expect.stringContaining("post-checkout: it has a line with `branchkit hook`")]);
    expect(readFileSync(hook, "utf8")).toContain("branchkit hook");
  });

  it("leaves another clone's database when another base can have the same names, and says so", async () => {
    await worktree("add-sale");
    await worktree("fix-tax");

    const meta = await metaOf("shop_dev_fix_tax");

    await sql(
      `COMMENT ON DATABASE shop_dev_fix_tax IS '${JSON.stringify({ ...meta, worktreeRepo: "repo_aaaaaaaaaaaa@/code/other/.git" })}'`
    );

    await sql("CREATE DATABASE shop");
    const { dropped, kept } = await uninstall("--yes");

    expect(dropped).toEqual(["shop_dev_add_sale"]);

    expect(kept).toEqual([
      "shop_dev_fix_tax: it can be of another project, whose base is shop",
      "shop_snapshot: a database that stays began with it, and a merge needs that",
    ]);

    expect(await databases()).toEqual(["shop", "shop_dev_fix_tax", "shop_development", "shop_snapshot"]);
  });

  it("marks a database of another clone, and says little of one without a record", async () => {
    await worktree("add-sale");
    const meta = await metaOf("shop_dev_add_sale");

    await sql(
      `COMMENT ON DATABASE shop_dev_add_sale IS '${JSON.stringify({ ...meta, worktreeRepo: "repo_aaaaaaaaaaaa@/code/other/.git" })}'`
    );

    await sql("CREATE DATABASE shop_dev_old");
    await sql(`COMMENT ON DATABASE shop_dev_old IS '{"clonedFrom":"shop_snapshot","worktreeRepo":"several"}'`);
    const { databases: found, err } = await uninstall("--dry-run");

    expect(found.map(({ name, otherClone }) => [name, otherClone])).toEqual([
      ["shop_dev_add_sale", "/code/other/.git"],
      ["shop_dev_old", null],
      ["shop_snapshot", null],
    ]);

    expect(err).toContain("of another clone: /code/other/.git");
  });

  it("names the setup of another clone that is still there", async () => {
    await worktree("add-sale");
    const clone = join(tmp, "other", ".git");
    const meta = await metaOf("shop_dev_add_sale");

    mkdirSync(clone, { recursive: true });
    writeFileSync(join(clone, "branchkit-repo-id"), "x");
    await sql(`COMMENT ON DATABASE shop_dev_add_sale IS '${JSON.stringify({ ...meta, worktreeRepo: `repo_aaaaaaaaaaaa@${clone}` })}'`);
    expect((await uninstall("--yes")).kept).toEqual([expect.stringMatching(/other\/\.git: the setup of another clone$/)]);
  });

  it("leaves the setup of this clone when --url names another base", async () => {
    await ok("init", "--worktree", repo, "--url", uriFor("shop_development"));
    await worktree("add-sale");
    const before = inGit();

    await sql("CREATE DATABASE blog");
    await sql("CREATE DATABASE blog_bak_20261201000000");
    const { dropped, kept, removed } = await uninstall("--yes", "--url", uriFor("blog"));

    expect({ dropped, removed }).toEqual({ dropped: ["blog_bak_20261201000000"], removed: [] });
    expect(kept).toEqual([expect.stringMatching(/^the setup of .*: it is for shop_development$/)]);
    expect(inGit()).toEqual(before);
    await sql("DROP DATABASE blog");
    // The same base, named another way.
    await uninstall("--yes", "--url", uriFor("shop_development"));
    expect(inGit()).toEqual([]);
    // Without anything that names a base, there is no other one that the setup can be for.
    writeFileSync(join(repo, ".env"), "");
    await ok("hook", "install", "--worktree", repo);
    expect((await uninstall("--yes", "--url", uriFor("shop_development"))).removed).toEqual(["the git hook"]);
  });

  it("has nothing to do in a repo without Branchkit, and needs a repo", async () => {
    writeFileSync(join(repo, ".env"), "");
    expect(await uninstall("--yes")).toMatchObject({ base: null, code: 0, parts: [], project: repo });
    const outside = await cli(["uninstall", "--json", "--worktree", tmp]);

    expect(JSON.parse(outside.out)).toMatchObject({ code: "NO_REPOSITORY" });
  });
});
