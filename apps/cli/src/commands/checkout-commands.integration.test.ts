/**
 * What a checkout's commands say and do when something is off: `diff`, `check`, `run` and `promote`. Against a real Postgres of its own
 * (testcontainers) and real git worktrees. Needs Docker and pg_dump/pg_restore on PATH; skips (never fails) without them.
 */
import { execFileSync } from "node:child_process";
import { once } from "node:events";
import { appendFileSync, cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { createConnector } from "@branchkit/node/pg-client";
import { afterEach, describe, expect, it, vi } from "vitest";

import { runTag } from "../connections";
import { useApps } from "../testing/apps";
import { programsIn } from "../testing/on-path";
import { useProject } from "../testing/project";
import { systemPgMajor, toolsCanBeMissing } from "../testing/system-pg";

const machine = vi.hoisted(() => ({ hasTools: true, hidesClients: false }));

vi.mock("node:fs", async (original) => {
  const { withoutInstalls } = await import("../testing/on-path");

  return withoutInstalls(await original(), () => !machine.hasTools);
});

/** A server in a container can see the clients of this machine come from another port than they have here. */
vi.mock("../connections", async (original) => {
  const connections = await original<typeof import("../connections")>();

  return {
    ...connections,
    listBackends: async (...args: Parameters<typeof connections.listBackends>) =>
      (await connections.listBackends(...args)).map((backend) => (machine.hidesClients ? { ...backend, port: 1 } : backend)),
  };
});

const major = systemPgMajor();
const suite = major === null ? describe.skip : describe;

suite("the commands of a checkout when something is off", () => {
  const project = useProject(major as number);
  const { cli, dbNames, editMeta, git, ok, sql, uriFor } = project;
  const { app, started } = useApps(project);
  const own = "shop_dev_feature";
  const items = async (db: string): Promise<number> => Number((await sql(db, "SELECT count(*)::int AS count FROM item"))[0].count);

  /** The CLI in the worktree of `feature`. */
  const inFeature = (argv: string[], ...more: [answer?: boolean]): ReturnType<typeof cli> =>
    cli([...argv, "--worktree", project.feature], ...more);

  afterEach(() => {
    machine.hasTools = true;
    machine.hidesClients = false;
  });

  describe("diff", () => {
    it("says that the base can have changed too, and what shows the changes of the branch alone", async () => {
      expect((await ok("diff", "--worktree", project.feature)).err).not.toContain("note:");
      await sql("shop", "INSERT INTO item VALUES (3)");
      const both = "note: shop can have changed too since feature began, so not every difference is a change of feature";
      const { err, out } = await ok("diff", "--json", "--worktree", project.feature);

      expect(JSON.parse(out)).toMatchObject({ data: { totals: { removedRows: 1 } } });
      expect(err).toContain(`${both}. What feature changed itself: \`branchkit merge --dry-run\``);
      const inPrimary = await ok("diff", "feature", "item", "--worktree", project.repo);

      expect(inPrimary.err).toContain(`${both}. What feature changed itself: \`branchkit merge feature --dry-run\``);
      expect((await ok("diff", "item", "3", "--worktree", project.feature)).err).not.toContain("note:");
      // The row was added to the base, so the branch did not delete it.
      expect((await ok("merge", "feature", "--dry-run", "--worktree", project.repo)).out).toContain("nothing to merge");

      // Where a merge refuses it is no way to look at a branch: a database of an old Branchkit, whose start nothing recorded,
      const { start } = await editMeta(own);

      await editMeta(own, { start: undefined });
      expect((await ok("diff", "--worktree", project.feature)).err.split("\n").at(-1)).toBe(both);
      expect((await cli(["merge", "feature", "--dry-run", "--worktree", project.repo])).code).toBe(2);
      await editMeta(own, { start });

      // one with other tables, although a default may differ,
      for (const [change, undo, refuses] of [
        ["ALTER TABLE item ADD COLUMN stock int", "ALTER TABLE item DROP COLUMN stock", true],
        ["ALTER TABLE item ALTER COLUMN id TYPE bigint", "ALTER TABLE item ALTER COLUMN id TYPE int", true],
        ["CREATE TABLE extra (id int PRIMARY KEY)", "DROP TABLE extra", true],
        ["ALTER TABLE item DROP CONSTRAINT item_pkey", "ALTER TABLE item ADD PRIMARY KEY (id)", true],
        ["ALTER TABLE item ALTER COLUMN id SET DEFAULT 9", "ALTER TABLE item ALTER COLUMN id DROP DEFAULT", false],
      ] as const) {
        await sql("shop", change);
        const { err: note } = await ok("diff", "--worktree", project.feature);

        expect(note.endsWith(both), change).toBe(refuses);
        expect((await cli(["merge", "feature", "--dry-run", "--worktree", project.repo])).code, change).toBe(refuses ? 2 : 0);
        await sql("shop", undo);
      }

      // one with tables that changed in both databases since it began, without a migration,
      for (const db of ["shop", own]) {
        await sql(db, "ALTER TABLE item ADD COLUMN stock int");
      }

      expect((await ok("diff", "--worktree", project.feature)).err.split("\n").at(-1)).toBe(both);
      expect((await cli(["merge", "feature", "--dry-run", "--worktree", project.repo])).code).toBe(2);

      for (const db of ["shop", own]) {
        await sql(db, "ALTER TABLE item DROP COLUMN stock");
      }

      // and one with other migrations.
      for (const checkout of [project.repo, project.feature]) {
        mkdirSync(join(checkout, "prisma", "migrations", "20260101000000_init"), { recursive: true });

        writeFileSync(
          join(checkout, "prisma", "migrations", "20260101000000_init", "migration.sql"),
          "ALTER TABLE item ADD COLUMN stock int"
        );
      }

      for (const db of ["shop", own]) {
        await sql(db, "ALTER TABLE item ADD COLUMN stock int");
        await sql(db, "CREATE TABLE _prisma_migrations (migration_name text, finished_at timestamptz)");
      }

      await sql(own, "INSERT INTO _prisma_migrations VALUES ('20260101000000_init', now())");
      expect((await ok("diff", "--worktree", project.feature)).err.split("\n").at(-1)).toBe(both);

      // Once both have the migration, a merge runs it on the data the branch began with.
      await sql("shop", "INSERT INTO _prisma_migrations VALUES ('20260101000000_init', now())");
      expect((await ok("diff", "--worktree", project.feature)).err).toContain("`branchkit merge --dry-run`");
      await ok("merge", "feature", "--dry-run", "--worktree", project.repo);
    }, 60_000);

    it("can't look up a row of a table without a key, and says so of one that is the same in both", async () => {
      for (const db of ["shop", own]) {
        await sql(db, "CREATE TABLE log (line text); INSERT INTO log VALUES ('a')");
      }

      expect(await inFeature(["diff", "log", "a"])).toMatchObject({
        code: 2,
        err: expect.stringContaining("log has no primary key that both databases have"),
      });

      const { code, out } = await inFeature(["diff", "item"]);

      expect({ code, out }).toEqual({ code: 0, out: expect.stringMatching(/^item .*\n\n.*(?:same|nothing|no )/i) });
    }, 60_000);
  });

  describe("check", () => {
    it("waits for an app to start, as long as it is told to", async () => {
      const [waited] = await Promise.all([
        inFeature(["check", "--wait", "20"]),
        new Promise((resolve) => {
          setTimeout(resolve, 600);
        }).then(() => app(project.feature, own)),
      ]);

      expect(waited).toMatchObject({ code: 0, out: expect.stringContaining(`✓ ${own} is what this worktree really uses`) });
      expect(waited.err).toContain("waiting up to 20s for an app");

      for (const child of started.splice(0)) {
        child.kill();
        await once(child, "close");
      }

      await vi.waitFor(async () => expect((await inFeature(["check"])).out).toContain("nothing in"), { timeout: 5000 });
      // An app that runs has none either before its first query, or once its pool closed what was idle.
      const page = "open a page of it that reads the database";

      expect(await inFeature(["check", "--wait", "1"])).toMatchObject({
        code: 1,
        err: expect.stringContaining(`start it now, or ${page}`),
        out: expect.stringMatching(new RegExp(`✗ nothing in .*start your app, or ${page}: an app can run without a connection`)),
      });
    }, 60_000);

    it("says which other database an app is on, by the name that `run` gives its connections", async () => {
      vi.stubEnv("PGAPPNAME", runTag(own));
      await app(project.feature, "shop");
      const { code, out } = await inFeature(["check"]);

      expect(code).toBe(1);
      expect(out).toContain(`✗ this worktree uses shop, not ${own} — run \`branchkit new\` and restart the app`);
      expect(out).toMatch(/\n {2}node.* \(pid \d+\) {2}1 connection {2}shop$/m);
    }, 60_000);

    it("is not confused by what Branchkit has open itself, when the server hides whose connection is whose", async () => {
      machine.hidesClients = true;
      await app(project.feature, own);
      const branchkit = createConnector(uriFor("shop"));

      await branchkit.withClient("postgres", () =>
        branchkit.withClient("shop", async () => {
          expect(await inFeature(["check"])).toMatchObject({ code: 0, out: expect.stringContaining(`✓ ${own} is what`) });
        })
      );
    }, 60_000);

    it("says that it can't tell when the server hides whose connection is whose", async () => {
      machine.hidesClients = true;
      await app(project.feature, own);
      await app(project.tmp, "shop");
      const { code, out } = await inFeature(["check"]);

      expect(code).toBe(1);
      expect(out).toMatch(/✗ this worktree is connected, but the server hides which connection is whose/);
      // Without the databases, which are not known.
      expect(out).toMatch(/\n {2}node.* \(pid \d+\) {2}1 connection$/m);
    }, 60_000);
  });

  describe("status --wait", () => {
    it("waits for an app, and fails unless it is on the database of the branch", async () => {
      const [waited] = await Promise.all([
        inFeature(["status", "--wait", "20"]),
        new Promise((resolve) => {
          setTimeout(resolve, 600);
        }).then(() => app(project.feature, own)),
      ]);

      expect(waited).toMatchObject({
        code: 0,
        err: expect.stringContaining("waiting up to 20s for an app"),
        out: expect.stringMatching(new RegExp(`App +✓ node.* uses ${own}`)),
      });

      // On the base, that same app is not the one of this worktree.
      expect(await cli(["status", "--wait", "0.3", "--worktree", project.repo])).toMatchObject({
        code: 1,
        out: expect.stringContaining("✗ none connected in 0.3s: start your app"),
      });
    }, 60_000);

    it("says what to do for an app on another database, which only fails with --wait", async () => {
      vi.stubEnv("PGAPPNAME", runTag(own));
      await app(project.feature, "shop");
      const line = `uses shop, not ${own}: run \`branchkit new\` and restart it, or start it with \`branchkit run <command>\``;

      expect(await inFeature(["status"])).toMatchObject({ code: 0, out: expect.stringContaining(line) });
      expect(await inFeature(["status", "--wait", "5"])).toMatchObject({ code: 1, out: expect.stringContaining(line) });
      const { code, out } = await inFeature(["status", "--wait", "5", "--json"]);

      expect({ code, json: JSON.parse(out) }).toMatchObject({
        code: 1,
        json: { apps: { state: "wrong", wrong: ["shop"] }, database: own },
      });
    }, 60_000);

    it("does not wait where there is no database to be right about, or no folder that an app can run in", async () => {
      const undecided = await cli(["status", "--wait", "60", "--worktree", project.hotfix]);

      expect(undecided).toMatchObject({ code: 1, out: expect.stringContaining("Create one: branchkit new") });
      expect(undecided.err).not.toContain("waiting");
      git("worktree", "remove", "--force", project.feature);

      expect(await cli(["status", "feature", "--wait", "60", "--worktree", project.repo])).toMatchObject({
        code: 2,
        err: expect.stringContaining(`feature has the database ${own}, but is not checked out in any folder`),
      });
    }, 60_000);
  });

  it("env and check know a database of the user that is named like a branch's", async () => {
    await sql("postgres", 'CREATE DATABASE "shop_dev_test"');
    appendFileSync(join(project.feature, ".env"), `TEST_DATABASE_URL=${uriFor("shop_dev_test")}\n`);
    const { env } = JSON.parse((await inFeature(["env", "--json"])).out) as { env: Record<string, string> };

    expect(env.DATABASE_URL).toBe(uriFor(own));
    expect(env).not.toHaveProperty("TEST_DATABASE_URL");

    // The name that `run` gives its connections, which counts while the server hides the ports.
    vi.stubEnv("PGAPPNAME", runTag(own));
    await app(project.feature, own);
    await app(project.feature, "shop_dev_test");
    const { code, out } = await inFeature(["check", "--json"]);

    expect(JSON.parse(out)).toMatchObject({ settings: [], state: "ok", wrong: [] });
    expect(code).toBe(0);
  }, 60_000);

  it("shows no control character of an env file or a folder as it is, and leaves --json as it was", async () => {
    // Each of these moves the cursor up, over what was printed before.
    const path = join(project.tmp, "w\u001B[2Ax");
    const file = ".env.\u001B[2Ax";

    git("worktree", "add", "-q", "-b", "odd", path);
    const odd = (...argv: string[]): ReturnType<typeof cli> => cli(["--worktree", path, ...argv]);
    const lead = (db: string): void => writeFileSync(join(path, file), `DIRECT_URL=${uriFor(db)}\n`);

    lead(own);
    const refused = await odd("check");
    const made = await odd("new");

    lead(own);
    const [checked, ran, listed] = [await odd("check"), await odd("run", "--", "true"), await odd("ls")];

    lead("shop");
    const onBase = await odd("run", "--", "true");
    const json = await odd("check", "--json");

    git("-C", path, "add", "-f", file);
    const left = await odd("reset", "--yes");

    await odd("rm", "--yes");
    const without = await odd("ls");

    const said = [refused, made, checked, ran, listed, onBase, left, without].map(({ err, out }) => `${err}\n${out}`);

    for (const text of said) {
      expect(text).not.toMatch(/[^\P{Cc}\n]/u);
    }

    const [shownFile, shownPath] = [String.raw`.env.\x1b[2Ax`, String.raw`w\x1b[2Ax`];

    for (const text of [said[0], said[1], said[2], said[3], said[5], said[6]]) {
      expect(text).toContain(shownFile);
    }

    for (const text of [said[1], said[2], said[7]]) {
      expect(text).toContain(shownPath);
    }

    expect(JSON.parse(json.out)).toMatchObject({ settings: [{ file, key: "DIRECT_URL" }] });
  }, 60_000);

  describe("run", () => {
    /** The variables that a command in `cwd` gets. */
    async function envOf(cwd: string, ...argv: string[]): Promise<{ env: Record<string, string>; err: string }> {
      const out = join(project.tmp, "env.json");
      const print = `require("node:fs").writeFileSync(${JSON.stringify(out)}, JSON.stringify([process.env.DATABASE_URL, process.env.PGAPPNAME]))`;
      const here = vi.spyOn(process, "cwd").mockReturnValue(cwd);

      try {
        const { code, err } = await cli([...argv, "run", "--", process.execPath, "-e", print]);

        expect(code, err).toBe(0);
        const [DATABASE_URL, PGAPPNAME] = JSON.parse(readFileSync(out, "utf8")) as string[];

        return { env: { DATABASE_URL, PGAPPNAME }, err };
      } finally {
        here.mockRestore();
      }
    }

    it("leaves a package that has a database of its own to its own settings", async () => {
      const api = join(project.feature, "api");

      mkdirSync(api);
      rmSync(join(project.feature, ".env"));
      writeFileSync(join(api, ".env"), "DATABASE_URL=postgres://localhost:5432/analytics\n");
      vi.stubEnv("DATABASE_URL", undefined);
      vi.stubEnv("PGAPPNAME", "worker");
      const { env, err } = await envOf(api, "--worktree", project.feature);

      expect(env).toEqual({ DATABASE_URL: null, PGAPPNAME: "worker" });
      expect(err).toContain(`warning: DATABASE_URL is left as api/.env sets it: that names another database, not ${own}`);
      expect(err).toContain("runs with its own settings");

      // At the root of the worktree it is on the branch's.
      expect((await envOf(project.feature, "--worktree", project.feature)).env).toEqual({
        DATABASE_URL: uriFor(own),
        PGAPPNAME: "worker",
      });
    }, 60_000);

    it("warns of a file for tests that names another database than the command gets", async () => {
      appendFileSync(join(project.feature, ".env"), `DIRECT_URL=${uriFor(own)}\n`);
      // The other one leads to the project itself: that is no other database, and the command gets the branch's for it.
      const other = "DATABASE_URL=postgres://localhost:5432/shop_test";

      writeFileSync(join(project.feature, ".env.test"), `${other}\nDIRECT_URL=${uriFor("shop")}\n`);
      const { env, err } = await envOf(project.feature, "--worktree", project.feature);

      expect(env.DATABASE_URL).toBe(uriFor(own));
      expect(err).toContain(`warning: DATABASE_URL in .env.test names another database, but this command gets ${own}`);
      expect(err).not.toContain("DIRECT_URL in");
    }, 60_000);

    it("starts the command again when the primary checkout goes to a branch with another database", async () => {
      for (const branch of ["other", "prices"]) {
        git("switch", "-q", "-c", branch);
        await ok("new", "--worktree", project.repo);
      }

      vi.stubEnv("DATABASE_URL", undefined);
      const seen = join(project.tmp, "seen");
      const code = `require("node:fs").appendFileSync(${JSON.stringify(seen)}, process.env.DATABASE_URL + "\\n"); if (process.env.DATABASE_URL.endsWith("prices")) setInterval(() => {}, 1000);`;
      const running = cli(["run", "--worktree", project.repo, "--", process.execPath, "-e", code]);

      await vi.waitFor(() => expect(readFileSync(seen, "utf8")).toContain("prices"), { timeout: 10_000 });
      git("switch", "-q", "other");
      expect(await running).toMatchObject({ code: 0, err: expect.stringContaining("branchkit: other uses another database, so") });
      expect(readFileSync(seen, "utf8")).toBe(`${uriFor("shop_dev_prices")}\n${uriFor("shop_dev_other")}\n`);
    }, 60_000);

    it("warns when it starts the command again on a branch without a database", async () => {
      git("switch", "-q", "-c", "prices");
      await ok("new", "--worktree", project.repo);
      git("branch", "other");
      vi.stubEnv("DATABASE_URL", undefined);
      const seen = join(project.tmp, "seen");
      const code = `require("node:fs").appendFileSync(${JSON.stringify(seen)}, "started\\n"); if (process.env.DATABASE_URL) setInterval(() => {}, 1000);`;
      const running = cli(["run", "--worktree", project.repo, "--", process.execPath, "-e", code]);

      await vi.waitFor(() => expect(readFileSync(seen, "utf8")).toContain("started"), { timeout: 10_000 });
      // As the git hook does.
      writeFileSync(join(project.repo, ".env"), `DATABASE_URL=${uriFor("shop")}\n`);
      git("switch", "-q", "other");

      expect(await running).toMatchObject({
        code: 0,
        err: expect.stringMatching(
          /branchkit: other uses another database, so .* is started again\nwarning: other has no database of its own/
        ),
      });
    }, 60_000);

    it("leads psql to the base in the primary checkout, as that reads no env file, unless the shell says where to", async () => {
      const seen = join(project.tmp, "seen");
      const bin = programsIn(join(project.tmp, "bin"), { psql: `echo "$PGDATABASE $PGPORT" > '${seen}'` });

      vi.stubEnv("PATH", `${bin}:${process.env.PATH}`);
      vi.stubEnv("DATABASE_URL", undefined);
      vi.stubEnv("PGPORT", undefined);
      vi.stubEnv("PGDATABASE", undefined);

      const psql = async (): Promise<[seen: string, err: string]> => {
        const { err } = await ok("run", "--worktree", project.repo, "--", "psql");

        return [readFileSync(seen, "utf8").trim(), err];
      };

      expect(await psql()).toEqual([`shop ${new URL(uriFor("shop")).port}`, "psql runs on shop (DATABASE_URL, PGDATABASE)"]);
      vi.stubEnv("PGDATABASE", "mine");
      expect(await psql()).toEqual(["mine", ""]);
      vi.stubEnv("PGDATABASE", undefined);
      rmSync(join(project.repo, ".env"));
      expect(await psql()).toEqual(["", expect.stringMatching(/^psql runs with its own settings: no connection string found/)]);
    }, 60_000);

    it("leaves the primary checkout as it is while no setup is saved", async () => {
      vi.stubEnv("DATABASE_URL", "postgres://elsewhere/db");
      const { env } = await envOf(project.repo, "--worktree", project.repo);

      expect(env.DATABASE_URL).toBe("postgres://elsewhere/db");
    }, 60_000);
  });

  describe("a checkout without a database", () => {
    it("is told what gives it one", async () => {
      git("switch", "-q", "-c", "prices");

      expect(await cli(["promote", "--worktree", project.repo])).toMatchObject({
        code: 2,
        err: expect.stringContaining("`branchkit new` gives prices a database of its own"),
      });

      // At a terminal it is asked, off one the reader is an agent.
      const ask = ["check", "--worktree", project.hotfix];

      expect((await cli(ask, false, { interactive: true })).err).toContain("this worktree has no database of its own yet: `branchkit new`");
      expect((await cli(ask)).err).toContain("this worktree has no database of its own. Ask the user which one to use: `branchkit new`");
    }, 60_000);

    it("is told where its settings are overridden that could not be changed", async () => {
      writeFileSync(join(project.hotfix, ".env"), `DIRECT_URL=${uriFor("shop")}\n`);
      execFileSync("git", ["-C", project.hotfix, "add", "-f", ".env"]);
      const { err } = await ok("new", "--worktree", project.hotfix);

      expect(err).toMatch(
        /note: DIRECT_URL in \.env was left alone \(.*\); \.env\.local overrides it\. If your app reads only \.env, start it/
      );

      expect(readFileSync(join(project.hotfix, ".env.local"), "utf8")).toContain(`DIRECT_URL=${uriFor("shop_dev_hotfix")}\n`);
    }, 60_000);

    it("goes on with the base when its branch makes the name of another one's database, and touches nothing of that", async () => {
      const other = join(project.tmp, "other");

      git("worktree", "add", "-q", "-b", "Feature!", other);
      await ok("checkpoint", "save", "before", "--worktree", project.feature);
      const before = await dbNames();
      const inOther = (...argv: string[]): ReturnType<typeof cli> => cli(["--worktree", other, ...argv]);
      const refusal = `refusing to use "${own}"`;

      expect(await inOther("run", "--", "true")).toMatchObject({ code: 2, err: expect.stringContaining(refusal) });

      expect(await inOther("use-base")).toMatchObject({ code: 0, out: expect.stringContaining("this worktree uses the shared shop") });
      expect(await inOther("run", "--", "true")).toMatchObject({ code: 0, err: expect.stringContaining("true runs on shop") });
      expect((await inOther("status")).out).toContain("This worktree uses the shared database: shop");
      expect(await inOther("env")).toMatchObject({ code: 0, out: expect.stringContaining("/shop'") });
      expect((await inOther("ls")).code).toBe(0);
      expect((await inOther("rm", "--yes")).out).toBe("nothing to drop — this worktree has no database of its own");
      expect((await inOther("checkpoint", "ls")).out).toBe("no checkpoints of this worktree, which has no database of its own");

      for (const argv of [["new"], ["checkpoint", "restore", "before", "--yes"], ["checkpoint", "rm", "before", "--yes"]]) {
        expect(await inOther(...argv), argv.join(" ")).toMatchObject({ code: 2, err: expect.stringContaining(refusal) });
      }

      expect(await dbNames()).toEqual(before);
    }, 60_000);

    it("never takes a database that something else made, in a worktree or the primary checkout, and can work on the base", async () => {
      const [test, e2e] = ["test", "e2e"].map((name) => join(project.tmp, name));

      git("worktree", "add", "-q", "-b", "test", test);
      git("worktree", "add", "-q", "-b", "e2e", e2e);
      git("switch", "-q", "-c", "staging");

      for (const db of ["shop_dev_test", "shop_dev_e2e", "shop_dev_staging"]) {
        await sql("postgres", `CREATE DATABASE "${db}"`);
        await sql(db, "CREATE TABLE precious (id int); INSERT INTO precious VALUES (1)");
      }

      const refusal = "nothing records that Branchkit made it";
      const settings = readFileSync(join(project.repo, ".env"), "utf8");

      for (const argv of [["status"], ["env"], ["run", "--", "true"], ["new"], ["reset", "--yes"], ["rm", "--yes"], ["check"]]) {
        const { code, err } = await cli(["--worktree", test, ...argv]);

        expect({ code, err }, argv.join(" ")).toEqual({ code: 2, err: expect.stringContaining(refusal) });
        expect(err, argv.join(" ")).toMatch(/rename or drop that database, or work on the base with `branchkit use-base`$/);
      }

      expect((await ok("tree", "--worktree", test)).out).toMatch(
        /has no database of its own — `branchkit use-base` keeps the shared shop\. It can't get/
      );

      // Also when no listing has that database, as it is a template or closed.
      await sql("postgres", 'ALTER DATABASE "shop_dev_staging" IS_TEMPLATE true');
      await sql("postgres", 'ALTER DATABASE "shop_dev_test" ALLOW_CONNECTIONS false');
      const unlisted = [await cli(["tree", "--worktree", test]), await cli(["status", "--worktree", project.repo])];

      await sql("postgres", 'ALTER DATABASE "shop_dev_staging" IS_TEMPLATE false');
      await sql("postgres", 'ALTER DATABASE "shop_dev_test" ALLOW_CONNECTIONS true');

      expect(unlisted.map(({ out }) => /can't get its own.*: refusing to use "(\w+)"/i.exec(out)?.[1])).toEqual([
        "shop_dev_test",
        "shop_dev_staging",
      ]);

      // The primary checkout works on the base already.
      const inPrimary = await cli(["new", "--worktree", project.repo]);

      expect(inPrimary).toMatchObject({ code: 2, err: expect.stringContaining(refusal) });
      expect(inPrimary.err).not.toContain("use-base");
      const named = await cli(["rm", "shop_dev_test", "--yes", "--worktree", project.hotfix]);

      expect(named).toMatchObject({ code: 2, err: expect.stringContaining(`refusing to drop shop_dev_test: ${refusal}`) });

      // Named, it is no branch's, but it is there.
      for (const [argv, what] of [
        [["new", "--from", "test", "--worktree", project.hotfix], "fork"],
        [["diff", "test", "--worktree", project.repo], "compare"],
        [["merge", "test", "--worktree", project.feature], "merge"],
      ] as const) {
        const { code, err } = await cli([...argv]);

        expect({ code, err }, what).toEqual({ code: 2, err: expect.stringContaining(`branch "test" has no database to ${what}\n`) });
      }

      expect(readFileSync(join(project.repo, ".env"), "utf8")).toBe(settings);
      // Nothing offers `new`, which refuses here.
      const primary = (await cli(["status", "--worktree", project.repo])).out;

      expect(primary).toContain("works on the base database: shop");
      expect(primary).toMatch(new RegExp(`This branch can't get its own database: .*"shop_dev_staging": ${refusal}`));
      const chose = (await ok("use-base", "--worktree", test)).out;

      expect(chose).toContain('this worktree uses the shared shop. It can\'t get its own: refusing to use "shop_dev_test"');
      expect((await ok("tree", "--worktree", test)).out).not.toContain("branchkit new");
      const outputs = [primary, chose, (await ok("status", "--worktree", test)).out];

      for (const argv of [["diff"], ["reset", "--yes"], ["promote", "--yes"], ["merge", "main"]]) {
        const { code, err } = await cli([...argv, "--worktree", test]);

        expect(code, argv[0]).toBe(2);
        outputs.push(err);
      }

      outputs.push((await cli(["reset", "--yes", "--worktree", project.repo])).err);

      for (const text of outputs) {
        expect(text).toContain(refusal);
        expect(text).not.toContain("branchkit new");
      }

      expect((await ok("--worktree", test, "run", "--", "true")).err).toContain("true runs on shop");

      for (const path of [test, e2e]) {
        git("worktree", "remove", "--force", path);
      }

      git("switch", "-q", "main");

      expect(JSON.parse((await ok("prune", "--yes", "--json", "--worktree", project.repo)).out)).toMatchObject({
        dropped: [],
        orphans: [],
      });

      for (const db of ["shop_dev_test", "shop_dev_e2e", "shop_dev_staging"]) {
        expect(await sql(db, "SELECT id FROM precious")).toEqual([{ id: 1 }]);

        const [{ comment }] = await sql(
          "postgres",
          `SELECT shobj_description(oid, 'pg_database') AS comment FROM pg_database WHERE datname = '${db}'`
        );

        expect(comment).toBeNull();
      }
    }, 60_000);

    it("never uses, resets or drops the database that a worktree of another clone has, and lists it as that one's", async () => {
      const clone = join(project.tmp, "clone");
      const theirs = join(project.tmp, "theirs");

      git("clone", "-q", project.repo, clone);
      cpSync(join(project.repo, ".env"), join(clone, ".env"));
      git("-C", clone, "worktree", "add", "-q", "-b", "report", theirs);
      await ok("new", "--worktree", theirs);
      await sql("shop_dev_report", "CREATE TABLE precious (id int); INSERT INTO precious VALUES (1)");
      const ours = join(project.tmp, "ours");

      git("worktree", "add", "-q", "-b", "report", ours);
      const refusal = `refusing to use "shop_dev_report": it belongs to ${theirs} (report), in another clone or project — rename this branch`;

      for (const argv of [["status"], ["env"], ["run", "--", "true"], ["new"], ["reset", "--yes"], ["rm", "--yes"], ["promote", "--yes"]]) {
        expect(await cli(["--worktree", ours, ...argv]), argv.join(" ")).toMatchObject({ code: 2, err: expect.stringContaining(refusal) });
      }

      expect(await cli(["new", "--from", "report", "--worktree", ours])).toMatchObject({ code: 2 });

      expect(await cli(["rm", "shop_dev_report", "--yes", "--worktree", project.repo])).toMatchObject({
        code: 2,
        err: expect.stringContaining(`still uses shop_dev_report: ${theirs} (report)`),
      });

      for (const verb of ["reset", "sync", "undo"]) {
        expect(await cli([verb, "shop_dev_report", "--yes", "--worktree", project.repo]), verb).toMatchObject({
          code: 2,
          err: "error: shop_dev_report belongs to another clone of this repository",
        });
      }

      const listed = JSON.parse((await ok("ls", "--json", "--worktree", ours)).out);

      expect(listed.databases).toContainEqual(expect.objectContaining({ branch: null, current: false, name: "shop_dev_report" }));
      expect(listed.worktrees).toContainEqual(expect.objectContaining({ branch: "report", database: null }));
      const tree = (await ok("tree", "--worktree", ours)).out;

      expect(tree).toMatch(/shop_dev_report .*other clone/);
      expect(await sql("shop_dev_report", "SELECT id FROM precious")).toEqual([{ id: 1 }]);
      expect((await ok("status", "--worktree", theirs)).out).toContain("shop_dev_report");
      // The way on.
      git("-C", ours, "branch", "-m", "report-2");
      expect((await ok("new", "--worktree", ours)).out).toContain("shop_dev_report_2");
    }, 60_000);

    it("needs a connection string to begin with", async () => {
      rmSync(join(project.repo, ".env"));
      rmSync(join(project.repo, ".git", "branchkit.json"), { force: true });

      expect(await cli(["ls", "--worktree", project.hotfix])).toMatchObject({
        code: 2,
        err: expect.stringContaining(`no connection string found — run \`branchkit init\`, pass --url, set DATABASE_URL, or add`),
      });

      expect(await cli(["ls", "--worktree", project.tmp])).toMatchObject({ code: 2, err: expect.stringContaining("git") });
    }, 60_000);
  });

  describe("promote", () => {
    it.runIf(toolsCanBeMissing)(
      "refuses without the tools of the server's version, before it asks anything",
      async () => {
        machine.hasTools = false;
        const old = { pg_dump: 'echo "pg_dump (PostgreSQL) 12.1"', pg_restore: "exit 1" };

        vi.stubEnv("PATH", `${programsIn(join(project.tmp, "old"), old)}:/usr/bin:/bin`);
        const { code, err } = await inFeature(["promote"], true);

        expect({ code, err }).toEqual({
          code: 2,
          err: expect.stringMatching(/client tools \(pg_dump\/pg_restore\) missing — only 12 found/),
        });

        expect(await dbNames()).toEqual(["shop", own, "shop_snapshot"]);
      },
      60_000
    );

    it("refuses while there are migrations that it can't check, and status says so", async () => {
      for (const checkout of [project.repo, project.feature]) {
        for (const folder of ["prisma", "packages/shop/prisma"]) {
          mkdirSync(join(checkout, folder, "migrations", "20260101000000_init"), { recursive: true });
          writeFileSync(join(checkout, folder, "migrations", "20260101000000_init", "migration.sql"), "");
        }
      }

      for (const db of ["shop", own]) {
        await sql(db, "CREATE TABLE _prisma_migrations (migration_name text, finished_at timestamptz)");
        await sql(db, "INSERT INTO _prisma_migrations VALUES ('20260101000000_init', now())");
      }

      const { code, err } = await inFeature(["promote", "--yes"], true);

      expect(code).toBe(2);
      expect(err).toContain("this repo has several migration folders, and a promote can check only one");
      expect(JSON.parse((await inFeature(["promote", "--yes", "--json"])).out)).toMatchObject({ code: "MIGRATIONS_UNCHECKED" });
      expect(err).toMatch(/ checked: +prisma\/migrations\n +not checked: +packages\/shop\/prisma\/migrations\n/);
      expect(await dbNames()).toEqual(["shop", own, "shop_snapshot"]);
      const status = await inFeature(["status"]);

      expect(status).toMatchObject({
        code: 0,
        out: expect.stringContaining("not checked here: the migrations in packages/shop/prisma/migrations."),
      });

      // The way that the refusal names.
      await sql(own, "INSERT INTO item VALUES (3)");
      const merged = await cli(["merge", "feature", "--worktree", project.repo], true);

      expect(merged.code, merged.err).toBe(0);
      expect(await items("shop")).toBe(3);

      // Without the other one a promote is as it was.
      for (const checkout of [project.repo, project.feature]) {
        rmSync(join(checkout, "packages"), { recursive: true });
      }

      expect(await inFeature(["promote", "--yes"], true)).toMatchObject({ code: 0 });
    }, 60_000);

    it("undoes the last one, and only that one", async () => {
      const undo = (...args: string[]): ReturnType<typeof cli> => cli(["promote", "--undo", "--worktree", project.repo, ...args], true);

      const comment = async (): Promise<string> =>
        String((await sql("postgres", "SELECT shobj_description(oid, 'pg_database') AS c FROM pg_database WHERE datname = 'shop'"))[0].c);

      expect(await undo()).toMatchObject({ code: 2, err: "error: there is no promote to undo in shop" });

      expect(await undo("feature")).toMatchObject({
        code: 2,
        err: "error: --undo is about the last promote, of whichever branch: leave feature out",
      });

      await sql(own, "INSERT INTO item VALUES (3)");
      const promoted = await inFeature(["promote"], true);

      expect(promoted.out).toMatch(
        /^promoted shop_dev_feature into shop\n {2}the old shop is kept as (\S+)\n {2}To go back to it: branchkit undo$/
      );

      const backup = (await dbNames()).find((name) => name.includes("_bak_"));

      expect((await cli(["tree", "--worktree", project.repo])).out).toMatch(/^Not listed: shop_snapshot and 1 more copy \(/m);

      // A backup that was made since is not what the base was before the promote.
      await sql("shop", "INSERT INTO item VALUES (4)");

      expect(await cli(["promote", "--undo", "--worktree", project.repo])).toMatchObject({
        code: 0,
        err: expect.stringContaining(`This REPLACES shop with ${backup}, which it was before the promote of ${own}`),
      });

      expect(await items("shop")).toBe(4);
      const undone = await undo();

      expect(undone.code, undone.err).toBe(0);
      const [, newer] = (await dbNames()).filter((name) => name.includes("_bak_"));

      expect(undone.out).toBe(
        `put ${backup} back as shop\n  what shop was until now is kept as ${newer}\n  In \`branchkit\` you can put that one back too, or drop it`
      );

      expect([await items("shop"), await items("shop_snapshot"), await items(newer)]).toEqual([2, 2, 4]);
      expect(await undo()).toMatchObject({ code: 2, err: `error: there is no promote to undo in shop: ${backup} was put back just now` });

      // The branch's rows count as its own again.
      expect(await cli(["merge", "feature", "--worktree", project.repo], true)).toMatchObject({ code: 0 });
      expect(await items("shop")).toBe(3);

      expect(await inFeature(["promote"], true)).toMatchObject({ code: 0 });
      const { oldBase, ...before } = JSON.parse(await comment()) as Record<string, string>;

      await sql("postgres", `COMMENT ON DATABASE shop IS '${JSON.stringify(before)}'`);
      expect(await undo("--json")).toMatchObject({ code: 2, out: expect.stringContaining('"NOTHING_TO_UNDO"') });
      expect((await undo()).err).toContain(`it is not on record what shop was before the promote of ${own}, just now: `);
      await sql("postgres", `COMMENT ON DATABASE shop IS '${JSON.stringify({ ...before, oldBase })}'`);
      await sql("postgres", `DROP DATABASE "${oldBase}"`);

      expect(await undo()).toMatchObject({
        code: 2,
        err: `error: ${oldBase}, which is shop from before the promote of ${own}, just now, is gone`,
      });
    }, 60_000);

    it("makes a base again when that is gone, and has nothing to compare or keep", async () => {
      await sql(own, "INSERT INTO item VALUES (3)");
      await sql("postgres", 'DROP DATABASE "shop"');
      const { code, err, out } = await inFeature(["promote"], true);

      expect(code, err).toBe(0);
      expect(err).toContain(`warning: could not compare ${own} with shop, so what is lost is not known:`);
      expect(out).toBe(`promoted ${own} into shop`);
      expect([await items("shop"), await items("shop_snapshot")]).toEqual([3, 3]);
      expect(await dbNames()).toEqual(["shop", own, "shop_snapshot"]);
    }, 60_000);
  });
});
