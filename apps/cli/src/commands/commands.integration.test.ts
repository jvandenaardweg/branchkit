/**
 * What the commands say and do when something is off: an answer of no, a database that lacks what it should say about
 * itself, a base that is gone. Against a real Postgres of its own (testcontainers) and real git worktrees. Needs Docker and
 * pg_dump/pg_restore on PATH; skips (never fails) without them.
 */
import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { appendFileSync, cpSync, existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { createConnector } from "@branchkit/node/pg-client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { runTag } from "../connections";
import { programsIn } from "../testing/on-path";
import { useProject } from "../testing/project";
import { systemPgMajor, toolsCanBeMissing } from "../testing/system-pg";

const machine = vi.hoisted(() => ({ hasTools: true, hidesClients: false, refusesClients: false }));
vi.mock("node:fs", async (original) => {
  const { withoutInstalls } = await import("../testing/on-path");
  return withoutInstalls(await original(), () => !machine.hasTools);
});
/** A server in a container can see the clients of this machine come from another port than they have here. */
vi.mock("../connections", async (original) => {
  const connections = await original<typeof import("../connections")>();
  return {
    ...connections,
    listBackends: async (...args: Parameters<typeof connections.listBackends>) => {
      if (machine.refusesClients) {
        throw new Error("permission denied");
      }
      return (await connections.listBackends(...args)).map((backend) => (machine.hidesClients ? { ...backend, port: 1 } : backend));
    },
  };
});

const major = systemPgMajor();
const suite = major === null ? describe.skip : describe;

suite("the commands when something is off", () => {
  const project = useProject(major as number);
  const { cli, dbNames, editMeta, git, ok, sql, uriFor } = project;
  const own = "shop_dev_feature";
  const items = async (db: string): Promise<number> => Number((await sql(db, "SELECT count(*)::int AS count FROM item"))[0].count);
  /** The CLI in the worktree of `feature`. */
  const inFeature = (argv: string[], ...more: [answer?: boolean]): ReturnType<typeof cli> =>
    cli([...argv, "--worktree", project.feature], ...more);

  const started: ChildProcess[] = [];
  /** An app in `cwd` that has `db` open. */
  async function app(cwd: string, db: string): Promise<void> {
    const script = `const { Client } = require("pg"); const c = new Client({ connectionString: process.env.DATABASE_URL }); c.on("error", () => {}); c.connect().then(() => console.log("up"));`;
    const child = spawn(process.execPath, ["-e", script], {
      cwd,
      env: { ...process.env, DATABASE_URL: uriFor(db), NODE_PATH: join(import.meta.dirname, "..", "..", "node_modules") },
      stdio: ["ignore", "pipe", "inherit"],
    });
    started.push(child);
    await once(child.stdout as NodeJS.ReadableStream, "data");
  }
  afterEach(async () => {
    machine.hasTools = true;
    machine.hidesClients = false;
    machine.refusesClients = false;
    // One whose connection was closed has ended by itself.
    for (const child of started.splice(0).filter(({ exitCode }) => exitCode === null)) {
      child.kill();
      await once(child, "close");
    }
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
      "a merge into itself": await codeOf(feature, "merge", "feature"),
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
      "no setup": await codeOf(repo, "config", "--shared-ids", "on"),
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
      "a merge into itself": "WRONG_CHECKOUT, exit 2",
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
    expect(await codeOf(bare, "config", "--share")).toBe("WRONG_CHECKOUT, exit 2");

    expect(await codeOf(repo, "config", "--share")).toBe("NO_SETUP, exit 2");
    await ok("init", "--no-snapshot", "--worktree", repo);
    expect(await codeOf(repo, "config", "--share")).toBe("NOTHING_TO_SHARE, exit 2");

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
    expect(await codeOf(repo, "config", "--forget", "audit")).toBe("SET_BY_PROJECT, exit 2");
    expect(await codeOf(repo, "config", "--forget", "orders")).toBe("NOT_FOUND, exit 2");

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
      `protected ${own}: nothing drops or replaces it until \`branchkit unprotect\``
    );
    for (const verb of ["ls", "status", "tree"]) {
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

  it("protect: refuses the base, and a branch without a database", async () => {
    const protect = async (...argv: string[]): Promise<string> => (await cli(["protect", ...argv, "--worktree", project.repo])).err;
    expect(await protect("main")).toBe("error: shop is the base: only the database of a branch can be protected");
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
    expect(readFileSync(join(project.feature, ".env.local"), "utf8")).toContain(own);
    expect(existsSync(join(sub, ".env.local"))).toBe(false);
  }, 60_000);

  it("lists the worktrees while no branch has a database", async () => {
    const detached = join(project.tmp, "detached");
    git("worktree", "add", "-q", "--detach", detached);
    await ok("rm", "--yes", "--worktree", project.feature);
    await ok("use-base", "--worktree", project.hotfix);
    expect((await inFeature(["ls"])).out.split("\n")).toEqual([
      "no branch databases yet — run `branchkit new` on a branch",
      "",
      "Worktrees without a database of their own (on shop):",
      expect.stringMatching(/^ {2}\(detached\) +not chosen yet +.*detached$/),
      expect.stringMatching(/^ {2}feature +not chosen yet +.*feature$/),
      expect.stringMatching(/^ {2}hotfix +uses base +.*hotfix$/),
    ]);
  }, 60_000);

  it("ls: names a worktree on no branch as that, and lists no backup of the base as a branch's", async () => {
    // With this base, the names of its backups start as those of its branches do.
    await sql("postgres", 'CREATE DATABASE "store_dev" TEMPLATE shop');
    const backup = "store_dev_bak_20261224201055";
    await sql("postgres", `CREATE DATABASE "${backup}" TEMPLATE shop`);
    const detached = join(project.tmp, "loose");
    git("worktree", "add", "-q", "--detach", detached);
    const on = ["--worktree", detached, "--url", uriFor("store_dev")];
    await ok("new", ...on);
    const { out } = await ok("ls", ...on);
    expect(out).toMatch(/^\* store_dev_wt_loose +\(detached\) /m);
    expect(out).not.toContain(backup);
    expect(JSON.parse((await ok("ls", "--json", ...on)).out).databases).toEqual([
      expect.objectContaining({ branch: null, current: true, name: "store_dev_wt_loose" }),
    ]);
    // It is in the list with the others.
    expect((await ok("tree", ...on)).out).toMatch(new RegExp(`${backup} .*backup`));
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
    writeFileSync(join(hotfix, ".gitignore"), ".env\n");
    const warning = "warning: git does not ignore .env.local, which has the connection string: add it to .gitignore before you commit";
    const made = await ok("new", "--json", "--worktree", hotfix);
    expect(made.err).toContain(warning);
    expect(JSON.parse(made.out)).toMatchObject({ created: true, envFile: join(hotfix, ".env.local") });
    expect((await ok("reset", "--yes", "--worktree", hotfix)).err).toContain(warning);
    writeFileSync(join(hotfix, ".gitignore"), ".env*\n");
    expect((await ok("new", "--worktree", hotfix)).err).not.toContain("git does not ignore");

    git("switch", "-q", "-c", "prices");
    writeFileSync(join(repo, ".gitignore"), "");
    expect((await ok("new", "--worktree", repo)).err).toContain("warning: git does not ignore .env, which has");
  }, 60_000);

  it("use-base: says in the primary checkout that there is nothing to remember, as a branch is on the base there", async () => {
    git("switch", "-q", "-c", "prices");
    const at = ["--worktree", project.repo];
    expect((await ok("use-base", ...at)).out).toBe(
      "this checkout uses the base database shop. Nothing is remembered: every branch here uses it, until `branchkit new` gives one a database of its own"
    );
    await ok("new", ...at);
    expect((await cli(["use-base", ...at])).err).toContain("has its own database, shop_dev_prices");
  }, 60_000);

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
        `note: saved the setup in ${saved}: no env file here has a DATABASE_URL, and without that the next command could not find shop`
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
    writeFileSync(join(feature, ".env"), `DATABASE_URL=${uriFor("shop")}\n`);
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

  describe("diff", () => {
    it("says that the base can have changed too, and what shows the changes of the branch alone", async () => {
      expect((await ok("diff", "--worktree", project.feature)).err).not.toContain("note:");
      await sql("shop", "INSERT INTO item VALUES (3)");
      const both = "note: shop can have changed too since feature began, so not every difference is a change of feature";
      const { err, out } = await ok("diff", "--json", "--worktree", project.feature);
      expect(JSON.parse(out)).toMatchObject({ data: { totals: { removedRows: 1 } } });
      expect(err).toContain(`${both}. What feature changed itself: \`branchkit merge feature --dry-run --worktree ${project.repo}\``);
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
      // and one with other migrations.
      for (const checkout of [project.repo, project.feature]) {
        mkdirSync(join(checkout, "prisma", "migrations", "20260101000000_init"), { recursive: true });
        writeFileSync(join(checkout, "prisma", "migrations", "20260101000000_init", "migration.sql"), "");
      }
      for (const db of ["shop", own]) {
        await sql(db, "CREATE TABLE _prisma_migrations (migration_name text, finished_at timestamptz)");
      }
      await sql(own, "INSERT INTO _prisma_migrations VALUES ('20260101000000_init', now())");
      expect((await ok("diff", "--worktree", project.feature)).err.split("\n").at(-1)).toBe(both);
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

  it("env and check know a database of the user that is named like a branch's", async () => {
    await sql("postgres", 'CREATE DATABASE "shop_dev_test"');
    appendFileSync(join(project.feature, ".env.local"), `TEST_DATABASE_URL=${uriFor("shop_dev_test")}\n`);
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
      rmSync(join(project.feature, ".env.local"));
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
      appendFileSync(join(project.feature, ".env.local"), `DIRECT_URL=${uriFor(own)}\n`);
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
      // The primary checkout works on the base already.
      const inPrimary = await cli(["new", "--worktree", project.repo]);
      expect(inPrimary).toMatchObject({ code: 2, err: expect.stringContaining(refusal) });
      expect(inPrimary.err).not.toContain("use-base");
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
        "Only the last merge of a branch can be undone, until a migration changes the tables or its database is gone.\nA merge from before one that can't be undone, can't be either.";
      const undo = async (...argv: string[]): Promise<Record<string, unknown>> => {
        const { code, out } = await merge(project.repo, ["--undo", ...argv, "--yes", "--json"]);
        return { code, json: JSON.parse(out) };
      };
      expect(await merge(project.repo, ["--list"])).toEqual({ code: 0, err: "", out: `no merge can be undone\n\n${limit}` });
      expect(JSON.parse((await merge(project.repo, ["--list", "--json"])).out)).toEqual({ merges: [] });

      const other = "shop_dev_hotfix";
      await ok("new", "--worktree", project.hotfix);
      await sql(own, "INSERT INTO item VALUES (3), (4); DELETE FROM item WHERE id = 1");
      await sql(other, "INSERT INTO item VALUES (5)");
      await ok("merge", "feature", "--yes", "--worktree", project.repo);
      await ok("merge", "hotfix", "--yes", "--worktree", project.repo);
      expect((await merge(project.hotfix, ["--list"])).out.split("\n")).toEqual([
        "  MERGED    FROM              INTO  ROWS",
        `  just now  ${other}   shop  1 new`,
        `  just now  ${own}  shop  2 new · 1 deleted`,
        "",
        "To undo one: `branchkit merge --undo <from>` in the primary checkout, or `branchkit merge --undo` in the worktree it went into.",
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
      const already = `there is no merge of ${own} into shop that can be undone. Only the last merge of a branch can, where one that brought shop into the branch counts too. A migration that changes the tables ends that, and so does a later merge into shop that can't be undone itself`;
      const others = "\n`branchkit merge --list` shows those of other branches, which `--undo <branch>` takes back";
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
        "--list shows every merge that can be undone: leave feature, --undo, --skip out"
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
          await ok("config", "--shared-ids", shared, "--worktree", project.repo);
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
          expect(await withPlan(now, ...take)).toMatchObject({ code: 0 });
        }, 60_000);

        it("stops for a new row that then stays behind, and that another one seems to point at", async () => {
          await sql(own, "INSERT INTO products (id, name, sku) VALUES (71, 'New', 'b'); INSERT INTO notes (product_id) VALUES (71)");
          await sql("shop", OTHER.replace("'a'", "'b'"));
          const plan = await planOf();
          const stopped = await withPlan(plan, ...take);
          expect(stopped).toMatchObject({ code: 2, err: expect.stringContaining(`--take brings up what plan ${plan} did not show`) });
          expect(stopped.err).toMatch(/notes\.product_id/);
          expect((await withPlan(await planOf(...take), ...take)).code).toBe(0);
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
            error: expect.stringContaining(` Pass --yes --plan ${plan} once the user has agreed to this`),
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
      expect(lost.err).toContain(`first run \`branchkit merge shop --worktree ${feature}\`: it asks about each row`);
      expect(lost.err).toContain(`Then run \`branchkit merge ${own}\` here again`);
      const { code, out } = await merge(feature, ["shop"]);
      expect({ code, out }).toEqual({ code: 2, out: expect.stringContaining("--take item:100=branch") });
      await ok("merge", "shop", "--take", "item:100=branch", "--yes", "--worktree", feature);
      await ok("merge", own, "--yes", "--worktree", repo);
      expect(await sql("shop", "SELECT id FROM item WHERE id > 99 ORDER BY id")).toEqual([{ id: 100 }, { id: 200 }]);
      expect((await merge(repo, ["feature", "--dry-run"])).out).toBe(`nothing to merge: shop has what changed in ${own}`);

      await ok("promote", "--yes", "--worktree", hotfix);
      git("worktree", "remove", "--force", feature);
      expect((await merge(repo, ["feature", "--dry-run"])).err).toContain(
        "first run `branchkit merge shop` in a worktree of that branch: it asks"
      );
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
      expect(all).toMatchObject({ code: 0, out: expect.stringContaining(`1 conflict settled:\n  product ${String(id)}  the base wins`) });
      expect(await sql("shop", "SELECT id FROM product")).toEqual([{ id: inBase }]);
    }, 60_000);

    it("says that a row stays as it is in the branch when the base can't take its change, until that is dropped", async () => {
      await begin("CREATE TABLE product (id int PRIMARY KEY, slug text UNIQUE); INSERT INTO product VALUES (1, 'cup')");
      await sql(own, "UPDATE product SET slug = 'mug'");
      await sql("shop", "INSERT INTO product VALUES (2, 'mug')");
      expect((await merge(project.repo, ["feature", "--take", "base", "--yes"])).code).toBe(0);
      const { out } = await merge(project.repo, ["feature", "--dry-run"]);
      expect(out.split("\n")[0]).toBe(`nothing to merge: shop has what changed in ${own}, except for what stays behind`);
      expect(await ok("rm", "--worktree", project.feature, "--yes")).toMatchObject({
        err: expect.stringContaining(`warning: 1 row is only in ${own}: the last merge into shop left it behind`),
      });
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
      expect({ code, out }).toEqual({ code: 0, out: expect.stringContaining(warning) });
      const lines = err.split("\n");
      expect(lines).toContain(warning);
      expect(lines.indexOf(warning)).toBeLessThan(lines.indexOf("→ write to shop"));
    }, 60_000);

    it("takes another branch's changes through the base, and says how", async () => {
      await ok("new", "--worktree", project.hotfix);
      const { code, err } = await merge(project.hotfix, ["feature"]);
      expect(code).toBe(2);
      expect(err).toBe(
        `error: a branch gets another one's changes through shop: first \`branchkit merge feature --worktree ${project.repo}\`, then \`branchkit merge main\` here`
      );
    }, 60_000);

    it("names the databases where there is no branch to name", async () => {
      const detached = join(project.tmp, "detached");
      git("worktree", "add", "-q", "--detach", detached);
      await ok("new", "--worktree", detached);
      git("switch", "-q", "--detach");
      git("branch", "-m", "main", "trunk");
      const { code, err } = await merge(detached, []);
      expect(code).toBe(2);
      expect(err).toContain("`branchkit merge shop` brings those of shop into shop_dev_wt_detached");
      expect(err).toContain(`The other way round: \`branchkit merge shop_dev_wt_detached --worktree ${project.repo}\``);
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
      expect(err).toContain("this repo has several migration folders, and Branchkit can check only one");
      expect(JSON.parse((await inFeature(["promote", "--yes", "--json"])).out)).toMatchObject({ code: "MIGRATIONS_UNCHECKED" });
      expect(err).toMatch(/ checked: +prisma\/migrations\n +not checked: +packages\/shop\/prisma\/migrations\n/);
      expect(await dbNames()).toEqual(["shop", own, "shop_snapshot"]);
      const status = await inFeature(["status"]);
      expect(status).toMatchObject({
        code: 0,
        out: expect.stringContaining("not checked: the migrations in packages/shop/prisma/migrations."),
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
