/**
 * What the commands say and do when something is off: an answer of no, a database that lacks what it should say about
 * itself, a base that is gone. Against a real Postgres of its own (testcontainers) and real git worktrees. Needs Docker and
 * pg_dump/pg_restore on PATH; skips (never fails) without them.
 */

import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";

import { createConnector } from "@branchkit/node/pg-client";
import { afterEach, describe, expect, it, vi } from "vitest";

import { useApps } from "../testing/apps";
import { useProject } from "../testing/project";
import { systemPgMajor } from "../testing/system-pg";

const machine = vi.hoisted(() => ({ refusesClients: false }));

vi.mock("../connections", async (original) => {
  const connections = await original<typeof import("../connections")>();

  return {
    ...connections,
    listBackends: async (...args: Parameters<typeof connections.listBackends>) => {
      if (machine.refusesClients) {
        throw new Error("permission denied");
      }

      return connections.listBackends(...args);
    },
  };
});

const major = systemPgMajor();
const suite = major === null ? describe.skip : describe;

suite("the commands when something is off", () => {
  const project = useProject(major as number);
  const { cli, dbNames, editMeta, git, ok, sql, uriFor } = project;
  const { app } = useApps(project);
  const own = "shop_dev_feature";
  const items = async (db: string): Promise<number> => Number((await sql(db, "SELECT count(*)::int AS count FROM item"))[0].count);

  /** The CLI in the worktree of `feature`. */
  const inFeature = (argv: string[], ...more: [answer?: boolean]): ReturnType<typeof cli> =>
    cli([...argv, "--worktree", project.feature], ...more);

  afterEach(() => {
    machine.refusesClients = false;
  });

  /** What a script gets from a command that fails in the checkout at `where`. */
  const codeOf = async (where: string, ...argv: string[]): Promise<unknown> => {
    const { code, out } = await cli([...argv.slice(0, 1), "--json", "--worktree", where, ...argv.slice(1)]);
    const said = JSON.parse(out) as { code?: string; refused?: boolean };

    return said.code === undefined ? said : `${said.code}, exit ${code}`;
  };

  it("gives a script the same code for the same problem", async () => {
    const { feature, hotfix, repo, tmp } = project;
    const uri = uriFor("shop");

    await sql("shop", "CREATE TABLE clicks (what text)");
    await ok("checkpoint", "save", "one", "--worktree", feature);

    const found = {
      "a branch without a database": await codeOf(repo, "merge", "hotfix"),
      "a checkpoint that is there": await codeOf(feature, "checkpoint", "save", "one"),
      "a checkpoint that is not there": await codeOf(feature, "checkpoint", "restore", "two", "--yes"),
      "a command that is not installed": await codeOf(feature, "run", "--", "no-such-program"),
      "a database that is not there": await codeOf(hotfix, "new", "--url", uriFor("shop_nosuch")),
      "a folder without a repo": await codeOf(tmp, "status"),
      "a merge that was never made": await codeOf(repo, "merge", "--undo", "--yes"),
      "a password for an issue": await codeOf(repo, "feedback", uri.replace(/:\/\/.*?@/, "://me:hunter2@")),
      "a question that nobody answers": await codeOf(feature, "rm"),
      "a server elsewhere": await codeOf(feature, "status", "--url", "postgresql://me@db.example.com/shop"),
      "a server that is not up": await codeOf(feature, "status", "--url", "postgresql://me@127.0.0.1:1/shop"),
      "a table that is not there": await codeOf(feature, "diff", "nosuch"),
      "a table without a key": await codeOf(feature, "diff", "clicks", "1"),
      "a worktree that has a database": await codeOf(feature, "use-base"),
      "a worktree where nobody chose": await codeOf(hotfix, "env"),
      "no database for the main branch": await codeOf(repo, "new"),
      "no setup": await codeOf(repo, "config", "set", "shared-ids", "on"),
      "no url": await codeOf(feature, "status", "--url", "shop"),
      "the database of a branch as the base": await codeOf(hotfix, "new", "--url", uriFor(own)),
    };

    expect(found).toEqual({
      "a branch without a database": "NO_DATABASE, exit 2",
      "a checkpoint that is not there": "NO_CHECKPOINT, exit 2",
      "a checkpoint that is there": "ALREADY_EXISTS, exit 2",
      "a command that is not installed": "NO_PROGRAM, exit 1",
      "a database that is not there": "NO_BASE, exit 1",
      "a folder without a repo": "NO_REPOSITORY, exit 2",
      "a merge that was never made": "NOTHING_TO_UNDO, exit 2",
      "a password for an issue": "SECRET_IN_TEXT, exit 2",
      "a question that nobody answers": "NEEDS_YES, exit 2",
      "a server elsewhere": "REMOTE_SERVER, exit 2",
      "a server that is not up": "UNREACHABLE_SERVER, exit 1",
      "a table that is not there": "NOT_FOUND, exit 2",
      "a table without a key": "NO_PRIMARY_KEY, exit 2",
      "a worktree that has a database": "HAS_OWN_DATABASE, exit 2",
      "a worktree where nobody chose": "UNDECIDED, exit 2",
      "no database for the main branch": "PRIMARY_CHECKOUT, exit 2",
      "no setup": "NO_SETUP, exit 2",
      "no url": "BAD_CONNECTION_STRING, exit 2",
      "the database of a branch as the base": "BAD_BASE, exit 2",
    });

    // An undo that has to put a row back that the base can't have any more.
    expect(await codeOf(repo, "merge", "feature", "--dry-run")).toBe("TABLES_DIFFER, exit 2");
    await sql("shop", "DROP TABLE clicks");
    await sql(own, "INSERT INTO item VALUES (100); DELETE FROM item WHERE id = 1");
    await ok("merge", "feature", "--yes", "--worktree", repo);
    await sql("shop", "ALTER TABLE item ADD CONSTRAINT no_first CHECK (id > 1)");
    expect(await codeOf(repo, "merge", "--undo", "--yes")).toBe("CHANGED_SINCE_MERGE, exit 2");
    await sql("shop", "ALTER TABLE item DROP CONSTRAINT no_first");
    await sql(own, "INSERT INTO item VALUES (101)");
    expect(await codeOf(repo, "merge", "feature", "--yes", "--plan", "12345678")).toBe("PLAN_CHANGED, exit 2");

    await ok("new", "--worktree", hotfix);
    expect(await codeOf(feature, "merge", "hotfix")).toBe("WRONG_CHECKOUT, exit 2");
    await ok("protect", "--worktree", feature);
    expect(await codeOf(feature, "rm", "--yes")).toBe("PROTECTED, exit 2");
    await sql("postgres", `DROP DATABASE ${own} WITH (FORCE)`);
    expect(await codeOf(feature, "promote", "--yes")).toBe("NO_DATABASE, exit 2");
    rmSync(join(repo, ".env"));
    expect(await codeOf(feature, "status")).toBe("NO_CONNECTION_STRING, exit 2");
    writeFileSync(join(repo, ".git", "branchkit.json"), "{");
    expect(await codeOf(feature, "status")).toBe("BAD_SETUP, exit 2");
  }, 120_000);

  it("gives a script a code for what the project's own file says", async () => {
    const { feature, hotfix, repo, tmp } = project;
    const write = (text: string): void => writeFileSync(join(repo, "branchkit.json"), text);
    const init = (...flags: string[]) => codeOf(repo, "init", "--no-snapshot", ...flags);
    const bare = join(tmp, "bare.git");

    git("init", "-q", "--bare", bare);
    expect(await codeOf(bare, "config", "share")).toBe("WRONG_CHECKOUT, exit 2");

    expect(await codeOf(repo, "config", "share")).toBe("NO_SETUP, exit 2");
    await ok("init", "--no-snapshot", "--worktree", repo);
    expect(await codeOf(repo, "config", "share")).toBe("NOTHING_TO_SHARE, exit 2");

    write("{");
    expect(await codeOf(feature, "status")).toBe("BAD_PROJECT_FILE, exit 2");
    write("[]");
    expect(await codeOf(feature, "status")).toBe("BAD_PROJECT_FILE, exit 2");
    write('{ "envFile": "../.env" }');
    expect(await codeOf(feature, "status")).toBe("BAD_PROJECT_FILE, exit 2");
    rmSync(join(repo, "branchkit.json"));
    symlinkSync(".env", join(repo, "branchkit.json"));
    expect(await codeOf(feature, "status")).toBe("BAD_PROJECT_FILE, exit 2");
    rmSync(join(repo, "branchkit.json"));

    write('{ "migrations": "db" }');
    expect(await codeOf(feature, "promote", "--yes")).toBe("BAD_PROJECT_FILE, exit 2");
    expect(await codeOf(repo, "merge", "feature", "--yes")).toBe("BAD_PROJECT_FILE, exit 2");

    write('{ "envKey": "DATABASE_URL", "merge": { "skip": ["audit"] } }');
    expect(await init("--env-key", "OTHER_URL")).toBe("SET_BY_PROJECT, exit 2");

    write('{ "envFile": ".git/config" }');
    expect(await init()).toBe("BAD_PROJECT_FILE, exit 2");
    expect(await codeOf(hotfix, "new")).toBe("BAD_ENV_FILE, exit 2");
    write('{ "envFile": "config.env" }');
    expect(await codeOf(hotfix, "new")).toBe("BAD_ENV_FILE, exit 2");
  }, 60_000);

  it("adds the version of Postgres to feedback, and nothing else of the project", async () => {
    const { out } = await ok("feedback", "it is slow", "--json", "--worktree", project.feature);

    expect(JSON.parse(out).body).toMatch(new RegExp(String.raw`^it is slow\n\n---\n- Branchkit dev\n- .+\n- .+\n- Postgres ${major}$`));
  });

  it("says that a database has no checkpoints", async () => {
    expect((await ok("checkpoint", "ls", "--worktree", project.feature)).out).toBe(`no checkpoints of ${own}`);
  });

  it("checkpoint restore and rm: ask nothing about one that is not there", async () => {
    for (const verb of ["restore", "rm"]) {
      expect(await inFeature(["checkpoint", verb, "nosuch"], true), verb).toEqual({
        code: 2,
        err: `error: "${own}" has no checkpoint "nosuch"`,
        out: "",
      });
    }
  }, 60_000);

  it("protect: nothing drops or replaces the database until unprotect", async () => {
    await ok("checkpoint", "save", "before", "--worktree", project.feature);

    // By the branch's name, from another checkout.
    expect((await ok("protect", "feature", "--worktree", project.repo)).out).toBe(
      `protected ${own}: nothing drops or replaces it until \`branchkit unprotect feature\``
    );

    for (const verb of ["ls", "status"]) {
      expect((await inFeature([verb])).out, verb).toContain(`${own} 🔒`);
    }

    const before = await dbNames();

    for (const argv of [["rm"], ["reset"], ["checkpoint", "restore", "before"]]) {
      expect(await inFeature([...argv, "--yes"]), argv.join(" ")).toMatchObject({
        code: 2,
        err: expect.stringContaining("it is protected — unprotect it first"),
      });
    }

    expect(await dbNames()).toEqual(before);
    expect(JSON.parse((await ok("unprotect", "--json", "--worktree", project.feature)).out)).toEqual({ database: own, pinned: false });
    await ok("rm", "--yes", "--worktree", project.feature);
    expect((await cli(["protect", "feature", "--worktree", project.repo])).err).toBe('error: branch "feature" has no database to protect');
  }, 60_000);

  it("describe: says what a branch is for, which `ls`, `status` and a search show", async () => {
    const { feature, repo } = project;

    expect((await ok("describe", "feature", "Add a sale", "--worktree", repo)).out).toBe(`described ${own} as "Add a sale"`);
    expect((await inFeature(["ls"])).out).toMatch(new RegExp(`${own} .*feature · Add a sale · `));
    expect((await inFeature(["status"])).out).toMatch(/About +Add a sale/);
    expect((await ok("ls", "SALE", "--worktree", repo)).out).toMatch(new RegExp(`\\n\\n● ${own} .*Add a sale.*$`));

    await ok("reset", "--yes", "--worktree", feature);
    const about = { number: null, source: "description", text: "Add a sale" };
    const found = JSON.parse((await ok("ls", "sale", "--json", "--worktree", repo)).out) as Record<string, unknown>;

    expect(found).toMatchObject({ databases: [{ about, found: [], name: own }], worktrees: [{ about, database: own }] });

    expect(await inFeature(["ls", "sale", "nosuch"])).toMatchObject({
      code: 0,
      out: expect.stringContaining('Nothing here has "sale nosuch" in its name, its description or its work.'),
    });

    const json = async (...argv: string[]): Promise<unknown> => JSON.parse((await inFeature([...argv, "--json"])).out);

    expect(await json("describe", "Tax")).toEqual({ database: own, description: "Tax" });
    expect(await json("describe", "")).toEqual({ database: own, description: null });
    expect((await inFeature(["describe", " "])).out).toBe(`${own} has no description any more`);
    expect(await json("new", "--about", "Add a sale")).toMatchObject({ created: false, description: "Add a sale" });
  }, 60_000);

  it("describe: the description stays through whatever else is done with the database, also when its branch gets another name", async () => {
    const { feature, repo } = project;
    const said = async (): Promise<unknown> => (JSON.parse((await inFeature(["status", "--json"])).out) as { about: unknown }).about;

    await ok("describe", "Add a sale", "--worktree", feature);

    const steps = [
      ["protect"],
      ["unprotect"],
      ["checkpoint", "save", "before"],
      ["checkpoint", "restore", "before", "--yes"],
      ["sync", "--yes"],
      ["merge", "--yes"],
      ["checkpoint", "rm", "before", "--yes"],
    ];

    for (const step of steps) {
      await ok(...step, "--worktree", feature);
      expect(await said(), step.join(" ")).toEqual({ number: null, source: "description", text: "Add a sale" });
    }

    git("-C", repo, "branch", "-m", "feature", "sales");
    await ok("new", "--worktree", feature);
    expect(await said()).toMatchObject({ text: "Add a sale" });
  }, 60_000);

  it("shows a title or commit with control characters as text, wherever it is", async () => {
    const { commit, feature } = project;
    const odd = "Show\u001B[2J a price";

    commit(feature, odd);
    commit(feature, "Round\u001B]0;x\u0007 it");

    for (const argv of [["ls"], ["status"], ["ls", "round"]]) {
      const { out } = await inFeature(argv);

      expect(out, argv.join(" ")).toContain(String.raw`Show\x1b[2J a price`);
      expect(out.includes("\u001B[2J") || out.includes("\u001B]"), argv.join(" ")).toBe(false);
    }

    expect((await inFeature(["ls", "round"])).out).toContain(String.raw`found in: Round\x1b]0;x\x07 it`);

    git(
      "-c",
      "user.name=t",
      "-c",
      "user.email=t@example.com",
      "merge",
      "-q",
      "--no-ff",
      "feature",
      "-m",
      `Merge pull request #12 from shop/feature\n\n${odd}`
    );

    expect((await inFeature(["status"])).out).toContain(String.raw`Show\x1b[2J a price`);
  }, 60_000);

  it("describe: refuses a text without quotes, a branch without a text, and the base", async () => {
    const said = async (...argv: string[]): Promise<string> => (await cli(["describe", ...argv, "--worktree", project.repo])).err;

    expect(await said("feature", "Add", "sale")).toContain("put the text in quotes");
    expect(await said("feature")).toContain('"feature" is a branch. To say what it is about: branchkit describe feature "<text>"');
    expect(await said("main", "Mine")).toContain("shop is the base: you can only describe the database of a branch");
    expect(await said("hotfix", "Mine")).toContain('branch "hotfix" has no database to describe');
    expect((await cli(["new", "--about", "x".repeat(201), "--worktree", project.hotfix])).err).toContain("this one has 201");
    expect(await dbNames()).not.toContain("shop_dev_hotfix");
  }, 60_000);

  it("ls <word>: finds a branch by a commit that its row does not show", async () => {
    const { commit, feature, repo } = project;

    for (const message of ["Show a price", "Round the tax"]) {
      commit(feature, message);
    }

    expect((await ok("ls", "round", "--worktree", repo)).out).toMatch(/feature · Show a price · .*\n {2}found in: Round the tax$/);
  }, 60_000);

  it("protect: refuses the base, and a branch without a database", async () => {
    const protect = async (...argv: string[]): Promise<string> => (await cli(["protect", ...argv, "--worktree", project.repo])).err;

    expect(await protect("main")).toBe("error: shop is the base: you can only protect the database of a branch");
    expect(await protect("hotfix")).toBe('error: branch "hotfix" has no database to protect. Branches that have one: feature');

    expect((await cli(["protect", "--worktree", project.hotfix])).err).toMatch(
      /has no database of its own to protect — `branchkit new` creates one$/
    );
  }, 60_000);

  it("says that `new` would change the choice for the base, where a database of its own is needed", async () => {
    const save = ["checkpoint", "save", "before", "--worktree", project.hotfix];

    expect((await cli(save)).err).toMatch(/has no database of its own to checkpoint — `branchkit new` creates one$/);
    await ok("use-base", "--worktree", project.hotfix);

    expect(await cli(save)).toMatchObject({
      code: 2,
      err: expect.stringMatching(/to checkpoint: it stays on the shared shop, as was chosen\. `branchkit new` would change that choice$/),
    });
  }, 60_000);

  it("changes nothing on a no", async () => {
    await ok("checkpoint", "save", "before", "--worktree", project.feature);
    await sql(own, "DELETE FROM item");
    const before = await dbNames();

    const asked: Array<[argv: string[], question: string]> = [
      [["checkpoint", "restore", "before"], `This ROLLS BACK database "${own}" to checkpoint "before"`],
      [["checkpoint", "rm", "before"], `This DROPS checkpoint "before" of "${own}".`],
      [["reset"], `This REPLACES database "${own}" with a fresh clone`],
      [["promote"], `This REPLACES shop with a copy of ${own}`],
      [["rm"], `This DROPS database "${own}" and its checkpoints.`],
    ];

    for (const [argv, question] of asked) {
      const { code, err, out } = await inFeature(argv);

      expect({ code, out }, argv.join(" ")).toEqual({ code: 0, out: "" });
      expect(err).toContain(question);
      expect(err.endsWith("\naborted")).toBe(true);
    }

    expect(await dbNames()).toEqual(before);
    expect([await items(own), await items("shop")]).toEqual([0, 2]);
  }, 60_000);

  it("says which rows are only in the database, before it asks whether they can go", async () => {
    const lost = (other: string, rows: string): string => `only in ${own}, compared with ${other}: ${rows}`;

    expect((await inFeature(["reset"])).err).not.toContain("only in");
    await ok("checkpoint", "save", "before", "--worktree", project.feature);
    await sql(own, "CREATE TABLE sale (id int PRIMARY KEY)");
    await sql(own, "INSERT INTO sale VALUES (1), (2)");

    expect((await inFeature(["checkpoint", "restore", "before"])).err).toContain(lost('checkpoint "before"', "2 new rows in sale"));
    expect((await cli(["rm", "feature", "--worktree", project.repo])).err).toContain(lost("shop", "2 new rows in sale"));

    // A migration that is still open holds its table: the question comes all the same.
    await createConnector(uriFor(own)).withClient(own, async (client) => {
      await client.query("BEGIN; ALTER TABLE sale ADD COLUMN price int");
      expect((await inFeature(["reset"])).err).toMatch(/warning: could not compare .* lock timeout/);
      await client.query("ROLLBACK");
    });

    const { code, err } = await inFeature(["reset"], true);

    expect(code).toBe(0);
    expect(err).toContain(lost("shop", "2 new rows in sale"));
    // Its own look at the rows is no app that has to be restarted.
    expect(err).not.toContain("closed");

    // With `--yes` nobody has to answer.
    await sql(own, "INSERT INTO item SELECT max(id) + 1 FROM item");
    expect((await ok("rm", "--yes", "--worktree", project.feature)).err).not.toContain("only in");
    expect(await dbNames()).not.toContain(own);
  }, 60_000);

  it("says how many connections it closed, as not every app connects again", async () => {
    const closed = (count: string, db: string): string =>
      `note: closed ${count} to ${db}: restart an app that does not connect again by itself`;

    const steps: Array<[argv: string[], db: string]> = [
      [["checkpoint", "save", "before", "--worktree", project.feature], own],
      [["checkpoint", "restore", "before", "--yes", "--worktree", project.feature], own],
      [["reset", "--yes", "--worktree", project.feature], own],
      [["new", "--from", "feature", "--worktree", project.hotfix], own],
    ];

    for (const [argv, db] of steps) {
      await app(project.feature, db);
      const { err, out } = await ok(...argv, "--json");

      expect(err, argv.join(" ")).toContain(closed("1 open connection", db));
      expect(JSON.parse(out)).toHaveProperty("database");
    }

    // That it can't be seen who is connected stops nothing.
    machine.refusesClients = true;
    expect((await ok("checkpoint", "save", "unseen", "--worktree", project.feature)).err).not.toContain("closed");
    machine.refusesClients = false;
    // Nobody was connected any more, and one to another database is not closed.
    await app(project.repo, "shop");

    for (const argv of [
      ["checkpoint", "save", "after"],
      ["reset", "--yes"],
    ]) {
      expect((await inFeature(argv)).err, argv.join(" ")).not.toContain("closed");
    }

    // Another command of Branchkit's is no app.
    await createConnector(uriFor("shop")).withClient(own, async () => {
      expect((await inFeature(["checkpoint", "save", "beside"])).err).not.toContain("closed");
    });

    await app(project.repo, "shop");
    expect((await inFeature(["promote", "--yes"])).err).toContain(closed("2 open connections", "shop"));
  }, 60_000);

  describe("a database that took the name of the one it asked about", () => {
    const checkpoint = `ckpt_${own}_before`;
    const told = (name: string): string => `error: ${name} was dropped or replaced meanwhile — nothing done`;

    /** Another one with the same name, that still belongs to the worktree. */
    const replace = async (name: string): Promise<void> => {
      const meta = JSON.stringify(await editMeta(name));

      await sql("postgres", `DROP DATABASE "${name}"`);
      await sql("postgres", `CREATE DATABASE "${name}" TEMPLATE shop`);
      await sql("postgres", `COMMENT ON DATABASE "${name}" IS '${meta}'`);
      await sql(name, "INSERT INTO item VALUES (7)");
    };

    /** Say yes to `argv`, but only after `meanwhile`. */
    const agree = (argv: string[], meanwhile: () => Promise<unknown>): ReturnType<typeof cli> =>
      cli([...argv, "--worktree", project.feature], true, {
        confirm: async () => {
          await meanwhile();

          return true;
        },
      });

    it.each([
      [["rm"], own],
      [["reset"], own],
      [["promote"], own],
      [["checkpoint", "restore", "before"], own],
      [["checkpoint", "restore", "before"], checkpoint],
      [["checkpoint", "rm", "before"], checkpoint],
    ])(
      "is left alone by %j when that is %s",
      async (argv, replaced) => {
        await ok("checkpoint", "save", "before", "--worktree", project.feature);
        const before = await dbNames();
        const { code, err, out } = await agree(argv, () => replace(replaced));

        expect({ code, out }).toEqual({ code: 2, out: "" });
        expect(err).toContain(told(replaced));
        expect(await dbNames()).toEqual(before);
        expect([await items(replaced), await items("shop")]).toEqual([3, 2]);
      },
      60_000
    );

    it("is left alone by rm too when there was none, only its checkpoints", async () => {
      await ok("checkpoint", "save", "before", "--worktree", project.feature);
      await sql("postgres", `DROP DATABASE "${own}"`);
      const { code, err } = await agree(["rm"], () => ok("new", "--worktree", project.feature));

      expect({ code, err }).toEqual({ code: 2, err: expect.stringContaining(told(own)) });
      expect(await dbNames()).toEqual([checkpoint, "shop", own, "shop_snapshot"]);
    }, 60_000);
  });

  it("shows what it knows of a database that does not say when it was made", async () => {
    await ok("checkpoint", "save", "before", "--worktree", project.feature);
    await editMeta(own, { clonedAt: undefined });
    await editMeta(`ckpt_${own}_before`, { clonedAt: undefined });

    expect((await inFeature(["checkpoint", "ls"])).out).toBe("NAME    SAVED\nbefore  -");
    const status = (await inFeature(["status"])).out;

    expect(status).toMatch(/Copied from +shop\n/);
    expect(status).toMatch(/Checkpoints +before\n/);
    expect((await inFeature(["new"])).out).toMatch(new RegExp(`^${own} is already there\\n`));
  }, 60_000);

  it("in a git hook acts on the worktree it is told, and leaves git's own settings to what `run` starts", async () => {
    await ok("new", "--worktree", project.hotfix);
    const gitDir = git("-C", project.feature, "rev-parse", "--absolute-git-dir").trim();
    const sub = join(project.feature, "sub");

    mkdirSync(sub);
    vi.stubEnv("GIT_DIR", gitDir);
    vi.stubEnv("GIT_INDEX_FILE", join(gitDir, "index"));
    vi.stubEnv("GIT_PREFIX", "");

    try {
      const file = join(project.tmp, "seen");

      await ok("--worktree", sub, "run", "--", "sh", "-c", `echo "$GIT_DIR $PGDATABASE" > ${file}`);
      expect(readFileSync(file, "utf8")).toBe(`${gitDir} ${own}\n`);
      expect((await ok("rm", "--yes", "--worktree", project.hotfix)).out).toContain("dropped shop_dev_hotfix");
      await ok("rm", "--yes", "--worktree", sub);
      await ok("new", "--worktree", sub);
    } finally {
      vi.unstubAllEnvs();
    }

    expect(await dbNames()).toContain(own);
    expect(await dbNames()).not.toContain("shop_dev_hotfix");
    expect(readFileSync(join(project.feature, ".env"), "utf8")).toContain(own);
    expect(existsSync(join(sub, ".env"))).toBe(false);
  }, 60_000);

  it("lists the worktrees while no branch has a database", async () => {
    const detached = join(project.tmp, "detached");

    git("worktree", "add", "-q", "--detach", detached);
    await ok("rm", "--yes", "--worktree", project.feature);
    await ok("use-base", "--worktree", project.hotfix);
    const { out } = await ok("ls", "--worktree", project.repo);

    expect(out.split("\n").slice(2)).toEqual([
      expect.stringMatching(/^● shop .* main · .*← here$/),
      expect.stringMatching(/^├─ ○ \(detached\) +- {2}not chosen yet · .*detached$/),
      expect.stringMatching(/^├─ ○ feature +- {2}not chosen yet · .*feature$/),
      expect.stringMatching(/^└─ ○ hotfix +- {2}uses shop · .*hotfix$/),
      "",
      expect.stringMatching(/^Not listed: shop_snapshot \(.*\), which Branchkit needs/),
      "",
      "No branch has a database of its own yet: `branchkit new` on one makes it.",
    ]);
  }, 60_000);

  it("ls: tells a backup of the base from a branch's database", async () => {
    // With this base, the names of its backups start as those of its branches do.
    await sql("postgres", 'CREATE DATABASE "store_dev" TEMPLATE shop');
    const backup = "store_dev_bak_20261224201055";

    await sql("postgres", `CREATE DATABASE "${backup}" TEMPLATE shop`);
    const detached = join(project.tmp, "loose");

    git("worktree", "add", "-q", "--detach", detached);
    const on = ["--worktree", detached, "--url", uriFor("store_dev")];

    await ok("new", ...on);
    const { databases } = JSON.parse((await ok("ls", "--json", ...on)).out) as { databases: Array<{ role: string }> };

    expect(databases.filter(({ role }) => role === "branch" || role === "backup")).toEqual([
      expect.objectContaining({ name: backup, role: "backup" }),
      expect.objectContaining({ branch: null, current: true, name: "store_dev_wt_loose", role: "branch" }),
    ]);

    expect((await ok("ls", ...on)).out).toMatch(new RegExp(`${backup} .*backup`));
  }, 60_000);

  it("new: takes a fork or a fresh snapshot, not both", async () => {
    const { code, err } = await cli(["new", "--from", "feature", "--fresh", "--worktree", project.hotfix]);

    expect({ code, err }).toEqual({ code: 2, err: expect.stringContaining("pass one or the other") });
    await sql("shop", "INSERT INTO item VALUES (3)");
    const fresh = await ok("new", "--fresh", "--worktree", project.hotfix);

    expect(fresh.err).toContain("snapshot");
    expect(await items("shop_dev_hotfix")).toBe(3);
  }, 60_000);

  it("new and reset: warn while git would take the connection string into a commit", async () => {
    const { hotfix, repo } = project;

    // The second rule names a folder that the worktree is in, not one inside it.
    writeFileSync(join(hotfix, ".gitignore"), `${basename(dirname(hotfix))}/\n`);
    const warning = "warning: git does not ignore .env.local, which has the connection string: add it to .gitignore before you commit";
    const made = await ok("new", "--json", "--worktree", hotfix);

    expect(made.err).toContain(warning);
    expect(JSON.parse(made.out)).toMatchObject({ created: true, envFile: join(hotfix, ".env.local") });
    expect((await ok("reset", "--yes", "--worktree", hotfix)).err).toContain(warning);

    // `/.env.local` is what `init` writes.
    for (const rule of [".env*", "/.env.local"]) {
      writeFileSync(join(hotfix, ".gitignore"), `${rule}\n`);
      expect((await ok("new", "--worktree", hotfix)).err).not.toContain("git does not ignore");
    }

    // Through a link, the password ends up in the file that it leads to.
    renameSync(join(hotfix, ".env.local"), join(hotfix, "shared.txt"));
    symlinkSync("shared.txt", join(hotfix, ".env.local"));
    expect((await ok("new", "--worktree", hotfix)).err).toContain("warning: git does not ignore shared.txt, which");
    writeFileSync(join(hotfix, ".gitignore"), "/shared.txt\n");
    expect((await ok("new", "--worktree", hotfix)).err).not.toContain("git does not ignore");
    rmSync(join(hotfix, ".env.local"));
    rmSync(join(hotfix, "shared.txt"));

    git("switch", "-q", "-c", "prices");
    writeFileSync(join(repo, ".gitignore"), "");
    expect((await ok("new", "--worktree", repo)).err).toContain("warning: git does not ignore .env, which has");
  }, 60_000);

  it("use-base: remembers it for a branch in the primary checkout, and has nothing to remember on the main one", async () => {
    const at = ["--worktree", project.repo];

    expect((await ok("use-base", ...at)).out).toBe(
      "this checkout uses the base database shop. Nothing is remembered: every branch here uses it, until `branchkit new` gives one a database of its own"
    );

    git("switch", "-q", "-c", "prices");
    const ran = async (): Promise<string> => (await ok("run", ...at, "--", "true")).err;

    const warning =
      "warning: prices has no database of its own, so it works on the base database shop. `branchkit new` gives it one, `branchkit use-base` keeps it on the base without this warning";

    expect(await ran()).toBe(warning);
    expect((await ok("use-base", ...at)).out).toBe("prices stays on the base database shop — `branchkit new` gives it its own database");
    expect(await ran()).toBe("");

    await ok("new", ...at);
    expect(await ran()).toMatch(/^true runs on shop_dev_prices/);
    // A choice from before that database does not come back.
    await ok("rm", "--yes", ...at);
    expect(await ran()).toBe(warning);
    await ok("new", ...at);
    expect((await cli(["use-base", ...at])).err).toContain("has its own database, shop_dev_prices");
  }, 60_000);

  it.each(["new", "use-base"])(
    "%s: says how to keep the tests of a Rails project off the database",
    async (verb) => {
      const { hotfix } = project;

      mkdirSync(join(hotfix, "config"));
      writeFileSync(join(hotfix, "config", "database.yml"), "test:\n  database: shop_test\n");
      expect((await ok(verb, "--worktree", hotfix)).err).toContain("note: Rails uses DATABASE_URL for your tests too");
    },
    60_000
  );

  it.each(["new", "use-base"])(
    "%s: keeps a --url that nothing else here says",
    async (verb) => {
      const { hotfix, repo } = project;
      const saved = join(repo, ".git", "branchkit.json");
      const at = ["--worktree", hotfix];

      await ok(verb, "--url", uriFor("shop"), ...at);
      // The env file of the primary checkout does.
      expect(existsSync(saved)).toBe(false);
      rmSync(join(repo, ".env"));
      expect((await cli(["status", ...at])).err).toContain("no connection string found");
      const { err } = await ok(verb, "--url", uriFor("shop"), ...at);

      expect(err).toContain(
        `note: saved the setup in ${saved}: no DATABASE_URL in the env files here leads to it, and without that the next command could not find shop`
      );

      expect((await ok("status", ...at)).out).toContain(
        verb === "new" ? "own database: shop_dev_hotfix" : "uses the shared database: shop"
      );

      expect((await ok(verb, "--url", uriFor("shop"), ...at)).err).not.toContain("saved the setup");
    },
    60_000
  );

  it("rm: takes the checkpoints of a database that something else dropped", async () => {
    await ok("checkpoint", "save", "before", "--worktree", project.feature);
    await sql("postgres", `DROP DATABASE "${own}"`);
    expect((await inFeature(["rm"], true)).out).toBe(`dropped the checkpoints of ${own}, which was already gone`);
    expect(await dbNames()).toEqual(["shop", "shop_snapshot"]);
  }, 60_000);

  it("rm: says which env files still lead to the database that is gone", async () => {
    const { feature, repo } = project;

    for (const file of [".env", ".env.local"]) {
      writeFileSync(join(feature, file), `DATABASE_URL=${uriFor("shop")}\n`);
    }

    await inFeature(["new"]);
    const { err, out } = await ok("rm", "--yes", "--json", "--worktree", feature);

    expect(err).toContain(
      `warning: DATABASE_URL in .env and DATABASE_URL in .env.local lead to ${own}, which is gone. \`branchkit use-base\` points this worktree to shop, \`branchkit new\` makes a new copy`
    );

    expect(JSON.parse(out)).toEqual({ checkpoints: [], database: own, dropped: true });
    await ok("use-base", "--worktree", feature);
    expect(readFileSync(join(feature, ".env"), "utf8")).toBe(`DATABASE_URL=${uriFor("shop")}\n`);
    expect(readFileSync(join(feature, ".env.local"), "utf8")).not.toContain(own);

    git("switch", "-q", "-c", "prices");
    await ok("new", "--worktree", repo);
    expect((await ok("rm", "--yes", "--worktree", repo)).err).not.toContain("which is gone");
  }, 60_000);

  it("status and run: warn of an env file on the base that `new` can still change, and not of one that git tracks", async () => {
    const { feature } = project;
    const toBase = `DATABASE_URL=${uriFor("shop")}\n`;

    const warned = async (): Promise<boolean[]> => {
      const [status, run] = [await inFeature(["status"]), await cli(["run", "--worktree", feature, "--", "true"])];

      return [status.out, run.err].map((text) => text.includes("DATABASE_URL in .env leads to the shared shop"));
    };

    expect(await warned()).toEqual([false, false]);
    // Copied from the example, as many a README says.
    writeFileSync(join(feature, ".env"), toBase);
    expect(await warned()).toEqual([true, true]);
    await inFeature(["new"]);
    expect(await warned()).toEqual([false, false]);
    expect(readFileSync(join(feature, ".env"), "utf8")).toContain(own);

    writeFileSync(join(feature, ".env"), toBase);
    git("-C", feature, "add", "-f", ".env");
    expect((await inFeature(["new"])).err).toContain("note: DATABASE_URL in .env was left alone (.env is tracked by git");
    expect(await warned()).toEqual([false, false]);
  }, 60_000);

  it("tree: says what a worktree on the shared database can do", async () => {
    await ok("use-base", "--worktree", project.hotfix);

    expect((await cli(["tree", "--worktree", project.hotfix])).out).toContain(
      "This worktree uses the shared shop. `branchkit new` gives it a database of its own."
    );

    await sql("postgres", `DROP DATABASE "${own}"`);
    expect((await inFeature(["tree"])).out).toContain("This worktree has no database of its own — `branchkit new` creates one");
  }, 60_000);

  it("status: shows the rest when it can't be told which apps there are", async () => {
    machine.refusesClients = true;
    const { code, out } = await inFeature(["status"]);

    expect({ code, out }).toEqual({ code: 0, out: expect.stringMatching(new RegExp(`own database: ${own}\\n[^]*App +not known`)) });
    expect(JSON.parse((await inFeature(["status", "--json"])).out)).toMatchObject({ apps: null, database: own });
  }, 60_000);

  it("compares no migrations with a base that is gone", async () => {
    mkdirSync(join(project.repo, "prisma", "migrations", "20260101000000_init"), { recursive: true });
    writeFileSync(join(project.repo, "prisma", "migrations", "20260101000000_init", "migration.sql"), "");
    const snapshot = { role: "snapshot", snapshotDrift: { ahead: 0, behind: 0 } };

    expect(JSON.parse((await ok("tree", "--json", "--worktree", project.repo)).out)).toMatchObject({
      databases: [{}, snapshot, {}],
    });

    await sql("postgres", 'DROP DATABASE "shop"');
    const { databases } = JSON.parse((await ok("tree", "--json", "--worktree", project.repo)).out) as { databases: object[] };

    expect(databases).toContainEqual(expect.objectContaining({ migrations: null, role: "snapshot", snapshotDrift: null }));
  }, 60_000);
});
