/**
 * End-to-end: the real `runCli()` against a real Postgres (testcontainers), real git
 * worktrees in a tmp dir, and the machine's own pg_dump/pg_restore — the standalone
 * CLI's whole premise. The tests run in order and build on each other's state.
 *
 * Needs Docker and pg_dump/pg_restore on PATH; skips (never fails) without them.
 */
import { type ChildProcess, execFileSync, spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";

import { RefusalError } from "@branchkit/core/errors";
import { defaultNamingForBase, findOrphanDbNames } from "@branchkit/core/worktree-naming";
import { clearGitCaches } from "@branchkit/node/git";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { AGENT_NOTE, allowCommands, commandsAllowed } from "./agents";
import { buildContext, type CliContext } from "./context";
import type { Io } from "./io";
import type { TreeDb } from "./project-tree";
import { readSettings, writeSettings } from "./settings";
import { installSkill, skillInstalled } from "./skill";
import type { Key, Terminal } from "./terminal";
import { documented, runCli, seen as seenCommands } from "./testing/documented-cli";
import { clear, guided, key, type } from "./testing/guided";
import { PROGRAM } from "./testing/one-file";
import { useServer } from "./testing/server";
import { systemPgMajor } from "./testing/system-pg";
import { interact, runInteractive } from "./view/view";

// From source it is "dev", which no release is newer than.
vi.mock("./version", () => ({ VERSION: "0.2.0" }));

const major = systemPgMajor();
const suite = major === null ? describe.skip : describe;
/** Before 15, Postgres does not record the version of a collation. */
const itSince15 = it.skipIf((major ?? 0) < 15);

/** What starts the CLI as a process of its own: the built program, or this source. */
const CLI =
  PROGRAM === null ? [process.execPath, "--import", import.meta.resolve("tsx"), join(import.meta.dirname, "index.ts")] : [PROGRAM];
const OTHER_CLIENTS =
  "SELECT datname FROM pg_stat_activity WHERE backend_type = 'client backend' AND pid <> pg_backend_pid() AND datname LIKE 'e2e%'";
const NAMING = defaultNamingForBase("e2e_app");
const FEATURE_DB = `${NAMING.devDbPrefix}feature`;
const HOTFIX_DB = `${NAMING.devDbPrefix}hotfix`;
const CHECKPOINT_DB = `ckpt_${FEATURE_DB}_before`;

/** Whether a frame of the interactive view has a moving line. */
const isLoading = (frame: string | undefined): boolean => /[⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏] /u.test(frame ?? "");

suite("standalone CLI against a real Postgres", () => {
  const { sql, uriFor } = useServer(major as number);
  let tmp: string;
  let feature: string;
  let hotfix: string;

  const widgets = async (db: string): Promise<number> => Number((await sql(db, "SELECT count(*)::int AS c FROM widget"))[0].c);
  const dbNames = async (): Promise<string[]> =>
    (await sql("postgres", "SELECT datname FROM pg_database")).map((row) => String(row.datname));
  const comment = async (db: string): Promise<Record<string, string>> =>
    JSON.parse(
      String((await sql("postgres", `SELECT shobj_description(oid, 'pg_database') AS c FROM pg_database WHERE datname = '${db}'`))[0].c)
    ) as Record<string, string>;

  /** Run the CLI off a terminal: confirmation is impossible, exactly like a script or an agent. */
  async function cli(...argv: string[]): Promise<{ code: number; err: string[]; json: Record<string, unknown>; out: string[] }> {
    const out: string[] = [];
    const err: string[] = [];
    const io: Io = {
      color: false,
      confirm: () => Promise.reject(new RefusalError("pass --yes", { code: "NEEDS_YES" })),
      err: (line) => err.push(line),
      out: (line) => out.push(line),
    };
    clearGitCaches();
    const code = await runCli([...argv, "--json"], io);
    return { code, err, json: out.length === 1 ? (JSON.parse(out[0]) as Record<string, unknown>) : {}, out };
  }

  beforeAll(async () => {
    await sql("postgres", 'CREATE DATABASE "e2e_app"');
    // Another project's, with a name Branchkit can't work with: it must not get in the way of anything.
    await sql("postgres", 'CREATE DATABASE "other-app"');
    await sql("e2e_app", "CREATE TABLE widget (id int); INSERT INTO widget VALUES (1), (2), (3);");

    tmp = realpathSync(mkdtempSync(join(tmpdir(), "branchkit-cli-")));
    const repo = join(tmp, "repo");
    const git = (...args: string[]): string => execFileSync("git", ["-C", repo, ...args], { encoding: "utf8" });
    execFileSync("git", ["init", "-q", "-b", "main", repo]);
    writeFileSync(join(repo, ".env"), `DATABASE_URL=${uriFor("e2e_app")}\n`);
    writeFileSync(join(repo, "AGENTS.md"), `${AGENT_NOTE}\n`);
    writeFileSync(join(repo, ".gitignore"), ".env*\n");
    git("add", "-A");
    git("-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-q", "-m", "init");
    feature = join(tmp, "feature");
    hotfix = join(tmp, "hotfix");
    git("worktree", "add", "-q", "-b", "feature", feature);
    git("worktree", "add", "-q", "-b", "hotfix", hotfix);

    // The host's own DATABASE_URL must never leak in; PATH tools are linked under tmp, not ~/.cache.
    vi.stubEnv("DATABASE_URL", "");
    vi.stubEnv("BRANCHKIT_PG_DIR", "");
    vi.stubEnv("XDG_CACHE_HOME", join(tmp, "cache"));
    // Nor may the setup install a skill in the real home. Installed here, so only its own test is offered it.
    vi.stubEnv("HOME", join(tmp, "home"));
    vi.stubEnv("CODEX_HOME", "");
    installSkill();
    allowCommands();
  }, 180_000);

  afterAll(() => {
    vi.unstubAllEnvs();
    rmSync(tmp, { force: true, recursive: true });
  });

  it("refuses to provision in the primary checkout, which works on the base database", async () => {
    const result = await cli("new", "--worktree", join(tmp, "repo"));

    expect(result.code).toBe(2);
    expect(result.err.join("\n")).toContain("is the primary checkout");
    expect(await dbNames()).not.toContain(`${NAMING.devDbPrefix}main`);
    expect(existsSync(join(tmp, "repo", ".env.local"))).toBe(false);
  });

  it("refuses a remote host unless --allow-remote is passed", async () => {
    const result = await cli("ls", "--worktree", feature, "--url", "postgres://db.example.com:5432/e2e_app");

    expect(result.code).toBe(2);
    expect(result.err.join("\n")).toContain("remote host");
  });

  it("new: clones the base's data with zero config and writes the URL into .env.local", async () => {
    const result = await cli("new", "--worktree", feature);

    expect(result.code, result.err.join("\n")).toBe(0);
    expect(result.json).toMatchObject({ created: true, database: FEATURE_DB, envFile: join(feature, ".env.local") });
    expect(readFileSync(join(feature, ".env.local"), "utf8")).toContain(`DATABASE_URL=${uriFor(FEATURE_DB)}`);
    expect(await widgets(FEATURE_DB)).toBe(3);
  }, 60_000);

  it("new: run in a folder inside the worktree, writes the worktree's env file and no other", async () => {
    const inside = join(feature, "apps", "web");
    mkdirSync(inside, { recursive: true });
    const result = await cli("new", "--worktree", inside);

    expect(result.code, result.err.join("\n")).toBe(0);
    expect(result.json.envFile).toBe(join(feature, ".env.local"));
    expect(existsSync(join(inside, ".env.local"))).toBe(false);
    rmSync(join(feature, "apps"), { recursive: true });
  }, 60_000);

  it("new: run again, says the database was already there and creates nothing", async () => {
    const out: string[] = [];
    clearGitCaches();
    const code = await runCli(["new", "--worktree", feature], {
      color: false,
      confirm: () => Promise.resolve(false),
      err: () => undefined,
      out: (line) => out.push(line),
    });

    expect(code).toBe(0);
    expect(out.join("\n")).toMatch(
      new RegExp(`^${FEATURE_DB} is already there \\(created (just now|\\d+m ago)\\)\n  DATABASE_URL in .+\\.env\\.local points to it$`)
    );
    expect((await cli("new", "--worktree", feature)).json).toMatchObject({ created: false, database: FEATURE_DB });
    expect(await widgets(FEATURE_DB)).toBe(3);
  }, 60_000);

  it("checkpoint save: copies a database a client is connected to", async () => {
    await sql(FEATURE_DB, "INSERT INTO widget VALUES (4)");
    const devServer = new Client({ connectionString: uriFor(FEATURE_DB) });
    devServer.on("error", () => {
      // expected: the checkpoint disconnects the database's clients
    });
    await devServer.connect();

    const result = await cli("checkpoint", "save", "before", "--worktree", feature);
    await devServer.end().catch(() => undefined);

    expect(result.code, result.err.join("\n")).toBe(0);
    expect(result.json).toEqual({ checkpoint: "before", database: FEATURE_DB });
    expect(await widgets(CHECKPOINT_DB)).toBe(4);
  }, 60_000);

  it("a checkpoint is never mistaken for an orphaned worktree database", async () => {
    expect(findOrphanDbNames(await dbNames(), [], NAMING)).toEqual([FEATURE_DB]);
  });

  it("checkpoint restore: refuses without --yes off a terminal, then rolls back in place keeping provenance", async () => {
    await sql(FEATURE_DB, "DELETE FROM widget");

    const refused = await cli("checkpoint", "restore", "before", "--worktree", feature);
    expect(refused.code).toBe(2);
    expect(await widgets(FEATURE_DB)).toBe(0);

    const result = await cli("checkpoint", "restore", "before", "--yes", "--worktree", feature);
    expect(result.code, result.err.join("\n")).toBe(0);
    expect(await widgets(FEATURE_DB)).toBe(4);
    expect(await comment(FEATURE_DB)).toMatchObject({ clonedFrom: NAMING.snapshotDbName, restoredFrom: CHECKPOINT_DB });
  }, 60_000);

  /** The CLI as a process of its own, for what only shows there: a command's environment, output and exit code. */
  function spawnCli(cwd: string, args: string[], env: Record<string, string> = {}): { code: number; err: string; out: string } {
    const result = spawnSync(CLI[0], [...CLI.slice(1), ...args], {
      cwd,
      encoding: "utf8",
      env: { ...process.env, ...env },
    });
    return { code: result.status ?? -1, err: result.stderr, out: result.stdout };
  }

  it("new: several at once without a snapshot, even twice in one worktree, all get their data", async () => {
    await sql("postgres", 'CREATE DATABASE "e2e_race"');
    await sql("e2e_race", "CREATE TABLE widget (id int); INSERT INTO widget VALUES (1), (2), (3);");
    const branches = ["race-1", "race-2", "race-3", "race-4"];
    const paths = branches.map((branch) => join(tmp, branch));
    for (const [index, branch] of branches.entries()) {
      execFileSync("git", ["-C", join(tmp, "repo"), "worktree", "add", "-q", "-b", branch, paths[index]]);
    }
    const run = async (path: string): Promise<{ code: number; err: string }> => {
      const child = spawn(CLI[0], [...CLI.slice(1), "new", "--json", "--url", uriFor("e2e_race")], {
        cwd: path,
        stdio: ["ignore", "ignore", "pipe"],
      });
      let err = "";
      child.stderr.on("data", (chunk) => (err += String(chunk)));
      const [code] = (await once(child, "close")) as [number];
      return { code, err };
    };

    const results = await Promise.all([...paths, paths[0]].map(run));

    expect(
      results.map((result) => result.code),
      results.map((result) => result.err).join("\n")
    ).toEqual([0, 0, 0, 0, 0]);
    expect(results.filter((result) => result.err.includes("→ refresh "))).toHaveLength(1);
    for (const index of [1, 2, 3, 4]) {
      expect(await widgets(`e2e_race_dev_race_${index}`)).toBe(3);
    }
    for (const path of paths) {
      execFileSync("git", ["-C", join(tmp, "repo"), "worktree", "remove", "--force", path]);
    }
    for (const name of (await dbNames()).filter((db) => db.startsWith("e2e_race"))) {
      await sql("postgres", `DROP DATABASE "${name}" WITH (FORCE)`);
    }
  }, 90_000);

  const PRINT_ENV = "console.log(JSON.stringify([process.env.DATABASE_URL, process.env.DIRECT_URL, process.env.PGDATABASE]))";

  describe("settings beyond DATABASE_URL", () => {
    const repoFile = (...path: string[]): string => join(tmp, "repo", ...path);

    beforeAll(() => {
      mkdirSync(repoFile("packages", "db"), { recursive: true });
      mkdirSync(join(feature, "packages", "db"), { recursive: true });
      // A direct URL with parameters of its own, the same server by another name, a test database, a package.
      const direct = uriFor("e2e_app").replace("localhost", "127.0.0.1");
      writeFileSync(
        repoFile(".env"),
        `DATABASE_URL=${uriFor("e2e_app")}\nDIRECT_URL="${direct}?schema=public" # migrations\nTEST_URL=${uriFor("e2e_test")}\n`
      );
      writeFileSync(repoFile("packages", "db", ".env"), `PGDATABASE=e2e_app\n`);
      // What copying the ignored files into a worktree gives.
      writeFileSync(join(feature, ".env"), readFileSync(repoFile(".env")));
    });

    afterAll(() => {
      writeFileSync(repoFile(".env"), `DATABASE_URL=${uriFor("e2e_app")}\n`);
      rmSync(repoFile("packages"), { force: true, recursive: true });
      rmSync(join(feature, "packages"), { force: true, recursive: true });
      rmSync(join(feature, ".env"));
    });

    it("new: redirects every setting that leads to the base, and only those", async () => {
      const result = await cli("new", "--worktree", feature);

      expect(result.code, result.err.join("\n")).toBe(0);
      const env = readFileSync(join(feature, ".env"), "utf8");
      const direct = uriFor(FEATURE_DB).replace("localhost", "127.0.0.1");
      expect(env).toBe(
        `DATABASE_URL=${uriFor(FEATURE_DB)}\nDIRECT_URL="${direct}?schema=public" # migrations\nTEST_URL=${uriFor("e2e_test")}\n`
      );
      // Only the primary checkout has this one, as git ignores it.
      expect(readFileSync(join(feature, "packages", "db", ".env.local"), "utf8")).toBe(`PGDATABASE=${FEATURE_DB}\n`);
      expect(readFileSync(repoFile("packages", "db", ".env"), "utf8")).toBe("PGDATABASE=e2e_app\n");
      expect(result.json.left).toEqual([]);
    }, 60_000);

    it("run: gives the command every variable, overrides a leaked one, and passes its exit code on", () => {
      const inBranch = spawnCli(feature, ["run", "--", process.execPath, "-e", PRINT_ENV], { DATABASE_URL: uriFor("e2e_app") });
      expect(inBranch.code, inBranch.err).toBe(0);
      const [database, direct, name] = JSON.parse(inBranch.out) as string[];
      expect([database, name]).toEqual([uriFor(FEATURE_DB), FEATURE_DB]);
      expect(direct).toContain(`/${FEATURE_DB}?schema=public`);

      expect(spawnCli(feature, ["run", "--", process.execPath, "-e", "process.exit(7)"]).code).toBe(7);
      const missing = spawnCli(feature, ["run", "--", "no-such-command"]);
      expect([missing.code, missing.err]).toEqual([1, expect.stringContaining("command not found: no-such-command")]);
      expect(spawnCli(feature, ["run", "node", "-v"])).toMatchObject({ code: 2, err: expect.stringContaining("put -- before") });
    }, 60_000);

    it("run and env: lead there too what is given no URL, as psql and a driver without settings are", () => {
      const app = `const { Client } = require("pg"); const c = new Client(); c.connect().then(() => c.query("SELECT current_database()")).then(({ rows }) => { console.log(rows[0].current_database); return c.end(); });`;
      const modules = { NODE_PATH: join(import.meta.dirname, "..", "node_modules") };
      const run = spawnCli(feature, ["run", "--", process.execPath, "-e", app], modules);
      expect([run.code, run.out.trim()], run.err).toEqual([0, FEATURE_DB]);
      expect(run.err).toContain(`runs on ${FEATURE_DB} (DATABASE_URL, DIRECT_URL, PGDATABASE)\n`);

      const shell = spawnSync("sh", ["-c", `${spawnCli(feature, ["env"]).out}\n"$NODE" -e "$APP"`], {
        encoding: "utf8",
        env: { ...process.env, ...modules, APP: app, NODE: process.execPath },
      });
      expect(shell.stdout.trim(), shell.stderr).toBe(FEATURE_DB);

      // One that is psql gets there whatever the shell has: libpq goes by a service or an address before anything else.
      const psql = join(tmp, "psql");
      writeFileSync(psql, `#!/bin/sh\necho "$PGHOST/$PGDATABASE/$PGSERVICE$PGHOSTADDR"\n`, { mode: 0o755 });
      const elsewhere = { PGDATABASE: "other", PGHOST: "example.com", PGHOSTADDR: "10.0.0.1", PGSERVICE: "other" };
      expect(spawnCli(feature, ["run", "--", psql], elsewhere).out).toBe(`localhost/${FEATURE_DB}/\n`);
      expect(spawnCli(feature, ["run", "--", "sh", psql], elsewhere).out).toBe("example.com/other/other10.0.0.1\n");
    }, 60_000);

    it("run and env leave the primary checkout on the base", () => {
      const repo = join(tmp, "repo");
      const run = spawnCli(repo, ["run", "--", process.execPath, "-e", PRINT_ENV], { DATABASE_URL: "postgres://elsewhere/db" });
      expect([run.code, JSON.parse(run.out)[0]]).toEqual([0, "postgres://elsewhere/db"]);
      expect(spawnCli(repo, ["env"])).toMatchObject({ code: 0, out: "\n" });
    }, 60_000);

    it("env: prints what a shell can evaluate, and creates nothing", async () => {
      // A name no shell can set is for --json only.
      writeFileSync(
        join(feature, ".env.development"),
        `spring.datasource.url=jdbc:${uriFor("e2e_app").replace("postgres:", "postgresql:")}\n`
      );
      expect(spawnCli(feature, ["env"]).out).not.toContain("spring.datasource.url");
      expect((await cli("env", "--worktree", feature)).json.env).toHaveProperty(["spring.datasource.url"]);
      rmSync(join(feature, ".env.development"));
      const out = spawnSync("sh", ["-c", `${spawnCli(feature, ["env"]).out}\necho "$DATABASE_URL"`], { encoding: "utf8" }).stdout;
      expect(out.trim()).toBe(uriFor(FEATURE_DB));

      const before = await dbNames();
      expect(spawnCli(hotfix, ["env"])).toMatchObject({ code: 2, err: expect.stringContaining("Ask the user which one") });
      expect(await dbNames()).toEqual(before);
    }, 60_000);

    it("run: refuses off a terminal until a database is chosen, and creates none", async () => {
      const before = await dbNames();
      const run = spawnCli(hotfix, ["run", "--", process.execPath, "-e", "console.log('started')"]);

      expect(run).toMatchObject({ code: 2, err: expect.stringContaining("Ask the user which one"), out: "" });
      expect(await cli("check", "--worktree", hotfix)).toMatchObject({ code: 2 });
      expect((await cli("merge", "--undo", "--worktree", hotfix)).json).toEqual({
        error: expect.stringContaining("no database of its own to undo a merge in"),
        code: "NO_DATABASE",
        refused: true,
      });
      expect(await dbNames()).toEqual(before);
    }, 60_000);

    it("use-base: keeps the worktree on the shared database and remembers it, until new", async () => {
      const name = `${NAMING.devDbPrefix}choice`;
      const choice = join(tmp, "choice");
      execFileSync("git", ["-C", join(tmp, "repo"), "worktree", "add", "-q", "-b", "choice", choice]);
      const database = async (): Promise<unknown> => (await cli("env", "--worktree", choice)).json.database;
      const status = async (): Promise<Record<string, unknown>> => (await cli("status", "--worktree", choice)).json;

      // What `run` and `env` refuse to go on without, `status` just says.
      expect(await status()).toMatchObject({ branch: "choice", database: null, state: "undecided" });
      expect((await cli("checkpoint", "ls", "--worktree", choice)).json).toEqual({ checkpoints: [], database: null });
      const shared = await cli("use-base", "--worktree", choice);
      expect(shared.code, shared.err.join("\n")).toBe(0);
      expect(shared.json.database).toBe("e2e_app");
      expect(await database()).toBe("e2e_app");
      expect(await status()).toMatchObject({ database: "e2e_app", from: null, state: "base" });
      const run = spawnCli(choice, ["run", "--", process.execPath, "-e", PRINT_ENV]);
      expect(JSON.parse(run.out)[0]).toBe(uriFor("e2e_app"));
      expect(await dbNames()).not.toContain(name);

      expect((await cli("new", "--worktree", choice)).code).toBe(0);
      expect(await database()).toBe(name);
      expect(await status()).toMatchObject({ database: name, from: NAMING.snapshotDbName, state: "own" });
      expect(await cli("use-base", "--worktree", choice)).toMatchObject({ code: 2 });

      // Dropped: undecided again, not silently back on the earlier answer.
      expect((await cli("rm", "--yes", "--worktree", choice)).code).toBe(0);
      expect(await cli("env", "--worktree", choice)).toMatchObject({ code: 2 });
      expect((await cli("use-base", "--worktree", choice)).code).toBe(0);
      expect(readFileSync(join(choice, ".env.local"), "utf8")).toContain(`DATABASE_URL=${uriFor("e2e_app")}`);
      execFileSync("git", ["-C", join(tmp, "repo"), "worktree", "remove", "--force", choice]);
      execFileSync("git", ["-C", join(tmp, "repo"), "branch", "-q", "-D", "choice"]);
    }, 60_000);

    it("run on a terminal: asks until an answer is given, and remembers only that", async () => {
      const asked = join(tmp, "asked");
      execFileSync("git", ["-C", join(tmp, "repo"), "worktree", "add", "-q", "-b", "asked", asked]);
      const answers = ["", "Not now", "The shared e2e_app", "Its own database"];
      const prompts: Array<{ initial: string; title: string }> = [];
      const errors: string[] = [];
      const io: Io = {
        choose: (title, _notes, choices, initial = 0) => {
          prompts.push({ initial: choices[initial].label, title });
          const answer = answers.shift();
          return Promise.resolve(choices.find(({ label }) => label === answer)?.value ?? null);
        },
        color: false,
        confirm: () => Promise.reject(new Error("not asked this way")),
        err: (line) => errors.push(line),
        interactive: true,
        out: () => undefined,
      };
      const run = (): Promise<number> => runCli(["--worktree", asked, "run", "--", process.execPath, "-e", ""], io);

      // Not with --json, whose reader is a program.
      expect(await runCli(["--worktree", asked, "--json", "run", "--", process.execPath, "-e", ""], io)).toBe(2);
      expect(prompts).toEqual([]);

      // Backing out runs nothing. "Not now" runs on the base and settles nothing, so the next run asks
      // again. "Shared" is remembered: the last run asks nothing.
      expect([await run(), await run(), await run(), await run()]).toEqual([2, 0, 0, 0]);
      expect(prompts).toEqual(Array.from({ length: 3 }, () => ({ initial: "Not now", title: "Which database should this worktree use?" })));
      expect(errors.filter((line) => line.includes("remembered for this worktree"))).toHaveLength(1);
      expect(errors.join("\n")).toContain("no database chosen");
      expect(await dbNames()).not.toContain(`${NAMING.devDbPrefix}asked`);

      // "Its own" is what `new` does, env file included: an app started without `run` is on it too.
      rmSync(
        execFileSync("git", ["-C", asked, "rev-parse", "--path-format=absolute", "--git-path", "branchkit-use-base"], {
          encoding: "utf8",
        }).trim()
      );
      expect(await run()).toBe(0);
      expect(readFileSync(join(asked, ".env.local"), "utf8")).toContain(`DATABASE_URL=${uriFor(`${NAMING.devDbPrefix}asked`)}`);
      await sql("postgres", `DROP DATABASE "${NAMING.devDbPrefix}asked"`);
      execFileSync("git", ["-C", join(tmp, "repo"), "worktree", "remove", "--force", asked]);
      execFileSync("git", ["-C", join(tmp, "repo"), "branch", "-q", "-D", "asked"]);
    }, 60_000);

    it("check: tells an app on its branch from one on the base, and from none", async () => {
      const app = `const { Client } = require("pg"); const c = new Client({ connectionString: process.env.DATABASE_URL }); c.on("error", () => {}); c.connect().then(() => console.log("up"));`;
      const started: ChildProcess[] = [];
      const start = async (database: string): Promise<void> => {
        const child = spawn(process.execPath, ["-e", app], {
          cwd: feature,
          env: { ...process.env, DATABASE_URL: uriFor(database), NODE_PATH: join(import.meta.dirname, "..", "node_modules") },
          stdio: ["ignore", "pipe", "inherit"],
        });
        started.push(child);
        await once(child.stdout as NodeJS.ReadableStream, "data");
      };
      const stop = async (): Promise<void> => {
        for (const child of started.splice(0)) {
          child.kill();
          await once(child, "close");
        }
        await vi.waitFor(async () => expect(await sql("postgres", OTHER_CLIENTS)).toEqual([]), { timeout: 5000 });
      };
      const check = async (): Promise<Record<string, unknown> & { code: number }> => {
        const result = await cli("check", "--worktree", feature);
        return { ...(JSON.parse(result.out.at(-1) ?? "{}") as Record<string, unknown>), code: result.code };
      };
      try {
        expect(await check()).toMatchObject({ code: 1, state: "none" });

        await start("e2e_app");
        expect(await check()).toMatchObject({ code: 1, database: FEATURE_DB, state: "wrong", wrong: ["e2e_app"] });
        // To `status` that is no failure.
        expect(await cli("status", "--worktree", feature)).toMatchObject({
          code: 0,
          json: { apps: { state: "wrong", wrong: ["e2e_app"] } },
        });

        await stop();
        await start(FEATURE_DB);
        expect(await check()).toMatchObject({ clients: [{ connections: 1 }], code: 0, state: "ok" });
      } finally {
        await stop();
      }
    }, 60_000);
  });

  it("new --from: forks another branch's database, data included", async () => {
    const result = await cli("new", "--from", "feature", "--worktree", hotfix);

    expect(result.code, result.err.join("\n")).toBe(0);
    // It has nothing to do with how old the copy of the base is.
    expect(result.json).toMatchObject({ created: true, from: FEATURE_DB, snapshot: null });
    expect(await widgets(HOTFIX_DB)).toBe(4);
    expect(await comment(HOTFIX_DB)).toMatchObject({ clonedFrom: FEATURE_DB });
    expect(readFileSync(join(hotfix, ".env.local"), "utf8")).toContain(uriFor(HOTFIX_DB));
  }, 60_000);

  it("new --from: says why a branch can't be forked, and which ones can", async () => {
    const base = await cli("new", "--from", "main", "--worktree", hotfix);
    const unknown = await cli("new", "--from", "nope", "--worktree", hotfix);

    expect([base.code, unknown.code]).toEqual([2, 2]);
    expect(base.err.join("\n")).toBe(
      "error: main is the primary checkout's branch, which works on the base database e2e_app — plain `branchkit new` clones the base"
    );
    expect(unknown.err.join("\n")).toMatch(
      /^error: branch "nope" has no database to fork\nBranches that have one: feature\. Plain `branchkit new` clones the base, e2e_app$/
    );
  });

  it("checkpoint ls: names each checkpoint and says how long ago it was saved", async () => {
    const out: string[] = [];
    clearGitCaches();
    const code = await runCli(["checkpoint", "ls", "--worktree", feature], {
      color: false,
      confirm: () => Promise.resolve(false),
      err: () => undefined,
      out: (line) => out.push(line),
    });

    expect(code).toBe(0);
    expect(out.join("\n")).toMatch(/^NAME +SAVED\nbefore +(just now|\d+m ago)$/);
  });

  it("ls: lists branch databases with their branch, parent and checkpoints", async () => {
    const result = await cli("ls", "--worktree", feature);

    expect(result.code, result.err.join("\n")).toBe(0);
    expect(result.json.databases).toEqual([
      expect.objectContaining({ branch: "feature", checkpoints: ["before"], current: true, from: NAMING.snapshotDbName, name: FEATURE_DB }),
      expect.objectContaining({ branch: "hotfix", checkpoints: [], current: false, from: FEATURE_DB, name: HOTFIX_DB }),
    ]);
  });

  it("status: says which database this checkout uses, with its checkpoints", async () => {
    expect((await cli("status", "--worktree", feature)).json).toEqual({
      apps: { clients: [], state: "none", wrong: [] },
      base: "e2e_app",
      branch: "feature",
      checkpoints: [{ name: "before", savedAt: expect.any(String) }],
      clonedAt: expect.any(String),
      database: FEATURE_DB,
      from: NAMING.snapshotDbName,
      migrations: null,
      settings: [],
      sharedIds: null,
      state: "own",
      uncheckedMigrations: [],
      worktree: feature,
    });
    expect((await cli("status", "--worktree", join(tmp, "repo"))).json).toMatchObject({
      branch: "main",
      checkpoints: [],
      database: "e2e_app",
      state: "primary",
    });
  });

  it("tree: places every database under its source, with path, size and migration state", async () => {
    const migration = join("prisma", "migrations", "20260101000000_init");
    for (const dir of [join(tmp, "repo"), feature, hotfix]) {
      mkdirSync(join(dir, migration), { recursive: true });
    }
    for (const name of [FEATURE_DB, HOTFIX_DB]) {
      await sql(name, "CREATE TABLE _prisma_migrations (migration_name text, finished_at timestamptz)");
    }
    await sql(FEATURE_DB, "INSERT INTO _prisma_migrations VALUES ('20260101000000_init', now())");

    const result = await cli("tree", "--worktree", hotfix);
    const primary = await cli("tree", "--worktree", join(tmp, "repo"));
    for (const dir of [join(tmp, "repo"), feature, hotfix]) {
      rmSync(join(dir, "prisma"), { recursive: true });
    }

    expect(result.code, result.err.join("\n")).toBe(0);
    const size = expect.any(Number);
    expect(result.json.databases).toEqual([
      expect.objectContaining({ branch: "main", name: "e2e_app", parent: null, path: join(tmp, "repo"), role: "base", sizeBytes: size }),
      expect.objectContaining({ at: expect.any(String), name: NAMING.snapshotDbName, parent: "e2e_app", role: "snapshot" }),
      expect.objectContaining({ checkpoint: "before", name: CHECKPOINT_DB, parent: FEATURE_DB, role: "checkpoint", sizeBytes: size }),
      expect.objectContaining({ current: false, name: FEATURE_DB, parent: NAMING.snapshotDbName, path: feature }),
      expect.objectContaining({ current: true, name: HOTFIX_DB, parent: FEATURE_DB, path: hotfix }),
    ]);
    const states = (result.json.databases as Array<{ migrations: { state: string } | null }>).map((db) => db.migrations?.state);
    expect(states).toEqual([undefined, undefined, undefined, "in_sync", "pending"]);
    // The primary checkout works on base, so that is the row marked as here.
    expect((primary.json.databases as Array<{ current: boolean; name: string }>).filter((db) => db.current)).toMatchObject([
      { name: "e2e_app" },
    ]);
  });

  it("tree: reads what a Prisma 8 database has applied from its signature and ledger", async () => {
    const migrations = join("migrations", "app");
    for (const dir of [join(tmp, "repo"), feature, hotfix]) {
      const init = join(dir, migrations, "20260101T0900_init");
      mkdirSync(init, { recursive: true });
      writeFileSync(join(init, "migration.json"), JSON.stringify({ createdAt: "2026-01-01", from: null, to: "h1" }));
    }
    for (const name of [FEATURE_DB, HOTFIX_DB]) {
      await sql(name, "CREATE SCHEMA prisma");
      await sql(name, "CREATE TABLE prisma.signatures (space text PRIMARY KEY, core_hash text NOT NULL)");
      await sql(
        name,
        "CREATE TABLE prisma.ledger (id bigserial, space text, migration_name text, origin_core_hash text, destination_core_hash text)"
      );
      // Prisma signs its own tables too; only the application's row counts.
      await sql(name, "INSERT INTO prisma.signatures VALUES ('_prisma', 'own')");
    }
    await sql(FEATURE_DB, "INSERT INTO prisma.signatures VALUES ('app', 'h1')");
    await sql(HOTFIX_DB, "INSERT INTO prisma.signatures VALUES ('app', 'h2')");
    await sql(
      HOTFIX_DB,
      "INSERT INTO prisma.ledger (space, migration_name, origin_core_hash, destination_core_hash) VALUES ('app', '', 'h1', 'h2')"
    );

    const result = await cli("tree", "--worktree", hotfix);
    for (const dir of [join(tmp, "repo"), feature, hotfix]) {
      rmSync(join(dir, "migrations"), { recursive: true });
    }
    for (const name of [FEATURE_DB, HOTFIX_DB]) {
      await sql(name, "DROP SCHEMA prisma CASCADE");
    }

    expect(result.code, result.err.join("\n")).toBe(0);
    const databases = result.json.databases as Array<{ migrations: { ahead: string[]; state: string } | null; name: string }>;
    const stateOf = (name: string) => databases.find((db) => db.name === name)?.migrations;
    expect(stateOf(FEATURE_DB)).toMatchObject({ state: "in_sync" });
    expect(stateOf(HOTFIX_DB)).toMatchObject({ ahead: ["h2"], state: "ahead" });
  });

  it("bare branchkit off a terminal prints the plain tree", async () => {
    const result = await cli("--worktree", hotfix);

    expect(result.code, result.err.join("\n")).toBe(0);
    expect((result.json.databases as Array<{ name: string }>).map((db) => db.name)).toContain(HOTFIX_DB);
  });

  it("interactive: copies, writes the env file, checkpoints and drops, by key, asking first", async () => {
    const press = (...names: string[]): Key[] => names.map((name) => ({ name, sequence: name.length === 1 ? name : undefined }));
    const keys = [
      // The name comes prefilled with a timestamp: ctrl+u clears it.
      ...press("c", "e", "s"),
      { ctrl: true, name: "u" },
      ...press("m", "i", "d", "return"),
      // The checkpoint hangs right under this worktree's row, where the selection stays.
      // Resizing the terminal while it asks is no answer.
      ...press("down", "d", "resize", "y"),
      // A declined drop changes nothing.
      ...press("d", "n", "q"),
    ];
    const copied: string[] = [];
    const frames: string[] = [];
    const terminal: Terminal = {
      color: false,
      columns: () => 120,
      copy: (text) => {
        copied.push(text);
        return Promise.resolve("tool");
      },
      enter: () => undefined,
      leave: () => undefined,
      // Actions run in the background; a script waits for each to finish before its next key.
      readKey: async () => {
        while (isLoading(frames.at(-1))) {
          await new Promise((resolve) => setTimeout(resolve, 20));
        }
        return keys.shift() ?? { name: "q" };
      },
      rows: () => 40,
      write: (text) => frames.push(text),
    };
    rmSync(join(hotfix, ".env.local"), { force: true });
    clearGitCaches();

    await runInteractive(
      { json: false, worktree: hotfix, yes: false },
      { color: false, confirm: () => Promise.resolve(false), err: () => undefined, out: () => undefined },
      terminal
    );

    expect(keys).toEqual([]);
    expect(copied).toEqual([uriFor(HOTFIX_DB)]);
    expect(readFileSync(join(hotfix, ".env.local"), "utf8")).toContain(`DATABASE_URL=${uriFor(HOTFIX_DB)}`);
    expect(frames.some((frame) => frame.includes(`saved checkpoint "mid" of ${HOTFIX_DB}`))).toBe(true);
    expect(frames.some((frame) => frame.includes("cancelled"))).toBe(true);
    // The detail panel: the full connection string, and the env file going from unset to pointing here.
    expect(frames[0]).toContain(`URL          ${uriFor(HOTFIX_DB)}`);
    expect(frames[0]).toContain(".env.local  ✗ no DATABASE_URL yet (e writes it)");
    expect(frames.at(-1)).toContain(".env.local  ✓ points here");
    const names = await dbNames();
    expect(names).not.toContain(`ckpt_${HOTFIX_DB}_mid`);
    expect(names).toContain(HOTFIX_DB);
  }, 60_000);

  it("interactive: ? shows the keys, ctrl+r reads what changed elsewhere, and Esc clears the footer without quitting", async () => {
    const elsewhere = `${NAMING.devDbPrefix}elsewhere`;
    const keys: Key[] = [{ sequence: "?" }, { name: "space", sequence: " " }, { ctrl: true, name: "r" }, { name: "escape" }];
    const drawn: string[] = [];
    const terminal: Terminal = {
      color: false,
      columns: () => 120,
      copy: () => Promise.resolve("tool"),
      enter: () => undefined,
      leave: () => undefined,
      readKey: async () => {
        while (isLoading(drawn.at(-1))) {
          await new Promise((resolve) => setTimeout(resolve, 20));
        }
        const next = keys.shift() ?? { name: "q" };
        if (next.ctrl) {
          // Another terminal creates a database while the view is open.
          await sql("postgres", `CREATE DATABASE "${elsewhere}"`);
        }
        return next;
      },
      rows: () => 40,
      write: (text) => drawn.push(text),
    };
    clearGitCaches();

    try {
      await runInteractive(
        { json: false, worktree: hotfix, yes: false },
        { color: false, confirm: () => Promise.resolve(false), err: () => undefined, out: () => undefined },
        terminal
      );
    } finally {
      await sql("postgres", `DROP DATABASE IF EXISTS "${elsewhere}"`);
    }

    // However long the reload took, its line is one frame here.
    const frames = drawn.filter((frame, index) => !isLoading(frame) || !isLoading(drawn[index - 1]));
    expect(frames).toHaveLength(6);
    expect(frames[0]).toContain("[ctrl+r] reload  [?] help  [q] quit");
    expect(frames[1]).toContain("Press any key to go back.");
    expect(frames[1]).not.toContain(HOTFIX_DB);
    expect(frames[2]).not.toContain(elsewhere);
    // Drawn at once: a reload never holds up the keys.
    expect(frames[3]).toMatch(/. reload {2}· {2}0s/u);
    expect(frames[4]).toContain(elsewhere);
    expect(frames[4]).toContain("reloaded");
    // Esc took the message away and the view is still there: only q ended it.
    expect(frames[5]).toContain(elsewhere);
    expect(frames[5]).not.toContain("reloaded");
  }, 60_000);

  it("worktrees without a database: listed under the base, and given the base or their own from the view", async () => {
    const repo = join(tmp, "repo");
    const [a, b] = [join(tmp, "spike-a"), join(tmp, "spike-b")];
    execFileSync("git", ["-C", repo, "worktree", "add", "-q", "-b", "spike-a", a]);
    execFileSync("git", ["-C", repo, "worktree", "add", "-q", "-b", "spike-b", b]);
    const ownDb = `${NAMING.devDbPrefix}spike_b`;
    const uses = async (verb: string): Promise<unknown[]> =>
      ((await cli(verb, "--worktree", a)).json.worktrees as Array<{ path: string }>).filter((use) => [a, b].includes(use.path));

    const before = await cli("tree", "--worktree", a);
    expect(await uses("tree")).toEqual([
      { branch: "spike-a", database: null, path: a, usesBase: false },
      { branch: "spike-b", database: null, path: b, usesBase: false },
    ]);
    // `databases` stays databases only.
    expect((before.json.databases as Array<{ role: string }>).map((db) => db.role)).not.toContain("worktree");

    const keys: Key[] = ["u", "down", "n"].map((name) => ({ name, sequence: name.length === 1 ? name : undefined }));
    const frames: string[] = [];
    const terminal: Terminal = {
      color: false,
      columns: () => 140,
      copy: () => Promise.resolve("tool"),
      enter: () => undefined,
      leave: () => undefined,
      readKey: async () => {
        while (isLoading(frames.at(-1))) {
          await new Promise((resolve) => setTimeout(resolve, 20));
        }
        return keys.shift() ?? { name: "q" };
      },
      rows: () => 40,
      write: (text) => frames.push(text),
    };
    clearGitCaches();
    try {
      // Right after the setup, in the primary checkout: the saved mark, and the first worktree still to choose.
      const first: string[] = [];
      await runInteractive(
        { json: false, worktree: repo, yes: false },
        { color: false, confirm: () => Promise.resolve(false), err: () => undefined, out: () => undefined },
        { ...terminal, readKey: () => Promise.resolve({ name: "q" }), write: (text) => first.push(text) },
        "✓ setup saved in .git/branchkit.json"
      );
      expect(first[0]).toMatch(/❯ +├─ ○ spike-a +– +– +not chosen yet/);
      expect(first[0]).toMatch(/ ⌂ ● e2e_app /);
      expect(first[0]).toContain("✓ setup saved in .git/branchkit.json");

      clearGitCaches();
      await runInteractive(
        { json: false, worktree: a, yes: false },
        { color: false, confirm: () => Promise.resolve(false), err: () => undefined, out: () => undefined },
        terminal
      );

      // It opens on this worktree's own row, with its two choices.
      expect(frames[0]).toMatch(/❯ ⌂ ├─ ○ spike-a +– +– +not chosen yet/);
      expect(frames[0]).toContain("[n] give it its own database  [u] use the shared base");
      expect(frames.some((frame) => frame.includes("spike-a now uses the shared e2e_app"))).toBe(true);
      expect(frames.some((frame) => frame.includes(`${ownDb} ready`))).toBe(true);
      // The other worktree's row became its database, and the selection followed it there.
      expect(frames.at(-1)).toMatch(new RegExp(`❯ +[├└]─ ● ${ownDb} `));
      expect(frames.at(-1)).toMatch(/⌂ ├─ ○ spike-a +– +– +uses base/);
      expect(await uses("ls")).toEqual([
        { branch: "spike-a", database: null, path: a, usesBase: true },
        { branch: "spike-b", database: ownDb, path: b, usesBase: false },
      ]);
      expect(readFileSync(join(b, ".env.local"), "utf8")).toContain(`DATABASE_URL=${uriFor(ownDb)}`);
    } finally {
      await sql("postgres", `DROP DATABASE IF EXISTS "${ownDb}"`);
      execFileSync("git", ["-C", repo, "worktree", "remove", "--force", a]);
      execFileSync("git", ["-C", repo, "worktree", "remove", "--force", b]);
      execFileSync("git", ["-C", repo, "branch", "-q", "-D", "spike-a", "spike-b"]);
    }
  }, 90_000);

  it("interactive: warns up front when the server's client tools are missing, and installs them on i", async () => {
    const marker = join(mkdtempSync(join(tmpdir(), "bk-tools-")), "installed");
    const keys: Key[] = [
      { name: "i", sequence: "i" },
      { name: "y", sequence: "y" },
    ];
    const frames: string[] = [];
    const terminal: Terminal = {
      color: false,
      columns: () => 160,
      copy: () => Promise.resolve("tool"),
      enter: () => undefined,
      leave: () => undefined,
      readKey: async () => {
        while (isLoading(frames.at(-1))) {
          await new Promise((resolve) => setTimeout(resolve, 20));
        }
        return keys.shift() ?? { name: "q" };
      },
      rows: () => 40,
      write: (text) => frames.push(text),
    };
    clearGitCaches();
    const context = await buildContext({ worktree: hotfix }, () => undefined);
    // Stands in for a Homebrew install: the "tools" exist once the command has run.
    const missing = { found: "only 14 found", install: `touch ${marker}`, message: "tools missing", serverMajor: 16 };
    try {
      await interact({ ...context, toolsIssue: () => (existsSync(marker) ? null : missing) }, terminal);
    } finally {
      await context.dispose();
    }

    expect(frames[0]).toContain("Postgres 16 client tools missing (only 14 found)");
    expect(frames[0]).toContain("install pg 16 tools");
    expect(frames.some((frame) => frame.includes(`Install the Postgres 16 client tools now? This runs: touch ${marker}`))).toBe(true);
    expect(frames.at(-1)).toContain("installed the Postgres client tools");
    expect(frames.at(-1)).not.toContain("install pg 16 tools");
  }, 60_000);

  it("interactive: offers a newer Branchkit, shows what changed, and installs it on v then y", async () => {
    const press = (name: string): Key => ({ name, sequence: name });
    const keys = [press("v"), press("n"), press("v"), press("y"), press("v"), press("y")];
    const frames: string[] = [];
    const terminal: Terminal = {
      color: false,
      columns: () => 120,
      copy: () => Promise.resolve("tool"),
      enter: () => undefined,
      leave: () => undefined,
      readKey: async () => {
        while (isLoading(frames.at(-1)) || !frames.some((frame) => frame.includes("update to 9.0.0"))) {
          await new Promise((resolve) => setTimeout(resolve, 20));
        }
        return keys.shift() ?? { name: "q" };
      },
      rows: () => 40,
      write: (text) => frames.push(text),
    };
    // Longer than the screen.
    const changelog = `## 9.0.0\n### Features\n* one new thing\n${"* another\n".repeat(60)}## 8.0.0\n### BREAKING CHANGES\n* one thing is gone`;
    const release = { changelog, programs: {}, sha256: "", version: "9.0.0" };
    const install = vi.fn().mockRejectedValueOnce(new Error("no connection")).mockResolvedValueOnce(["updated the agent skill too"]);
    clearGitCaches();
    const context = await buildContext({ worktree: hotfix }, () => undefined);
    try {
      await interact(context, terminal, undefined, {
        available: () => Promise.resolve(release),
        install,
        latest: () => Promise.resolve(release),
      });
    } finally {
      await context.dispose();
    }

    expect(keys).toEqual([]);
    const offer = frames.find((frame) => frame.includes("Install it now? [y/N]"));
    expect(offer).toContain("- one thing is gone");
    expect(offer).toContain("- one new thing");
    expect(frames.some((frame) => frame.includes("not updated"))).toBe(true);
    // A failed update is offered again.
    expect(frames.some((frame) => frame.includes("error: no connection") && frame.includes("update to 9.0.0"))).toBe(true);
    expect(install).toHaveBeenCalledTimes(2);
    expect(frames.at(-1)).toContain("updated to 9.0.0");
    expect(frames.at(-1)).not.toContain("update to 9.0.0");
  }, 60_000);

  it("a branch database in $DATABASE_URL is passed over for the primary checkout's env file", async () => {
    // What a shell that loaded the worktree's .env.local hands the next invocation.
    vi.stubEnv("DATABASE_URL", uriFor(FEATURE_DB));
    const result = await cli("new", "--worktree", feature);
    vi.stubEnv("DATABASE_URL", "");

    expect(result.code, result.err.join("\n")).toBe(0);
    expect(result.json).toMatchObject({ database: FEATURE_DB });
  });

  it("a $DATABASE_URL naming a branch database that was dropped is passed over too", async () => {
    vi.stubEnv("DATABASE_URL", uriFor(`${NAMING.devDbPrefix}dropped`));
    const result = await cli("config", "--worktree", feature);
    const ls = await cli("ls", "--worktree", feature);
    const init = await cli("init", "--no-snapshot", "--worktree", feature);
    const settings = join(tmp, "repo", ".git", "branchkit.json");
    const saved = existsSync(settings) ? (JSON.parse(readFileSync(settings, "utf8")) as { url: string }) : null;
    rmSync(settings, { force: true });
    vi.stubEnv("DATABASE_URL", "");

    expect(init.code, init.err.join("\n")).toBe(0);
    expect(saved?.url).toBe(uriFor("e2e_app"));

    expect(result.json).toMatchObject({ base: { value: "e2e_app" } });
    expect((ls.json.databases as Array<{ name: string }>).map((db) => db.name)).toContain(FEATURE_DB);
  });

  it("refuses a connection string that points at a branch database instead of base", async () => {
    const result = await cli("new", "--worktree", feature, "--url", uriFor(FEATURE_DB));

    expect(result.code).toBe(2);
    expect(result.err.join("\n")).toMatch(/is a Branchkit branch database, not your base/);
    expect((await dbNames()).filter((name) => name.startsWith(`${FEATURE_DB}_`))).toEqual([]);

    const shown = await cli("config", "--worktree", feature, "--url", uriFor(FEATURE_DB));
    expect(shown.code).toBe(0);
    expect(shown.json).toMatchObject({ refused: (result.json as { error: string }).error, server: { version: expect.any(Number) } });
  });

  it("ls from a detached HEAD still finds the worktree's database through its link", async () => {
    execFileSync("git", ["-C", hotfix, "checkout", "-q", "--detach"]);
    const result = await cli("ls", "--worktree", hotfix);
    execFileSync("git", ["-C", hotfix, "checkout", "-q", "hotfix"]);

    expect(result.code, result.err.join("\n")).toBe(0);
    expect((result.json.databases as Array<{ current: boolean; name: string }>).filter((db) => db.current).map((db) => db.name)).toEqual([
      HOTFIX_DB,
    ]);
  });

  it("links the database to its worktree, so a branch rename keeps it", async () => {
    expect(await comment(HOTFIX_DB)).toMatchObject({
      worktreeBranch: "hotfix",
      worktreePath: hotfix,
      worktreeToken: expect.stringMatching(/^wt_/),
    });
    execFileSync("git", ["-C", hotfix, "branch", "-m", "hotfix", "hotfix-renamed"]);
    try {
      // Any command records the new name: the old one can then be used again without taking this database.
      const seen = await cli("env", "--worktree", hotfix);
      expect(seen.code, seen.err.join("\n")).toBe(0);
      expect(seen.err.join("\n")).toMatch(/renamed from hotfix/);
      expect(await comment(HOTFIX_DB)).toMatchObject({ worktreeBranch: "hotfix-renamed" });
      const again = await cli("new", "--worktree", hotfix);
      expect(again.code, again.err.join("\n")).toBe(0);
      expect(again.json).toMatchObject({ database: HOTFIX_DB });
      expect(await dbNames()).not.toContain(`${NAMING.devDbPrefix}hotfix_renamed`);
      expect(await comment(HOTFIX_DB)).toMatchObject({ worktreeBranch: "hotfix-renamed" });

      const tree = (await cli("tree", "--worktree", hotfix)).json.databases as Array<{
        branch: string | null;
        name: string;
        orphan: boolean;
      }>;
      expect(tree.find((db) => db.name === HOTFIX_DB)).toMatchObject({ branch: "hotfix-renamed", orphan: false });
    } finally {
      execFileSync("git", ["-C", hotfix, "branch", "-m", "hotfix-renamed", "hotfix"]);
    }
  }, 60_000);

  it("a branch switch is not a rename: the new branch gets its own database, the old one keeps its own", async () => {
    const SWITCHED_DB = `${NAMING.devDbPrefix}hotfix_2`;
    await cli("new", "--worktree", hotfix); // re-link under "hotfix" after the rename test renamed it back
    execFileSync("git", ["-C", hotfix, "switch", "-q", "-c", "hotfix-2"]);
    try {
      const switched = await cli("new", "--worktree", hotfix);
      expect(switched.code, switched.err.join("\n")).toBe(0);
      expect(switched.json).toMatchObject({ database: SWITCHED_DB });
      expect(await comment(HOTFIX_DB)).toMatchObject({ worktreeBranch: "hotfix" });
    } finally {
      execFileSync("git", ["-C", hotfix, "switch", "-q", "hotfix"]);
      execFileSync("git", ["-C", hotfix, "branch", "-q", "-D", "hotfix-2"]);
    }
    const back = await cli("new", "--worktree", hotfix);
    expect(back.json).toMatchObject({ database: HOTFIX_DB });
    await sql("e2e_app", `DROP DATABASE "${SWITCHED_DB}"`);
  }, 60_000);

  /** A view of `worktree` that gets `keys`, each once `ready` says so for the last frame; what it drew and said comes back. */
  async function view(worktree: string, keys: Key[], ready: (frame: string, left: number) => boolean | Promise<boolean>) {
    const frames: string[] = [];
    const errors: string[] = [];
    clearGitCaches();
    await runInteractive(
      { json: false, worktree, yes: false },
      { color: false, confirm: () => Promise.resolve(false), err: (line) => errors.push(line), out: () => undefined },
      {
        color: false,
        columns: () => 140,
        copy: () => Promise.resolve("tool"),
        enter: () => undefined,
        leave: () => frames.push("(left)"),
        readKey: async () => {
          while (!(await ready(frames.at(-1) ?? "", keys.length))) {
            await new Promise((resolve) => setTimeout(resolve, 5));
          }
          return keys.shift() ?? { name: "q" };
        },
        rows: () => 40,
        write: (text) => frames.push(text),
      }
    );
    return { errors, frames };
  }
  const idle = (frame: string): boolean => !isLoading(frame);

  it("status: refuses, as every command does, when it can't be told which of the worktree's databases is meant", async () => {
    const switched = join(tmp, "switched");
    const git = (...args: string[]): Buffer => execFileSync("git", ["-C", switched, ...args]);
    execFileSync("git", ["-C", join(tmp, "repo"), "worktree", "add", "-q", "-b", "one", switched]);
    expect((await cli("new", "--worktree", switched)).code).toBe(0);
    git("checkout", "-q", "-b", "two");
    expect((await cli("status", "--worktree", switched)).json).toMatchObject({ branch: "two", database: null, state: "undecided" });
    expect((await cli("new", "--worktree", switched)).code).toBe(0);
    git("checkout", "-q", "--detach");

    const status = await cli("status", "--worktree", switched);
    expect(status).toMatchObject({ code: 2, err: [expect.stringContaining("is on a detached HEAD and has several databases")] });
    expect(status.err).toEqual((await cli("check", "--worktree", switched)).err);

    execFileSync("git", ["-C", join(tmp, "repo"), "worktree", "remove", "--force", switched]);
    execFileSync("git", ["-C", join(tmp, "repo"), "branch", "-q", "-D", "one", "two"]);
    await sql("postgres", `DROP DATABASE "${NAMING.devDbPrefix}one"`);
    await sql("postgres", `DROP DATABASE "${NAMING.devDbPrefix}two"`);
  }, 60_000);

  it("status: says so in both worktrees when their branches make the name of the same database, unless something else made that", async () => {
    const [one, two] = [join(tmp, "same-one"), join(tmp, "same-two")];
    const git = (...args: string[]): Buffer => execFileSync("git", ["-C", join(tmp, "repo"), ...args]);
    git("worktree", "add", "-q", "-b", "same/name", one);
    git("worktree", "add", "-q", "-b", "same-name", two);
    await sql("postgres", `CREATE DATABASE "${NAMING.devDbPrefix}same_name"`);
    for (const path of [one, two]) {
      const { code, json } = await cli("status", "--worktree", path);
      expect({ code, json }).toEqual({
        code: 2,
        json: { error: expect.stringContaining("nothing records that Branchkit made it"), code: "NAME_TAKEN", refused: true },
      });
    }
    // A record without a link, so that it belongs to neither.
    await sql(
      "postgres",
      `COMMENT ON DATABASE "${NAMING.devDbPrefix}same_name" IS '${JSON.stringify({ clonedFrom: NAMING.snapshotDbName })}'`
    );
    for (const [path, branch] of [
      [one, "same/name"],
      [two, "same-name"],
    ]) {
      expect((await cli("status", "--worktree", path)).json).toMatchObject({
        branch,
        database: `${NAMING.devDbPrefix}same_name`,
        state: "own",
      });
    }
    await sql("postgres", `DROP DATABASE "${NAMING.devDbPrefix}same_name"`);
    for (const path of [one, two]) {
      git("worktree", "remove", "--force", path);
    }
    git("branch", "-q", "-D", "same/name", "same-name");
  }, 60_000);

  it("interactive: refuses a reset once the worktree is on another branch, whose database is not the row's", async () => {
    await sql(HOTFIX_DB, "CREATE TABLE kept (id int)");
    const { frames } = await view(hotfix, key("r", "y"), (frame, left) => {
      if (left === 1) {
        execFileSync("git", ["-C", hotfix, "switch", "-q", "-C", "hotfix-2"]);
      }
      return idle(frame);
    });
    execFileSync("git", ["-C", hotfix, "switch", "-q", "hotfix"]);
    execFileSync("git", ["-C", hotfix, "branch", "-q", "-D", "hotfix-2"]);

    expect(frames.join("")).toMatch(/does not use \S+ any more/);
    expect(await sql(HOTFIX_DB, "SELECT 1 FROM pg_tables WHERE tablename = 'kept'")).toHaveLength(1);
    expect(await comment(HOTFIX_DB)).toMatchObject({ worktreeBranch: "hotfix" });
    await sql(HOTFIX_DB, "DROP TABLE kept");
  }, 60_000);

  it("interactive: ctrl+c during a clone waits for it off the screen, so the database keeps its provenance", async () => {
    const { errors, frames } = await view(hotfix, [...key("r", "y"), { ctrl: true, name: "c" }], () => true);

    expect(errors.join("\n")).toMatch(/^finishing reset: /);
    expect(frames.at(-1)).toBe("(left)");
    expect(await comment(HOTFIX_DB)).toMatchObject({ clonedFrom: NAMING.snapshotDbName, worktreeBranch: "hotfix" });
  }, 60_000);

  it("interactive: a finished clone leaves the selection where the user moved it", async () => {
    const other = join(tmp, "moved-on");
    execFileSync("git", ["-C", join(tmp, "repo"), "worktree", "add", "-q", "-b", "moved-on", other]);
    try {
      // n on the worktree's own row, then home to the base while it runs.
      const { frames } = await view(other, key("n", "home"), (frame, left) => left === 1 || idle(frame));

      expect(frames.join("")).toContain(`${NAMING.devDbPrefix}moved_on ready`);
      expect(frames.at(-2)).toMatch(/❯ +● e2e_app /);
    } finally {
      execFileSync("git", ["-C", join(tmp, "repo"), "worktree", "remove", "--force", other]);
      execFileSync("git", ["-C", join(tmp, "repo"), "branch", "-q", "-D", "moved-on"]);
      await sql("postgres", `DROP DATABASE IF EXISTS "${NAMING.devDbPrefix}moved_on"`);
    }
  }, 60_000);

  it("never takes a database of another project whose names begin like this one's", async () => {
    const [base, snapshot] = [`${NAMING.devDbPrefix}tools`, `${NAMING.devDbPrefix}tools_snapshot`];
    await sql("postgres", `CREATE DATABASE "${base}"`);
    await sql("postgres", `CREATE DATABASE "${snapshot}"`);
    await sql("postgres", `COMMENT ON DATABASE "${snapshot}" IS '${JSON.stringify({ clonedFrom: base, kind: "snapshot" })}'`);
    const listed = (await cli("ls", "--worktree", feature)).json.databases as Array<{ name: string }>;
    expect(listed.map(({ name }) => name)).not.toContain(snapshot);
    for (const branch of ["tools", "tools-snapshot"]) {
      const path = join(tmp, branch);
      execFileSync("git", ["-C", join(tmp, "repo"), "worktree", "add", "-q", "-b", branch, path]);
      for (const command of [["new"], ["reset", "--yes"], ["rm", "--yes"]]) {
        const { code, json } = await cli(...command, "--worktree", path);
        expect({ code, json }).toEqual({
          code: 2,
          json: { error: expect.stringContaining("of another project"), code: "NAME_TAKEN", refused: true },
        });
      }
      execFileSync("git", ["-C", join(tmp, "repo"), "worktree", "remove", "--force", path]);
      execFileSync("git", ["-C", join(tmp, "repo"), "branch", "-q", "-D", branch]);
    }
    expect(await comment(snapshot)).toEqual({ clonedFrom: base, kind: "snapshot" });
    await sql("postgres", `DROP DATABASE "${snapshot}"`);
    await sql("postgres", `DROP DATABASE "${base}"`);
  }, 60_000);

  it("new on a detached worktree names the database after its directory, and orphans it once the worktree is gone", async () => {
    const detached = join(tmp, "grok-1");
    execFileSync("git", ["-C", join(tmp, "repo"), "worktree", "add", "-q", "--detach", detached]);
    const created = await cli("new", "--worktree", detached);
    expect(created.code, created.err.join("\n")).toBe(0);
    expect(created.json).toMatchObject({ database: `${NAMING.devDbPrefix}wt_grok_1` });

    // Another one in a folder with that name, which only its token can tell from this one.
    const twin = join(tmp, "twin", "grok-1");
    execFileSync("git", ["-C", join(tmp, "repo"), "worktree", "add", "-q", "--detach", twin]);
    expect((await cli("status", "--worktree", twin)).json).toMatchObject({ database: null, state: "undecided" });
    execFileSync("git", ["-C", join(tmp, "repo"), "worktree", "remove", "--force", twin]);
    rmSync(detached, { force: true, recursive: true });
    const inTree = async (): Promise<TreeDb | undefined> =>
      ((await cli("tree", "--worktree", hotfix)).json.databases as TreeDb[]).find((db) => db.name === `${NAMING.devDbPrefix}wt_grok_1`);
    // Git still has its record: the folder may have been moved.
    expect(await inTree()).toMatchObject({ doubt: { reason: "unpruned" }, orphan: false });
    execFileSync("git", ["-C", join(tmp, "repo"), "worktree", "prune"]);
    expect(await inTree()).toMatchObject({ doubt: null, orphan: true });
  }, 60_000);

  it("reset: replaces the database with a fresh clone of the snapshot", async () => {
    const result = await cli("reset", "--yes", "--worktree", hotfix);

    expect(result.code, result.err.join("\n")).toBe(0);
    expect(await widgets(HOTFIX_DB)).toBe(3);
  }, 60_000);

  it("reset: has what was written to base a moment ago, copying only that", async () => {
    await sql("e2e_app", "INSERT INTO widget VALUES (4), (5); DELETE FROM widget WHERE id = 1;");

    const result = await cli("reset", "--yes", "--worktree", hotfix);
    expect(result.code, result.err.join("\n")).toBe(0);
    expect(result.err.filter((line) => line.startsWith("→"))).toEqual([
      `→ update ${NAMING.snapshotDbName} from e2e_app (changed rows)`,
      expect.stringMatching(/^→ create /),
    ]);
    expect(result.json.snapshot).toMatchObject({ changedRows: null, state: "fresh" });
    expect(await widgets(HOTFIX_DB)).toBe(4);
    await sql("e2e_app", "INSERT INTO widget VALUES (1)");
  }, 60_000);

  it("tree: names the old snapshot that is kept because a branch began with it", async () => {
    const { start } = await comment(FEATURE_DB);
    const name = `start_e2e_app_${start}`;
    const usedBy = expect.arrayContaining([CHECKPOINT_DB, FEATURE_DB]);
    expect((await cli("tree", "--worktree", feature)).json.startCopies).toEqual([{ name, sizeBytes: expect.any(Number), usedBy }]);
    expect(await widgets(name)).toBe(3);
  });

  it("reset: makes a full copy after a schema change, while base is in use, and of a snapshot from an older version", async () => {
    const devServer = new Client({ connectionString: uriFor("e2e_app") });
    await devServer.connect();
    await devServer.query("ALTER TABLE widget ADD COLUMN note text");
    const changed = await cli("reset", "--yes", "--worktree", hotfix);
    expect(changed.code, changed.err.join("\n")).toBe(0);
    expect(changed.err).toContain(`→ refresh ${NAMING.snapshotDbName} from e2e_app (full copy: base's schema changed)`);
    expect(await sql(HOTFIX_DB, "SELECT count(note)::int AS notes FROM widget")).toEqual([{ notes: 0 }]);
    // Still connected.
    await devServer.query("ALTER TABLE widget DROP COLUMN note");
    await devServer.end();

    const { syncPoint: _new, ...old } = await comment(NAMING.snapshotDbName);
    await sql("postgres", `COMMENT ON DATABASE "${NAMING.snapshotDbName}" IS '${JSON.stringify(old)}'`);
    const upgraded = await cli("reset", "--yes", "--worktree", hotfix);
    expect(upgraded.err.join("\n")).toMatch(/full copy: the snapshot has no record of where base stood/);
    expect(await widgets(HOTFIX_DB)).toBe(5);
    expect(await comment(NAMING.snapshotDbName)).toHaveProperty("syncPoint");
  }, 60_000);

  it("reset --fresh: rebuilds the snapshot in full", async () => {
    const fresh = await cli("reset", "--yes", "--fresh", "--worktree", hotfix);
    expect(fresh.code, fresh.err.join("\n")).toBe(0);
    expect(fresh.err).toContain(`→ refresh ${NAMING.snapshotDbName} from e2e_app (full copy)`);
    expect(fresh.json.snapshot).toMatchObject({ state: "fresh" });
    expect(await widgets(HOTFIX_DB)).toBe(5);
  }, 60_000);

  it("new --fresh refuses an existing database, pointing at reset --fresh", async () => {
    const result = await cli("new", "--fresh", "--worktree", hotfix);
    expect(result.code).toBe(2);
    expect(result.err.join("\n")).toMatch(/reset --fresh/);
  });

  describe("diff and promote", () => {
    const naming = defaultNamingForBase("e2e_promote");
    const branchDb = `${naming.devDbPrefix}coupons`;
    const migration = join("prisma", "migrations", "20260101000000_coupons");
    let worktree: string;
    const promote = (...args: string[]): ReturnType<typeof cli> =>
      cli("promote", "--worktree", worktree, "--url", uriFor("e2e_promote"), ...args);
    const names = async (db: string): Promise<string> =>
      (await sql(db, "SELECT id || name AS row FROM item ORDER BY id")).map((row) => String(row.row)).join(" ");
    const backups = async (): Promise<string[]> => (await dbNames()).filter((db) => db.startsWith("e2e_promote_bak_")).sort();

    /** Presses `pressed` in the view, each once nothing is compared, read or run anymore, and returns every frame drawn. */
    const pressIn = async (pressed: string[], change: (context: CliContext) => CliContext = (context) => context): Promise<string[]> => {
      const keys = key(...pressed);
      const frames: string[] = [];
      clearGitCaches();
      const context = await buildContext({ url: uriFor("e2e_promote"), worktree }, () => undefined);
      try {
        await interact(change(context), {
          color: false,
          columns: () => 140,
          copy: () => Promise.resolve("tool"),
          enter: () => undefined,
          leave: () => undefined,
          readKey: async () => {
            const next = keys.shift() ?? { name: "q" };
            if (next.name?.startsWith("early ")) {
              return { name: next.name.slice("early ".length) };
            }
            if (next.name === "pause") {
              await new Promise((resolve) => setTimeout(resolve, 600));
              return { name: "resize" };
            }
            while (isLoading(frames.at(-1))) {
              await new Promise((resolve) => setTimeout(resolve, 20));
            }
            return next;
          },
          rows: () => 40,
          write: (text) => frames.push(text),
        });
      } finally {
        await context.dispose();
      }
      return frames;
    };

    beforeAll(async () => {
      worktree = join(tmp, "coupons");
      execFileSync("git", ["-C", join(tmp, "repo"), "worktree", "add", "-q", "-b", "coupons", worktree]);
      for (const dir of [join(tmp, "repo"), worktree]) {
        mkdirSync(join(dir, "prisma", "migrations", "20250101000000_init"), { recursive: true });
      }
      await sql("postgres", 'CREATE DATABASE "e2e_promote"');
      await sql("e2e_promote", "CREATE TABLE _prisma_migrations (migration_name text, finished_at timestamptz)");
      await sql("e2e_promote", "INSERT INTO _prisma_migrations VALUES ('20250101000000_init', now())");
      await sql("e2e_promote", "CREATE TABLE item (id int PRIMARY KEY, name text); INSERT INTO item VALUES (1, 'a'), (2, 'b')");
      expect((await cli("new", "--worktree", worktree, "--url", uriFor("e2e_promote"))).code).toBe(0);
      // The branch: a migration, a changed row and a new one. The base meanwhile got a row of its own.
      mkdirSync(join(worktree, migration));
      await sql(
        branchDb,
        "CREATE TABLE coupon (id int PRIMARY KEY); INSERT INTO _prisma_migrations VALUES ('20260101000000_coupons', now())"
      );
      await sql(branchDb, "UPDATE item SET name = 'B' WHERE id = 2; INSERT INTO item VALUES (3, 'c')");
      await sql("e2e_promote", "INSERT INTO item VALUES (9, 'z')");
    }, 60_000);

    afterAll(async () => {
      for (const dir of [join(tmp, "repo"), worktree]) {
        rmSync(join(dir, "prisma"), { recursive: true });
      }
      execFileSync("git", ["-C", join(tmp, "repo"), "worktree", "remove", "--force", worktree]);
      for (const name of (await dbNames()).filter((db) => db.startsWith("e2e_promote"))) {
        await sql("postgres", `DROP DATABASE "${name}" WITH (FORCE)`);
      }
    });

    const diff = (...args: string[]): ReturnType<typeof cli> =>
      cli("diff", "--worktree", worktree, "--url", uriFor("e2e_promote"), ...args);

    /** What `diff` prints without --json. */
    const diffText = async (...args: string[]): Promise<string> => {
      const out: string[] = [];
      const io: Io = { color: false, confirm: () => Promise.resolve(false), err: () => undefined, out: (line) => out.push(line) };
      expect(await runCli(["diff", "--worktree", worktree, "--url", uriFor("e2e_promote"), ...args], io)).toBe(0);
      return out.join("\n");
    };

    /** Why `diff` refuses. */
    const refusal = async (...args: string[]): Promise<string> => {
      const { code, err } = await diff(...args);
      expect(code).toBe(2);
      return err.join("\n");
    };

    it("diff: says which tables differ, and prints no row values", async () => {
      expect((await diffText()).split("\n")).toEqual([
        "coupons compared with base",
        "",
        "  TABLE   COLUMNS    ROWS",
        "  coupon  new table  none",
        "  item    same       1 new · 1 changed · 1 only in base",
        "",
        "  Migration  20260101000000_coupons is new",
        "",
        "Not compared: views, functions, triggers, sequences, row level security",
        "",
        "One table: branchkit diff coupon",
      ]);

      const { code, json } = await diff();
      expect(code).toBe(0);
      expect(json).toMatchObject({
        base: "e2e_promote",
        branch: "coupons",
        data: {
          tables: [{ counts: { added: 1, changed: 1, removed: 1 }, ref: { table: "item" } }, { ref: { table: "coupon" } }].toReversed(),
        },
        migrations: { onlyInBase: [], onlyInBranch: ["20260101000000_coupons"] },
        database: branchDb,
        schema: { enums: [], tables: [{ change: "added", ref: { schema: "public", table: "coupon" } }] },
      });
      expect(json).not.toHaveProperty("rows");
    }, 60_000);

    it("diff <table>: says what differs in its columns and in which rows, without their values", async () => {
      await sql(branchDb, "INSERT INTO coupon SELECT generate_series(1, 12)");
      await sql(branchDb, "ALTER TABLE item ADD note text, ADD done bool DEFAULT false; UPDATE item SET note = 'mine' WHERE id < 3");
      try {
        expect((await diffText("ITEM")).split("\n")).toEqual([
          "item compared with base",
          "",
          "  COLUMN  BASE  THIS BRANCH",
          "  note    –     text",
          "  done    –     boolean, default false",
          "",
          "  ROW                COLUMNS THAT DIFFER",
          "  1    changed       note",
          "  2    changed       name, note",
          "  3    new",
          "  9    only in base",
          "",
          "One row: branchkit diff item 1",
        ]);
        expect(await diffText()).toContain("  item    2 new      1 new · 2 changed · 1 only in base");
        expect((await diffText("coupon")).split("\n").slice(0, 7)).toEqual([
          "coupon is new",
          "",
          "  COLUMN  THIS BRANCH",
          "  id      integer, primary key",
          "",
          "  ROW",
          "  1    new",
        ]);
        expect(await diffText("coupon")).toContain("  … 2 more. To list them");

        const { json } = await diff("item");
        expect(json).toMatchObject({
          data: { tables: [{ counts: { added: 1, changed: 2, removed: 1 } }] },
          schema: { tables: [{ change: "changed", columns: [{ name: "note" }, { name: "done" }] }] },
        });
        expect(json.rows).toEqual([
          { change: "changed", columns: ["note"], pk: { id: "1" } },
          { change: "changed", columns: ["name", "note"], pk: { id: "2" } },
          { change: "added", columns: [], pk: { id: "3" } },
          { change: "removed", columns: [], pk: { id: "9" } },
        ]);
        expect((await diff("coupon")).json.rows).toHaveLength(12);
      } finally {
        await sql(branchDb, "ALTER TABLE item DROP note, DROP done; TRUNCATE coupon");
      }
    }, 60_000);

    it("diff <table> <id>: shows that row in both", async () => {
      expect((await diffText("item", "2")).split("\n")).toEqual([
        "item 2 compared with base",
        "",
        "  COLUMN  BASE  THIS BRANCH",
        "  name    b     B",
      ]);
      expect((await diffText("item", "9")).split("\n")[0]).toBe("item 9 is only in base");
      expect((await diff("item", "2")).json).toEqual({
        base: "e2e_promote",
        branch: "coupons",
        database: branchDb,
        row: { base: { name: "b" }, branch: { name: "B" }, pk: { id: "2" } },
        table: { schema: "public", table: "item" },
      });
    }, 60_000);

    it("diff: refuses what it can't compare", async () => {
      expect(await refusal("nope")).toBe(`error: neither e2e_promote nor ${branchDb} has a table nope`);
      expect(await refusal("item", "77")).toBe(`error: neither e2e_promote nor ${branchDb} has a row 77 in item`);
      expect(await refusal("item", "1", "2")).toBe("error: a row of item is found by its id: branchkit diff item <id>");
      expect(await refusal("_prisma_migrations", "1")).toContain("has a table _prisma_migrations");
      expect(await refusal("--worktree", hotfix)).toContain("no database of its own to compare");
      execFileSync("git", ["-C", join(tmp, "repo"), "worktree", "add", "-q", "-b", "sibling", join(tmp, "sibling")]);
      expect((await cli("new", "--worktree", join(tmp, "sibling"), "--url", uriFor("e2e_promote"))).code).toBe(0);
      expect(await refusal("sibling")).toBe(
        `error: here \`branchkit diff\` compares ${branchDb} with e2e_promote. For sibling: \`branchkit diff sibling --worktree ${join(tmp, "repo")}\``
      );
      execFileSync("git", ["-C", join(tmp, "repo"), "worktree", "remove", "--force", join(tmp, "sibling")]);
      // Its database is still there, and so it can still be compared.
      expect((await diff("--worktree", join(tmp, "repo"), "sibling")).json).toMatchObject({
        branch: null,
        database: `${naming.devDbPrefix}sibling`,
      });
      await sql("postgres", `DROP DATABASE "${naming.devDbPrefix}sibling"`);
    }, 60_000);

    it("diff main: is plain `diff` in a worktree, and so is its own branch", async () => {
      const [plain, row] = [await diffText(), await diffText("item", "2")];
      for (const name of ["main", "e2e_promote", "coupons", branchDb]) {
        expect(await diffText(name)).toBe(plain);
        expect(await diffText(name, "item", "2")).toBe(row);
      }
    }, 60_000);

    it("diff <branch>: compares that branch in the primary checkout, which works on the base", async () => {
      const inRepo = ["--worktree", join(tmp, "repo")];
      const lines = async (...args: string[]): Promise<string[]> => (await diffText(...inRepo, ...args)).split("\n");
      expect(await lines("coupons")).toEqual([...(await diffText()).split("\n").slice(0, -1), "One table: branchkit diff coupons coupon"]);
      expect((await lines("coupons", "item")).at(-1)).toBe("One row: branchkit diff coupons item 2");
      expect(await lines("coupons", "item", "2")).toEqual((await diffText("item", "2")).split("\n"));

      const others = "Branches that have a database: coupons";
      expect(await refusal(...inRepo)).toBe(`error: say which branch to compare with e2e_promote: \`branchkit diff <branch>\`\n${others}`);
      expect(await refusal(...inRepo, "item")).toBe(`error: branch "item" has no database to compare\n${others}`);
      expect(await refusal(...inRepo, "main")).toContain("this checkout works on e2e_promote itself. Name the branch");
      expect(await refusal(...inRepo, "coupons", "nope")).toBe(`error: neither e2e_promote nor ${branchDb} has a table nope`);
      expect(await refusal(...inRepo, "coupons", "item", "1", "2")).toContain("found by its id: branchkit diff coupons item <id>");
    }, 60_000);

    it("interactive: enter goes from the tables to one table to one row, and esc goes back", async () => {
      const frames = await pressIn(["enter", "down", "enter", "resize", "enter", "escape", "escape", "escape"]);
      const at = (pattern: RegExp): number => frames.findIndex((frame) => pattern.test(frame));

      const steps = [
        at(/→ compare /),
        at(/❯ coupon +new table/),
        at(/❯ item +same +1 new · 1 changed · 1 only in base/),
        at(/coupons {2}› {2}item\b[^]*❯ 2 +changed +name/),
        at(/item {2}› {2}2\b[^]*name +b +B/),
      ];
      expect(steps).not.toContain(-1);
      expect(steps).toEqual([...steps].sort((a, b) => a - b));
      // Back through the same steps: each from where it was left.
      const later = frames.slice(steps[4] + 1);
      expect(later.findIndex((frame) => /❯ 2 +changed/.test(frame))).toBeLessThan(later.findIndex((frame) => /❯ item/.test(frame)));
      expect(frames.at(-1)).toContain("ACTIONS");
    }, 60_000);

    /** The same context with a database that takes a while to count a table's rows. */
    const slow = (context: CliContext, ms = 250): CliContext => {
      const { connector } = context.ctx;
      const withClient: typeof connector.withClient = (db, fn) =>
        connector.withClient(db, (client) =>
          fn({
            query: async (text, values) => {
              await new Promise((resolve) => setTimeout(resolve, text.startsWith("SELECT count(*)") ? ms : 0));
              return client.query(text, values);
            },
          })
        );
      return { ...context, ctx: { ...context.ctx, connector: { withClient } } };
    };

    const atLastTable = /→ compare [^]*. table 2 of 2: item {2}· {2}0s/u;

    it("interactive: says which table it is at while it compares", async () => {
      const frames = await pressIn(["enter"], slow);
      expect(frames.some((frame) => atLastTable.test(frame))).toBe(true);
    }, 60_000);

    it("interactive: draws nothing anymore for a comparison that was cancelled, while Postgres still works on it", async () => {
      const frames = await pressIn(["enter", "early escape", "pause"], (context) => slow(context, 1000));
      const cancelled = frames.slice(frames.findLastIndex((frame) => isLoading(frame)) + 1);
      // For esc, for its end and for the resize that the pause ends with.
      expect(cancelled).toHaveLength(3);
    }, 60_000);

    it("interactive: says why a branch could not be compared", async () => {
      const failing = (context: CliContext): CliContext => {
        const { connector } = context.ctx;
        const withClient: typeof connector.withClient = (db, fn) =>
          db === branchDb ? Promise.reject(new Error("no such luck")) : connector.withClient(db, fn);
        return { ...context, ctx: { ...context.ctx, connector: { withClient } } };
      };
      const frames = await pressIn(["enter", "x"], failing);

      expect(frames.some((frame) => new RegExp(`${branchDb} was not compared[^]*no such luck`).test(frame))).toBe(true);
      expect(frames.at(-1)).toContain("ACTIONS");
    }, 60_000);

    it("refuses a migration the main checkout does not have, even with --yes, and changes nothing", async () => {
      const result = await promote("--yes");

      expect(result.code).toBe(2);
      expect(result.err.join("\n")).toMatch(/not on main checkout .* Merge first:\n20260101000000_coupons/);
      expect(await names("e2e_promote")).toBe("1a 2b 9z");
      expect(await backups()).toEqual([]);
    }, 60_000);

    it("refuses without --yes off a terminal, after showing what the base would lose", async () => {
      mkdirSync(join(tmp, "repo", migration));
      const result = await promote();

      expect(result.code).toBe(2);
      const err = result.err.join("\n");
      expect(err).toContain("Migration  20260101000000_coupons is new");
      expect(err).toContain("1 new · 1 changed · 1 only in base");
      expect(err).toMatch(
        / · 1 base row will be overwritten · 1 base row will be lost\nerror: nothing is done yet\. This REPLACES e2e_promote .* Pass --yes/
      );
      expect(await names("e2e_promote")).toBe("1a 2b 9z");
      expect(await backups()).toEqual([]);
    }, 60_000);

    itSince15(
      "refuses a base whose backup could not be restored, before it compares or asks",
      async () => {
        const recorded = "SELECT datcollversion AS v FROM pg_database WHERE datname = 'e2e_promote'";
        const [{ v }] = await sql("postgres", recorded);
        const setVersion = (version: unknown) =>
          sql("postgres", `UPDATE pg_database SET datcollversion = '${version}' WHERE datname = 'e2e_promote'`);
        await setVersion("0.1");
        const result = await promote("--yes");
        await setVersion(v);

        expect(result.code).toBe(2);
        expect(result.err.join("\n")).toMatch(
          /^error: refusing to promote: the server's collation library changed[^]*REFRESH COLLATION VERSION;$/
        );
      },
      60_000
    );

    it("replaces the base and the snapshot, keeps the old base as a backup, and leaves the branch in use", async () => {
      const app = new Client({ connectionString: uriFor(branchDb) });
      await app.connect();
      const result = await promote("--yes");
      const stillThere = await app.query("SELECT count(*)::int AS c FROM item");
      await app.end();

      expect(result.code, result.err.join("\n")).toBe(0);
      expect(stillThere.rows[0].c).toBe(3);
      expect(await names("e2e_promote")).toBe("1a 2B 3c");
      expect(await names(naming.snapshotDbName)).toBe("1a 2B 3c");
      const [backup] = await backups();
      expect(await names(backup)).toBe("1a 2b 9z");
      expect(result.json).toMatchObject({
        backup,
        base: "e2e_promote",
        diff: { data: { totals: { baseRowsLost: 1 } }, migrations: { onlyInBase: [], onlyInBranch: ["20260101000000_coupons"] } },
        database: branchDb,
      });
      expect(await comment("e2e_promote")).toMatchObject({ promotedFrom: branchDb });
    }, 60_000);

    it("interactive: b shows the comparison, replaces the base on y only, and r on the backup undoes it", async () => {
      await sql(branchDb, "INSERT INTO item VALUES (4, 'd')");
      // A y typed while it still compares is no answer.
      const declined = await pressIn(["b", "early y", "n"], slow);
      expect(declined.some((frame) => atLastTable.test(frame))).toBe(true);
      expect(declined.some((frame) => /1 table differs[^]*This REPLACES e2e_promote .*\[y\/N\]/.test(frame))).toBe(true);
      expect(declined.at(-1)).toContain("cancelled");
      expect(await names("e2e_promote")).toBe("1a 2B 3c");

      const promoted = await pressIn(["b", "y"]);
      expect(promoted.at(-1)).toContain(`promoted ${branchDb} into e2e_promote`);
      expect(await names("e2e_promote")).toBe("1a 2B 3c 4d");
      expect(await backups()).toHaveLength(2);

      const undo = (await backups()).at(-1) ?? "";
      const lines = (promoted.at(-1) ?? "").split("\r\n");
      const down = lines.findIndex((line) => line.includes(undo)) - lines.findIndex((line) => line.includes("● e2e_promote "));
      await pressIn(["home", ...Array.from({ length: down }, () => "down"), "r", "y"]);
      expect(await comment("e2e_promote")).toMatchObject({ restoredFrom: undo });
      expect(await names("e2e_promote")).toBe("1a 2B 3c");
    }, 90_000);

    it("needs a database of its own to promote", async () => {
      const primary = await cli("promote", "--yes", "--worktree", join(tmp, "repo"), "--url", uriFor("e2e_promote"));
      expect([primary.code, primary.err.join("\n")]).toEqual([2, expect.stringContaining("is the primary checkout")]);
      const without = await cli("promote", "--yes", "--worktree", hotfix, "--url", uriFor("e2e_promote"));
      expect([without.code, without.err.join("\n")]).toEqual([2, expect.stringContaining("no database of its own to promote")]);
    }, 60_000);

    it("finishes on ctrl+c once the base is being replaced, so the snapshot follows it", async () => {
      const err: string[] = [];
      const io: Io = {
        color: false,
        confirm: () => Promise.resolve(true),
        err: (line) => {
          err.push(line);
          if (line.startsWith("→ replace e2e_promote")) {
            process.emit("SIGINT");
          }
        },
        out: () => undefined,
      };
      const listeners = process.listenerCount("SIGINT");
      const code = await runCli(["promote", "--worktree", worktree, "--url", uriFor("e2e_promote")], io);

      expect(code, err.join("\n")).toBe(0);
      expect(err).toContainEqual(expect.stringContaining("finishing the promote first"));
      expect(await names("e2e_promote")).toBe("1a 2B 3c 4d");
      expect(await names(naming.snapshotDbName)).toBe("1a 2B 3c 4d");
      expect(process.listenerCount("SIGINT")).toBe(listeners);
    }, 60_000);

    it("interactive: a promote that fails at the swap leaves the base as it was, and says so", async () => {
      const before = [await names("e2e_promote"), await backups()];
      const failing = ({ ctx, ...context }: CliContext): CliContext => ({
        ...context,
        ctx: {
          ...ctx,
          connector: {
            withClient: (database, fn) =>
              ctx.connector.withClient(database, (client) =>
                fn({
                  query: (text, values) =>
                    text.includes('RENAME TO "e2e_promote"') ? Promise.reject(new Error("connection lost")) : client.query(text, values),
                })
              ),
          },
        },
      });
      const last = (await pressIn(["b", "y"], failing)).at(-1) ?? "";

      expect(last).toMatch(/error: connection lost — promote failed: e2e_promote was not replaced and is as it was/);
      expect([await names("e2e_promote"), await backups()]).toEqual(before);
    }, 60_000);

    it("leaves a snapshot that the next clone brings up to date by its changed rows alone", async () => {
      await sql("e2e_promote", "DELETE FROM item WHERE id = 1; INSERT INTO item VALUES (5, 'e')");
      const result = await cli("reset", "--yes", "--worktree", worktree, "--url", uriFor("e2e_promote"));

      expect(result.code, result.err.join("\n")).toBe(0);
      expect(result.err.join("\n")).toContain("(changed rows)");
      expect(result.err.join("\n")).not.toContain("full copy");
      expect(await names(branchDb)).toBe("2B 3c 4d 5e");
    }, 60_000);
  });

  describe("ids that all databases share, once that is turned on", () => {
    const BASE = "e2e_ids";
    const { devDbPrefix, snapshotDbName } = defaultNamingForBase(BASE);
    const [one, two] = ["ids-one", "ids-two"].map((name) => ({ db: `${devDbPrefix}${name.replace("-", "_")}`, name }));
    let saved: string;
    const pathOf = ({ name }: typeof one): string => join(tmp, name);
    const at = (branch: typeof one): string[] => ["--worktree", pathOf(branch), "--url", uriFor(BASE)];
    const mergeIn = (branch: typeof one): ReturnType<typeof cli> =>
      cli("merge", branch.name, "--yes", "--worktree", join(tmp, "repo"), "--url", uriFor(BASE));
    const add = async (db: string): Promise<unknown> => (await sql(db, "INSERT INTO sale (note) VALUES ('new') RETURNING id"))[0].id;
    const isShared = async (branch: typeof one): Promise<unknown> => (await cli("status", ...at(branch))).json.sharedIds;

    beforeAll(async () => {
      await sql("postgres", `CREATE DATABASE "${BASE}"`);
      await sql(BASE, "CREATE TABLE sale (id serial PRIMARY KEY, place serial, note text); INSERT INTO sale (note) VALUES ('a'), ('b')");
      for (const branch of [one, two]) {
        execFileSync("git", ["-C", join(tmp, "repo"), "worktree", "add", "-q", "-b", branch.name, pathOf(branch)]);
      }
      saved = join(tmp, "repo", ".git", "branchkit.json");
      writeSettings(saved, { envKey: "DATABASE_URL", url: uriFor(BASE) });
    }, 60_000);

    afterAll(async () => {
      rmSync(saved);
      for (const branch of [one, two]) {
        execFileSync("git", ["-C", join(tmp, "repo"), "worktree", "remove", "--force", pathOf(branch)]);
      }
      for (const name of (await dbNames()).filter((db) => db.includes(BASE))) {
        await sql("postgres", `DROP DATABASE "${name}" WITH (FORCE)`);
      }
    });

    it("adds nothing to the server or to a database before that", async () => {
      expect((await cli("new", ...at(one))).code).toBe(0);
      expect(await isShared(one)).toBe(false);
      const added =
        "SELECT proname FROM pg_proc WHERE proname LIKE 'branchkit%' UNION ALL SELECT rolname FROM pg_roles WHERE rolname LIKE 'branchkit%'";
      expect([...(await sql(BASE, added)), ...(await sql(one.db, added))]).toEqual([]);

      const { code, err, json } = await cli("config", "--shared-ids", "on", ...at(one));
      expect({ code, json }).toMatchObject({ code: 0, json: { sharedIds: { source: "saved", value: true } } });
      expect(err.join("\n")).toContain("`branchkit reset` replaces a branch database with one that shares its ids");
      expect((await cli("reset", "--yes", ...at(one))).code).toBe(0);
      expect((await cli("new", ...at(two))).code).toBe(0);
    }, 60_000);

    it("brings over the rows that two branches and the base added at the same time", async () => {
      expect([await add(one.db), await add(two.db), await add(BASE), await add(one.db)]).toEqual([3, 4, 5, 6]);
      expect([await isShared(one), await isShared(two)]).toEqual([true, true]);
      for (const [branch, inserted] of [
        [one, 2],
        [two, 1],
      ] as const) {
        expect((await mergeIn(branch)).json).toMatchObject({ conflicts: [], stayed: [], tables: [{ inserted, table: "sale" }] });
      }
      expect((await sql(BASE, "SELECT id FROM sale ORDER BY id")).map(({ id }) => id)).toEqual([1, 2, 3, 4, 5, 6]);
    }, 60_000);

    it("is not taken for an app on the base, which a branch keeps a connection to", async () => {
      const ask = "SELECT pg_catalog.branchkit_base('here', NULL, system_identifier) FROM pg_control_system()";
      const app = spawn(
        process.execPath,
        [
          "-e",
          `const c = new (require("pg").Client)(process.env.URL); c.connect().then(() => c.query(process.env.ASK)).then(() => console.log("up"));`,
        ],
        {
          cwd: pathOf(one),
          env: { ...process.env, ASK: ask, NODE_PATH: join(import.meta.dirname, "..", "node_modules"), URL: uriFor(one.db) },
          stdio: ["ignore", "pipe", "inherit"],
        }
      );
      await once(app.stdout, "data");
      try {
        expect((await sql("postgres", `SELECT application_name AS name FROM pg_stat_activity WHERE datname = '${BASE}'`))[0]).toEqual({
          name: "branchkit",
        });
        expect((await cli("check", ...at(one))).json).toMatchObject({ state: "ok", wrong: [] });
      } finally {
        app.kill();
        await once(app, "close");
      }
    }, 60_000);

    it("goes on after a checkpoint, a reset and a promote, which leaves nothing but the counting function in the base", async () => {
      expect((await cli("checkpoint", "save", "before", ...at(one))).code).toBe(0);
      expect(await add(one.db)).toBe(7);
      expect((await cli("checkpoint", "restore", "before", "--yes", ...at(one))).code).toBe(0);
      expect((await cli("reset", "--yes", ...at(two))).code).toBe(0);
      expect([await add(one.db), await add(two.db)]).toEqual([8, 9]);
      expect((await cli("promote", "--yes", ...at(one))).code).toBe(0);
      expect([await add(BASE), await add(two.db), await add(one.db)]).toEqual([10, 11, 12]);
      const left = "SELECT proname AS name FROM pg_proc WHERE proname LIKE 'branchkit%' UNION ALL SELECT tgname FROM pg_trigger";
      expect(await sql(BASE, left)).toEqual([{ name: "branchkit_count" }]);
      expect(await sql(snapshotDbName, left)).toEqual([]);
    }, 60_000);

    it("promotes as a role that is no superuser too, and says what the other branches do from then on", async () => {
      await sql(
        "postgres",
        "CREATE ROLE e2e_ids_dev LOGIN CREATEDB PASSWORD 'secret'; DO $$ BEGIN EXECUTE format('GRANT %I TO e2e_ids_dev', current_user); END $$"
      );
      const { code, err } = await cli(
        "promote",
        "--yes",
        "--worktree",
        pathOf(one),
        "--url",
        uriFor(BASE, { name: "e2e_ids_dev", password: "secret" })
      );
      expect({ code, err: err.join("\n") }).toEqual({
        code: 0,
        err: expect.stringContaining(
          "note: from now on, the branch databases that exist give out ids by themselves: only a superuser can set that up"
        ),
      });
      expect(await isShared(two)).toBe(false);
    }, 60_000);

    it("says so when a branch has to give out ids by itself", async () => {
      await sql("postgres", "ALTER ROLE branchkit_counter NOLOGIN");
      try {
        const { code, err } = await cli("reset", "--yes", ...at(two));
        expect(code).toBe(0);
        expect(err.join("\n")).toMatch(
          /note: this database gives out ids by itself, .* is not permitted to log in.* To not try this again: branchkit config --shared-ids off/
        );
      } finally {
        await sql("postgres", "ALTER ROLE branchkit_counter LOGIN");
      }
      expect(await isShared(two)).toBe(false);
      await sql(one.db, "DROP FUNCTION pg_catalog.branchkit_base");
      expect(await isShared(one), "when it can't be told").toBeNull();
    }, 60_000);
  });

  describe("merge", () => {
    const BASE = "e2e_merge";
    const branchDb = `${defaultNamingForBase(BASE).devDbPrefix}prices`;
    /** What it says when a new row of the branch can't come over. */
    const stayBehind = `what stays behind is only in ${branchDb}, and goes when that is dropped or reset. To have a new row in ${BASE} too, add it there again: it gets another id. Next time, run \`branchkit merge main\` on the branch before adding rows there: they then get ids that ${BASE} did not give out yet. Or have new branches take their ids from ${BASE}, so that no two rows get the same one (experimental): \`branchkit config --shared-ids on\``;
    let main: string;
    let worktree: string;
    const mergeIn = (checkout: string, ...args: string[]): ReturnType<typeof cli> =>
      cli("merge", "--worktree", checkout, "--url", uriFor(BASE), ...args);
    const starts = async (): Promise<string[]> => (await dbNames()).filter((db) => db.startsWith("start_e2e_merge_"));
    const items = async (db: string): Promise<string> =>
      (await sql(db, "SELECT id || ' ' || name || ' ' || price AS row FROM item ORDER BY id")).map(({ row }) => String(row)).join(", ");

    /** What `merge` prints without --json, and what it says meanwhile. `answer`: what is said when it asks. */
    const mergeText = async (checkout: string, answer: boolean, ...args: string[]): Promise<{ code: number; err: string; out: string }> => {
      const [out, err]: [string[], string[]] = [[], []];
      const io: Io = {
        color: false,
        confirm: (message) => {
          err.push(message);
          return Promise.resolve(answer);
        },
        err: (line) => err.push(line),
        out: (line) => out.push(line),
      };
      clearGitCaches();
      const code = await runCli(["merge", "--worktree", checkout, "--url", uriFor(BASE), ...args], io);
      return { code, err: err.join("\n"), out: out.join("\n") };
    };

    /** A migration in the code of some checkouts, and in their databases. */
    const migrate = async (name: string, statement: string, checkouts: string[]): Promise<void> => {
      for (const checkout of checkouts) {
        mkdirSync(join(checkout, "prisma", "migrations", name), { recursive: true });
        writeFileSync(join(checkout, "prisma", "migrations", name, "migration.sql"), statement);
        await sql(checkout === main ? BASE : branchDb, `${statement}; INSERT INTO _prisma_migrations VALUES ('${name}', now())`);
      }
    };

    beforeAll(async () => {
      main = join(tmp, "repo");
      worktree = join(tmp, "prices");
      execFileSync("git", ["-C", main, "worktree", "add", "-q", "-b", "prices", worktree]);
      await sql("postgres", `CREATE DATABASE "${BASE}"`);
      await sql(BASE, "CREATE TABLE _prisma_migrations (migration_name text, finished_at timestamptz)");
      const init = `CREATE TABLE item (id serial PRIMARY KEY, name text, price int);
        CREATE TABLE note (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), item_id int, body text);
        CREATE TABLE tag (item_id int REFERENCES item ON DELETE CASCADE, label text, PRIMARY KEY (item_id, label));
        INSERT INTO item (name, price) VALUES ('a', 1), ('b', 2), ('c', 3), ('d', 4)`;
      await migrate("20250101000000_init", init, [main]);
      mkdirSync(join(worktree, "prisma", "migrations", "20250101000000_init"), { recursive: true });
      expect((await cli("new", "--worktree", worktree, "--url", uriFor(BASE))).code).toBe(0);
      await sql(
        branchDb,
        `UPDATE item SET price = 10 WHERE id IN (1, 2); DELETE FROM item WHERE id = 4; INSERT INTO item (name, price) VALUES ('branch', 5);
         INSERT INTO note (item_id, body) VALUES (5, 'on the new one')`
      );
      await sql(
        BASE,
        "UPDATE item SET price = 20 WHERE id = 2; UPDATE item SET name = 'C' WHERE id = 3; INSERT INTO item (name, price) VALUES ('base', 6)"
      );
    }, 60_000);

    afterAll(async () => {
      for (const dir of [main, worktree]) {
        rmSync(join(dir, "prisma"), { recursive: true });
      }
      execFileSync("git", ["-C", main, "worktree", "remove", "--force", worktree]);
      for (const name of (await dbNames()).filter((db) => db.includes(BASE))) {
        await sql("postgres", `DROP DATABASE "${name}" WITH (FORCE)`);
      }
    });

    it("goes into the database of the checkout it runs in, and says what to run for anything else", async () => {
      const intoBase = `\`branchkit merge prices --worktree ${main}\``;
      const refusals: [string, string[], string][] = [
        [main, [], `say whose changes to bring into ${BASE}: \`branchkit merge <branch>\`\nBranches that have a database: prices`],
        [main, ["nope"], 'branch "nope" has no database to merge'],
        [main, ["main"], "run `branchkit merge main` in that branch's worktree"],
        [hotfix, ["main"], "this worktree has no database of its own to merge"],
        [
          worktree,
          [],
          `say whose changes to bring in: \`branchkit merge main\` brings those of ${BASE} into ${branchDb}\nThe other way round: ${intoBase}`,
        ],
        [worktree, ["prices"], `To bring this branch into ${BASE}: ${intoBase}`],
        [worktree, ["nope"], `Here, \`branchkit merge main\` brings in the changes of ${BASE}`],
        [main, ["prices", "--take", "mine"], "--take mine does not say which side wins"],
        [main, ["prices", "--take", "item:3=base"], "there is no conflict in item:3"],
        [main, ["prices", "--skip", "nope"], "there is no table nope to merge"],
        [main, ["--undo"], `there is no merge into ${BASE} to undo`],
        [main, ["--undo", "prices"], `there is no merge of ${branchDb} into ${BASE} that can be undone`],
        [worktree, ["--undo", "main"], "leave the name out"],
        [main, ["--undo", "--dry-run"], "--undo takes back all of a merge: leave --dry-run out"],
        [main, ["--undo", "--plan", "1a2b3c4d"], "leave --plan out"],
        [main, ["--undo", "--take", "base", "--skip", "item"], "leave --skip, --take out"],
      ];
      for (const [checkout, args, said] of refusals) {
        const { code, err } = await mergeIn(checkout, ...args, "--yes");
        expect({ code, err: err.join("\n") }).toEqual({ code: 2, err: expect.stringContaining(said) });
      }
    });

    it("writes nothing while a conflict is open, and shows how to settle it", async () => {
      const before = await items(BASE);
      const { code, out } = await mergeText(main, true, "prices");
      expect(code).toBe(2);
      const asJson = await mergeIn(main, "prices", "--yes");
      expect(out).toBe(`${branchDb} into ${BASE}: nothing is merged yet

  TABLE  ROWS
  item   1 changed · 1 deleted
  note   1 new

1 conflict. Merge again and say which side wins:

  item 2: both changed it
    COLUMN  BEFORE  BASE  BRANCH
    price   2       20    10
    --take item:2=base  or  --take item:2=branch

  For a whole table: --take item=base. For everything: --take base, or --take branch

1 new row stays in ${branchDb}: an id never changes, and ${BASE} gave out the number already
  item 5  its number is taken

warning: ${stayBehind}
warning: note.item_id seems to hold the id of a row of item that stays behind, in 1 row (5). In ${BASE} that is another row, or none. If it is one, leave the table out with --skip note, or give the column a foreign key

With --plan ${asJson.json.plan}, a merge does only this: it stops when something in it changed since`);
      expect({ code: asJson.code, json: JSON.parse(asJson.out[0]) }).toMatchObject({
        code: 2,
        json: {
          conflicts: [{ choices: ["base", "branch"], key: ["2"], kind: "both-changed", table: "item", take: "item:2", taken: null }],
          from: branchDb,
          into: BASE,
          merged: false,
        },
      });
      // A dry run says the same, and is no failure.
      expect(await mergeIn(main, "prices", "--dry-run")).toMatchObject({ code: 0, json: JSON.parse(asJson.out[0]) });
      expect(await items(BASE)).toBe(before);
    });

    it("asks before it writes, brings over what the branch changed, and can undo it", async () => {
      const before = await items(BASE);
      const settled = ["prices", "--take", "item=branch", "--skip", "note"];
      expect(await mergeIn(main, ...settled)).toMatchObject({
        code: 2,
        json: { error: expect.stringContaining("Pass --yes"), code: "NEEDS_YES", refused: true },
      });
      const declined = await mergeText(main, false, ...settled);
      expect(declined).toMatchObject({ code: 0, out: "" });
      expect(declined.err).toContain(
        `This writes these changes to ${BASE}. \`branchkit merge --undo\` takes them back.\nMerge is experimental. When only this branch has data to keep, \`branchkit promote\` on it is simpler: a copy of it replaces ${BASE}.`
      );
      expect(await items(BASE)).toBe(before);

      const { code, err, out } = await mergeText(main, true, ...settled);
      expect({ code, out }).toEqual({
        code: 0,
        out: `merged ${branchDb} into ${BASE}: 0 of 1 new row came over

  TABLE  ROWS
  item   2 changed · 1 deleted

1 conflict settled:
  item 2  the branch wins

1 new row stays in ${branchDb}: an id never changes, and ${BASE} gave out the number already
  item 5  its number is taken

warning: ${stayBehind}`,
      });
      expect(err).toContain("note: --skip holds for this merge only.");
      expect(await items(BASE)).toBe("1 a 10, 2 b 10, 3 C 3, 5 base 6");
      expect(await comment(BASE)).toMatchObject({ mergedFrom: branchDb });

      const again = await mergeText(main, true, ...settled.filter((arg) => !/take|branch$/.test(arg)));
      expect(again.out).toContain(`nothing merged from ${branchDb} into ${BASE}: 0 of 1 new row came over\n`);

      // Whoever drops the branch's database is told, also when nobody is asked.
      const warning = `1 row is only in ${branchDb}: the last merge into ${BASE} left it behind`;
      for (const command of ["rm", "reset"]) {
        const asked: string[] = [];
        const io: Io = {
          color: false,
          confirm: (message) => {
            asked.push(message);
            return Promise.resolve(false);
          },
          err: (line) => asked.push(line),
          out: () => {},
        };
        await runCli([command, "--worktree", worktree, "--url", uriFor(BASE)], io);
        expect(asked).toEqual([`warning: ${warning}`, expect.stringMatching(/^This (?:DROP|REPLACE)S database/), "aborted"]);
      }

      const taken = [{ deleted: 1, inserted: 0, table: "item", updated: 2 }];
      expect(await mergeIn(main, "--list")).toMatchObject({
        code: 0,
        json: { merges: [{ from: branchDb, into: BASE, mergedAt: expect.any(String), tables: taken }] },
      });
      expect(await mergeIn(main, "--undo", "--yes")).toMatchObject({
        code: 0,
        json: { from: branchDb, into: BASE, tables: [{ deleted: 0, inserted: 1, table: "item", updated: 2 }], undone: true },
      });
      expect(await items(BASE)).toBe(before);
    });

    it("takes a side for a conflict that is only there while another one is open", async () => {
      await sql(branchDb, "INSERT INTO item (id, name, price) VALUES (4, 'd', 40); INSERT INTO tag VALUES (4, 'x')");
      await sql(BASE, "DELETE FROM item WHERE id = 4");
      try {
        const open = await mergeIn(main, "prices", "--dry-run");
        expect(open.json).toMatchObject({ conflicts: [{ take: "item:2" }, { take: "item:4" }, { take: "tag:4/x" }] });
        const takes = ["--take", "item=branch", "--take", "tag:4/x=branch"];
        expect(await mergeIn(main, "prices", "--dry-run", ...takes)).toMatchObject({
          code: 0,
          json: {
            conflicts: [{ take: "item:2" }, { take: "item:4" }],
            tables: [{ inserted: 1, table: "item" }, {}, { inserted: 1, table: "tag" }],
          },
        });
        expect(await mergeIn(main, "prices", "--dry-run", ...takes, "--take", "tag:4/y=base")).toMatchObject({ code: 2 });
      } finally {
        await sql(branchDb, "DELETE FROM item WHERE id = 4");
        await sql(BASE, "INSERT INTO item VALUES (4, 'd', 4)");
      }
    });

    it("does not take the database of another branch, whose name makes the same one", async () => {
      const paths = ["x-y", "x_y"].map((name) => join(tmp, `twin-${name}`));
      for (const [i, name] of ["twin/x-y", "twin/x_y"].entries()) {
        execFileSync("git", ["-C", main, "worktree", "add", "-q", "-b", name, paths[i]]);
      }
      try {
        expect((await cli("new", "--worktree", paths[0], "--url", uriFor(BASE))).code).toBe(0);
        expect((await mergeIn(main, "twin/x-y", "--dry-run")).code).toBe(0);
        const { code, err } = await mergeIn(main, "twin/x_y", "--dry-run");
        expect({ code, err: err.join("\n") }).toEqual({
          code: 2,
          err: expect.stringContaining('branch "twin/x_y" has no database to merge'),
        });
      } finally {
        await cli("rm", "--worktree", paths[0], "--url", uriFor(BASE), "--yes");
        for (const path of paths) {
          execFileSync("git", ["-C", main, "worktree", "remove", "--force", path]);
        }
      }
    });

    it("does not write to a branch database that is protected", async () => {
      const change = async (verb: "protect" | "unprotect"): Promise<void> => {
        expect(await cli(verb, "--worktree", worktree, "--url", uriFor(BASE))).toMatchObject({ code: 0, json: { database: branchDb } });
      };
      await change("protect");
      try {
        const { code, err } = await mergeIn(worktree, "main", "--take", "branch", "--yes");
        expect({ code, err: err.join("\n") }).toEqual({ code: 2, err: expect.stringContaining("it is protected") });
        expect((await mergeIn(worktree, "main", "--dry-run")).code).toBe(0);
      } finally {
        await change("unprotect");
      }
    });

    it("takes the name of a database, for a worktree without a branch", async () => {
      execFileSync("git", ["-C", worktree, "checkout", "-q", "--detach"]);
      try {
        const { err } = await mergeIn(main);
        expect(err.join("\n")).toContain(`Branches that have a database: ${branchDb}`);
        expect(await mergeIn(main, branchDb, "--dry-run")).toMatchObject({ code: 0, json: { from: branchDb, into: BASE } });
      } finally {
        execFileSync("git", ["-C", worktree, "checkout", "-q", "prices"]);
      }
    });

    it("remembers --skip in the saved setup, and says so", async () => {
      const saved = join(main, ".git", "branchkit.json");
      writeSettings(saved, { envKey: "DATABASE_URL", url: uriFor(BASE) });
      try {
        expect((await mergeText(main, false, "prices", "--take", "branch", "--skip", "note")).code).toBe(0);
        expect(readSettings(saved)?.merge, "what was not merged is not remembered").toBeUndefined();
        const first = await mergeIn(main, "prices", "--take", "branch", "--skip", "item,note", "--yes");
        expect(first).toMatchObject({ code: 0, json: { conflicts: [], tables: [] } });
        expect(first.err).toContain(
          "note: --skip is remembered in .git/branchkit.json, until `branchkit config --forget <table>`. To give it to your team: `branchkit config --share`"
        );
        const second = await mergeIn(main, "prices", "--yes");
        expect(second).toMatchObject({ code: 0, json: { conflicts: [], tables: [] } });
        expect(second.err).toContain(
          "note: with --skip item --skip note, as remembered in .git/branchkit.json. `branchkit config --forget <table>` ends that"
        );
      } finally {
        rmSync(saved);
      }
    });

    it("brings what the base changed into a branch", async () => {
      const { err } = await mergeText(worktree, false, "main", "--take", "item:2=branch");
      expect(err).toContain(
        `This writes these changes to ${branchDb}. \`branchkit merge --undo\` takes them back.\nMerge is experimental.`
      );
      expect(err).not.toContain("branchkit promote");
      const result = await mergeIn(worktree, "main", "--take", "item:2=branch", "--yes");
      expect(result).toMatchObject({ code: 0, json: { from: BASE, into: branchDb, tables: [{ inserted: 0, table: "item", updated: 1 }] } });
      expect(await items(branchDb)).toBe("1 a 10, 2 b 10, 3 C 3, 5 branch 5");
      expect((await mergeIn(worktree, "--undo", "--yes")).code).toBe(0);
      expect(await items(branchDb)).toBe("1 a 10, 2 b 10, 3 c 3, 5 branch 5");
    });

    it("wants the same migrations on both sides, and runs them on what the branch began with", async () => {
      const statement = "ALTER TABLE item ADD COLUMN stock int NOT NULL DEFAULT 0";
      const name = "20260301000000_stock";
      await migrate(name, statement, [worktree]);
      await sql(branchDb, "UPDATE item SET stock = 7 WHERE id = 3");
      const refused = await mergeIn(main, "prices", "--yes");
      expect(refused.code).toBe(2);
      expect(refused.err.join("\n")).toContain(
        `${BASE} lacks migrations that ${branchDb} has: ${name}\nMerge the code first and run \`branchkit run -- npx prisma migrate deploy\` in ${main}, then merge the data`
      );

      await migrate(name, statement, [main]);
      const merged = await mergeIn(main, "prices", "--take", "base", "--yes");
      expect(merged.err).toContain(`→ run ${name} on the data the branch began with`);
      expect(merged).toMatchObject({
        code: 0,
        json: { merged: true, tables: [{ deleted: 1, inserted: 0, table: "item", updated: 2 }, {}] },
      });
      expect(await sql(BASE, "SELECT id, name, price, stock FROM item ORDER BY id")).toEqual([
        { id: 1, name: "a", price: 10, stock: 0 },
        { id: 2, name: "b", price: 20, stock: 0 },
        { id: 3, name: "C", price: 3, stock: 7 },
        { id: 5, name: "base", price: 6, stock: 0 },
      ]);
    });

    it("says how to run a migration that Drizzle passes over, as the database has a newer one", async () => {
      const [repo, checkout, base] = [join(tmp, "drizzle"), join(tmp, "drizzle-sale"), "e2e_drizzle"];
      const branch = `${defaultNamingForBase(base).devDbPrefix}sale`;
      const statement = (tag: string): string => `CREATE TABLE "${tag}" (id serial PRIMARY KEY)`;
      const record = (tag: string, when: number): string =>
        `INSERT INTO drizzle.__drizzle_migrations (hash, created_at) VALUES ('${createHash("sha256").update(statement(tag)).digest("hex")}', ${when})`;
      const inCode = (path: string, migrations: Array<[string, number]>): void => {
        mkdirSync(join(path, "drizzle", "meta"), { recursive: true });
        const entries = migrations.map(([tag, when], idx) => ({ idx, tag, when }));
        writeFileSync(join(path, "drizzle", "meta", "_journal.json"), JSON.stringify({ entries }));
        for (const [tag] of migrations) {
          writeFileSync(join(path, "drizzle", `${tag}.sql`), statement(tag));
        }
      };
      const run = (db: string, tag: string, when: number): Promise<unknown> => sql(db, `${statement(tag)}; ${record(tag, when)}`);
      const merge = (path: string, name: string): ReturnType<typeof cli> =>
        cli("merge", name, "--worktree", path, "--url", uriFor(base), "--yes");

      execFileSync("git", ["init", "-qb", "main", repo]);
      const author = ["-c", "user.name=t", "-c", "user.email=t@example.com"];
      execFileSync("git", ["-C", repo, ...author, "commit", "-q", "--allow-empty", "-m", "init"]);
      execFileSync("git", ["-C", repo, "worktree", "add", "-q", "-b", "sale", checkout]);
      inCode(repo, [["0000_init", 10]]);
      inCode(checkout, [["0000_init", 10]]);
      await sql("postgres", `CREATE DATABASE "${base}"`);
      await sql(
        base,
        "CREATE SCHEMA drizzle; CREATE TABLE drizzle.__drizzle_migrations (id serial PRIMARY KEY, hash text, created_at bigint)"
      );
      await run(base, "0000_init", 10);
      expect((await cli("new", "--worktree", checkout, "--url", uriFor(base))).code).toBe(0);

      // Both sides have one that is older than the newest one of the other.
      const [sale, tax, cart] = [["0001_sale", 20] as const, ["0001_tax", 30] as const, ["0002_cart", 40] as const];
      await run(branch, ...sale);
      await run(branch, ...cart);
      await run(base, ...tax);
      for (const path of [repo, checkout]) {
        inCode(path, [["0000_init", 10], [...sale], [...tax], [...cart]]);
      }
      const psql = ([tag, when]: readonly [string, number]): string =>
        `\`branchkit run -- psql -1 -v ON_ERROR_STOP=1 -f drizzle/${tag}.sql -c "${record(tag, when)}"\``;
      const why = (tag: string, db: string): string =>
        `\`npx drizzle-kit migrate\` never runs ${tag} on ${db}, which already has a newer migration. The psql command runs and records what it leaves out`;
      const refused = await merge(repo, "sale");
      expect(refused.code).toBe(2);
      expect(refused.err.join("\n")).toContain(
        [
          `${base} lacks migrations that ${branch} has: 0001_sale, 0002_cart`,
          `Merge the code first and run ${psql(sale)} and then \`branchkit run -- npx drizzle-kit migrate\` in ${repo}, then merge the data`,
          why("0001_sale", base),
          `${branch} lacks migrations that ${base} has: 0001_tax`,
          `Merge the main branch into the code of ${checkout} and run ${psql(tax)} there, then merge the data`,
          why("0001_tax", branch),
        ].join("\n")
      );

      await run(base, ...sale);
      await run(base, ...cart);
      await run(branch, ...tax);
      await sql(branch, 'INSERT INTO "0001_sale" DEFAULT VALUES');
      expect(await merge(repo, "sale")).toMatchObject({ code: 0, json: { tables: [{ inserted: 1, table: "0001_sale" }] } });
      // Later tests list what is on this server.
      for (const db of (await dbNames()).filter((name) => name.includes(base))) {
        await sql("postgres", `DROP DATABASE "${db}"`);
      }
    });

    it("asks before it settles a conflict, also when that changes no row, and can undo it", async () => {
      const flags = ["prices", "--skip", "note"];
      expect((await mergeIn(main, ...flags, "--take", "base", "--yes")).code).toBe(0);
      await sql(branchDb, "UPDATE item SET price = 11 WHERE id = 1");
      await sql(BASE, "UPDATE item SET price = 12 WHERE id = 1");
      const declined = await mergeText(main, false, ...flags, "--take", "base");
      expect(declined).toMatchObject({ code: 0, out: "" });
      expect(declined.err).toContain("1 conflict settled:\n  item 1  the base wins");
      expect((await mergeText(main, true, ...flags, "--take", "base")).out).toContain(
        `merged ${branchDb} into ${BASE}: 0 of 1 new row came over\n\n1 conflict settled:`
      );
      expect((await mergeIn(main, ...flags, "--dry-run")).json).toMatchObject({ conflicts: [], tables: [] });
      expect((await mergeIn(main, "--undo", "--yes")).code).toBe(0);
      expect((await mergeIn(main, ...flags, "--dry-run")).json).toMatchObject({ conflicts: [{ take: "item:1" }], tables: [] });
    });

    it("undoes a merge for a checkpoint too that was saved after it", async () => {
      const at = ["--worktree", worktree, "--url", uriFor(BASE)];
      await sql(branchDb, "UPDATE item SET price = 33 WHERE id = 3");
      const changes = (): Promise<unknown[]> =>
        Promise.all([mergeIn(main, "prices", "--dry-run"), mergeIn(worktree, "main", "--dry-run")]).then((runs) =>
          runs.map(({ json }) => json)
        );
      const before = await changes();
      expect(before).toMatchObject([{ tables: [{ table: "item", updated: 1 }] }, { conflicts: [{ take: "item:1" }] }]);
      expect((await mergeIn(main, "prices", "--take", "base", "--yes")).code).toBe(0);
      expect((await cli("checkpoint", "save", "after", ...at)).code).toBe(0);
      expect((await mergeIn(main, "--undo", "--yes")).code).toBe(0);
      expect((await cli("checkpoint", "restore", "after", ...at, "--yes")).code).toBe(0);
      // What was undone in the base is a change of the branch again, not one that the base took back.
      expect(await changes()).toEqual(before);
      expect((await cli("checkpoint", "rm", "after", ...at, "--yes")).code).toBe(0);
    });

    it("undoes a merge for a checkpoint too when the branch has another copy of what it began with since", async () => {
      const at = ["--worktree", worktree, "--url", uriFor(BASE)];
      await sql(branchDb, "INSERT INTO note (body) VALUES ('kept')");
      const kept = (): Promise<unknown[]> => sql(branchDb, "SELECT body FROM note WHERE body = 'kept'");
      expect((await mergeIn(main, "prices", "--take", "base", "--yes")).code).toBe(0);
      expect((await cli("checkpoint", "save", "after", ...at)).code).toBe(0);
      // A merge only writes to a copy that no checkpoint has, so this makes one, also when it changes nothing.
      expect((await mergeIn(main, "prices", "--dry-run")).code).toBe(0);
      expect((await mergeIn(main, "--undo", "--yes")).code).toBe(0);
      expect((await cli("checkpoint", "restore", "after", ...at, "--yes")).code).toBe(0);
      expect((await mergeIn(worktree, "main", "--take", "branch", "--yes")).code).toBe(0);
      expect(await kept()).toHaveLength(1);
      const { tables } = (await mergeIn(main, "prices", "--take", "base", "--dry-run")).json as { tables: unknown[] };
      expect(tables).toContainEqual({ deleted: 0, inserted: 1, table: "note", updated: 0 });
      expect((await cli("checkpoint", "rm", "after", ...at, "--yes")).code).toBe(0);
    });

    it("asks before the work of a branch goes when a promote put a base without it in place", async () => {
      const older = join(tmp, "older");
      execFileSync("git", ["-C", main, "worktree", "add", "-q", "-b", "older", older]);
      cpSync(join(main, "prisma"), join(older, "prisma"), { recursive: true });
      const promote = (checkout: string): ReturnType<typeof cli> => cli("promote", "--yes", "--worktree", checkout, "--url", uriFor(BASE));
      try {
        expect((await cli("new", "--worktree", older, "--url", uriFor(BASE))).code).toBe(0);
        await sql(branchDb, "INSERT INTO note (body) VALUES ('of the branch')");
        expect((await mergeIn(main, "prices", "--take", "base", "--yes")).code).toBe(0);
        expect((await promote(older)).code).toBe(0);

        const asked = await mergeText(worktree, true, "main");
        expect(asked.code).toBe(2);
        expect(asked.out).toContain(": the base was replaced, and does not have it\n    --take note:");
        expect(asked.out).toContain(`warning: ${BASE} was replaced since ${branchDb} was merged into it`);
        expect(await sql(branchDb, "SELECT body FROM note WHERE body = 'of the branch'")).toHaveLength(1);

        // Of the branch's own promote it knows that the base has it all.
        expect((await promote(worktree)).code).toBe(0);
        expect((await mergeIn(worktree, "main", "--yes")).json).toMatchObject({ conflicts: [], tables: [], warnings: [] });
      } finally {
        await cli("rm", "--worktree", older, "--url", uriFor(BASE), "--yes");
        execFileSync("git", ["-C", main, "worktree", "remove", "--force", older]);
      }
    }, 60_000);

    it("leaves no copy of what the branch began with once that is dropped", async () => {
      await sql(branchDb, "UPDATE item SET price = 34 WHERE id = 3");
      // The plan is for who reads along: with --json, stdout only has the refusal.
      expect(await mergeIn(main, "prices", "--take", "base")).toMatchObject({
        code: 2,
        json: { error: expect.stringContaining("Pass --yes"), code: "NEEDS_YES", refused: true },
        out: { length: 1 },
      });
      expect((await mergeIn(main, "prices", "--take", "base", "--yes")).code).toBe(0);
      expect(await starts()).toHaveLength(1);
      expect((await cli("rm", "--worktree", worktree, "--url", uriFor(BASE), "--yes")).code).toBe(0);
      expect(await starts()).toEqual([]);
      expect((await mergeIn(main, "--undo", "--yes")).err.join("\n")).toContain(
        `${branchDb}, whose changes were merged into ${BASE}, is gone`
      );
    });
  });

  it("--json never asks: without --yes, what loses data only says what it would do", async () => {
    const before = await dbNames();
    const lossy = [
      ["This DROPS database", "rm"],
      ["This REPLACES database", "reset"],
      ["This REPLACES \\S+ with a copy of", "promote"],
      ["This ROLLS BACK database", "checkpoint", "restore", "before"],
      ["This DROPS checkpoint", "checkpoint", "rm", "before"],
    ];
    for (const [question, ...command] of lossy) {
      const { code, json, out } = await cli(...command, "--worktree", feature);
      expect({ code, json, objects: out.length }, command.join(" ")).toEqual({
        code: 2,
        json: {
          error: expect.stringMatching(new RegExp(`^nothing is done yet\\. ${question}.* Pass --yes`)),
          code: "NEEDS_YES",
          refused: true,
        },
        objects: 1,
      });
    }
    expect(await dbNames()).toEqual(before);
  }, 60_000);

  it("rm: drops the database together with its checkpoints", async () => {
    const result = await cli("rm", "--yes", "--worktree", feature);

    expect(result.code, result.err.join("\n")).toBe(0);
    expect(result.json).toEqual({ checkpoints: ["before"], database: FEATURE_DB, dropped: true });
    const names = await dbNames();
    expect(names).not.toContain(FEATURE_DB);
    expect(names).not.toContain(CHECKPOINT_DB);
    // Other branches still began with the old snapshots that are left.
    const { startCopies } = (await cli("tree", "--worktree", hotfix)).json as { startCopies: Array<{ name: string; usedBy: string[] }> };
    expect(startCopies.map(({ name }) => name)).toEqual(names.filter((name) => name.startsWith("start_")).sort());
    expect(startCopies.every(({ usedBy }) => usedBy.length > 0 && !usedBy.includes(FEATURE_DB))).toBe(true);
    expect(names).toContain("e2e_app");
  }, 60_000);

  it("rm, reset and checkpoint save: say so when there is no database, and create none", async () => {
    const again = await cli("rm", "--yes", "--worktree", feature);
    expect(again).toMatchObject({ code: 0, json: { checkpoints: [], database: null, dropped: false } });

    const reset = await cli("reset", "--yes", "--worktree", feature);
    expect(reset.code).toBe(2);
    expect(reset.err.join("\n")).toMatch(/no database of its own to reset — `branchkit new`/);
    const save = await cli("checkpoint", "save", "x", "--worktree", feature);
    expect(save.code).toBe(2);
    expect(save.err.join("\n")).toMatch(/no database of its own to checkpoint/);
    expect(await dbNames()).not.toContain(FEATURE_DB);

    const primary = join(tmp, "repo");
    expect(await cli("rm", "--yes", "--worktree", primary)).toMatchObject({ code: 0, json: { database: null, dropped: false } });
    for (const verb of ["save", "restore", "rm"]) {
      const refused = await cli("checkpoint", verb, "x", "--yes", "--worktree", primary);
      expect(refused.code).toBe(2);
      expect(refused.err.join("\n")).toMatch(/primary checkout works on the base database e2e_app, which has no checkpoints/);
    }
    expect(await cli("checkpoint", "ls", "--worktree", primary)).toMatchObject({ code: 0, json: { checkpoints: [] } });
  }, 60_000);

  const settingsFile = (): string => join(tmp, "repo", ".git", "branchkit.json");

  it("init: cancelling saves nothing", async () => {
    const { frames, saved } = await guided(key("q"), { worktree: feature });

    expect(saved).toBe(false);
    expect(frames.join("")).toContain("Use this setup?");
    expect(existsSync(settingsFile())).toBe(false);
  });

  it("init: one Enter accepts what was detected, saves it and builds the snapshot", async () => {
    await sql("postgres", `DROP DATABASE IF EXISTS "${NAMING.snapshotDbName}"`);
    const { frames, out, saved } = await guided(key("return"), { worktree: feature });

    expect(saved).toBe(true);
    expect(frames.join("")).toContain("from your env file");
    expect(out.join("\n")).toContain(`Built the first snapshot, ${NAMING.snapshotDbName}`);
    expect(await dbNames()).toContain(NAMING.snapshotDbName);
    expect(JSON.parse(readFileSync(settingsFile(), "utf8"))).toMatchObject({ injection: { autoDetect: true }, url: uriFor("e2e_app") });
  }, 60_000);

  it("init: offers the agent skill and its commands once, then the note, and writes each only on yes", async () => {
    rmSync(join(tmp, "home"), { force: true, recursive: true });
    const agentsFile = join(feature, "AGENTS.md");
    const committed = readFileSync(agentsFile, "utf8");
    try {
      const skipped = await guided(key("return", "return", "down", "down", "return"), { worktree: feature });
      expect([skipped.saved, skillInstalled(), commandsAllowed()]).toEqual([true, false, false]);

      rmSync(agentsFile);
      writeFileSync(join(feature, "CLAUDE.md"), "# Claude\n");
      const declined = await guided(key("return", "down", "return", "down", "return"), { worktree: feature });
      expect(declined.frames.join("")).toContain("Add a note to CLAUDE.md?");
      expect([skillInstalled(), commandsAllowed(), readFileSync(join(feature, "CLAUDE.md"), "utf8")]).toEqual([true, false, "# Claude\n"]);

      const { frames, out } = await guided(key("return", "return", "return"), { worktree: feature });
      expect(frames.join("")).toContain("allow its safe commands");
      expect(out.join("\n")).toContain("Added the database note to CLAUDE.md");
      expect(commandsAllowed()).toBe(true);
      expect(readFileSync(join(feature, "CLAUDE.md"), "utf8")).toBe(`# Claude\n\n${AGENT_NOTE}\n`);

      const again = await guided(key("return"), { worktree: feature });
      expect(again.frames.join("")).not.toMatch(/AI coding agent|Add a note/);
    } finally {
      rmSync(join(feature, "CLAUDE.md"), { force: true });
      writeFileSync(agentsFile, committed);
    }
  }, 60_000);

  it("init: the saved base beats a $DATABASE_URL that a worktree's env file leaked into the shell", async () => {
    await cli("new", "--worktree", feature);
    vi.stubEnv("DATABASE_URL", uriFor(FEATURE_DB));
    const result = await cli("new", "--worktree", feature);
    vi.stubEnv("DATABASE_URL", "");
    expect(result.code, result.err.join("\n")).toBe(0);
    expect(result.json).toMatchObject({ database: FEATURE_DB });
  }, 60_000);

  it("init: skips a leaked branch URL in $DATABASE_URL when detecting the base", async () => {
    rmSync(settingsFile());
    vi.stubEnv("DATABASE_URL", uriFor(FEATURE_DB));
    const result = await cli("init", "--no-snapshot", "--worktree", feature);
    vi.stubEnv("DATABASE_URL", "");
    expect(result.code, result.err.join("\n")).toBe(0);
    expect(result.json).toMatchObject({ base: "e2e_app", snapshotBuilt: false });
  });

  it("init: changes the base from the server's list, the env file and the variable, which every command then uses", async () => {
    await sql("postgres", 'CREATE DATABASE "e2e_other"');
    await sql("e2e_other", "CREATE TABLE thing (id int)");
    const { frames, saved } = await guided(
      [
        // Base database: the one after e2e_app, then yes to what the switch leaves behind.
        ...key("e", "return", "down", "return", "return"),
        // Back in the menu, on Done: up to Env file, then Another file.
        ...key("up", "up", "up", "up", "return", "down", "down", "down", "down", "return"),
        clear,
        ...type(".env.test.local"),
        ...key("return"),
        ...key("up", "up", "up", "return"),
        clear,
        ...type("PG_URL"),
        ...key("return", "return", "return"),
      ],
      { worktree: feature }
    );

    const list = frames.find((frame) => frame.includes("Which database do your branches start from?")) ?? "";
    expect(list).toMatch(/❯ e2e_app +[\d.]+ MB, 1 tables?/);
    expect(list).toContain("e2e_other");
    // Copies Branchkit made are not bases.
    expect(list).not.toContain(NAMING.snapshotDbName);
    expect(list).not.toContain(FEATURE_DB);
    expect(frames.find((frame) => frame.includes("Keep this setup?"))).toContain("current setup, saved in ");
    const left = frames.find((frame) => frame.includes("This leaves the databases of e2e_app behind")) ?? "";
    expect(left).toMatch(new RegExp(`${NAMING.snapshotDbName}, \\d+ branch databases? and \\d+ kept snapshots? \\([\\d.]+ MB\\)`));
    expect(left).toContain("They stay on the server, but Branchkit no longer lists them.");
    const menu = frames.findLast((frame) => frame.includes("What do you want to change?")) ?? "";
    expect(menu).toMatch(/pg tools +version \d+/);
    expect(menu).toMatch(/Remote hosts +refused/);
    expect(saved).toBe(true);

    const created = await cli("new", "--worktree", feature);
    const db = "e2e_other_dev_feature";
    expect(created.code, created.err.join("\n")).toBe(0);
    expect(created.json).toMatchObject({ database: db, envFile: join(feature, ".env.test.local") });
    expect(readFileSync(join(feature, ".env.test.local"), "utf8")).toBe(`PG_URL=${uriFor(db)}\n`);

    // Cancelling the switch back keeps the base; a plain `init --url` says what it leaves in one line.
    const kept = await guided(key("e", "return", "up", "return", "down", "return", "escape", "escape", "q"), { worktree: feature });
    expect(kept.frames.join("")).toContain("This leaves the databases of e2e_other behind");
    expect(JSON.parse(readFileSync(settingsFile(), "utf8"))).toMatchObject({ url: uriFor("e2e_other") });
    // A base that --url names is a switch too: Enter on the summary says what it leaves before it saves.
    const flagged = await guided(key("return", "down", "return", "q"), { url: uriFor("e2e_app"), worktree: feature });
    expect(flagged.frames.join("")).toContain("This leaves the databases of e2e_other behind");
    expect(flagged.frames.join("")).not.toContain("current setup, saved in");
    expect(flagged.saved).toBe(false);
    expect(JSON.parse(readFileSync(settingsFile(), "utf8"))).toMatchObject({ url: uriFor("e2e_other") });
    const out: string[] = [];
    clearGitCaches();
    await runCli(["init", "--no-snapshot", "--url", uriFor("e2e_app"), "--worktree", feature], {
      color: false,
      confirm: () => Promise.resolve(false),
      err: () => undefined,
      out: (line) => out.push(line),
    });
    expect(out.join("\n")).toMatch(
      /Left behind, of e2e_other: e2e_other_snapshot and 1 branch database \([\d.]+ MB\)\. They stay on the server/
    );
    await cli("init", "--no-snapshot", "--url", uriFor("e2e_other"), "--worktree", feature);

    await cli("rm", "--yes", "--worktree", feature);
    await sql("postgres", 'DROP DATABASE "e2e_other_snapshot"');
    await sql("postgres", 'DROP DATABASE "e2e_other"');
    rmSync(join(feature, ".env.test.local"));
  }, 90_000);

  it("init: remote hosts are allowed only on a yes in the change menu, and refused again on a no", async () => {
    await cli("init", "--no-snapshot", "--url", uriFor("e2e_app"), "--worktree", feature);
    const allowed = await guided(key("e", "down", "down", "down", "down", "return", "down", "return", "return", "return"), {
      worktree: feature,
    });
    expect(allowed.frames.join("")).toContain("Allow it only for a server whose data you can lose.");
    expect(allowed.frames.findLast((frame) => frame.includes("What do you want to change?"))).toMatch(/Remote hosts +allowed/);
    expect(JSON.parse(readFileSync(settingsFile(), "utf8"))).toMatchObject({ allowRemote: true });

    await guided(key("e", "down", "down", "down", "down", "return", "up", "return", "return", "return"), { worktree: feature });
    expect(JSON.parse(readFileSync(settingsFile(), "utf8"))).not.toHaveProperty("allowRemote");
  }, 60_000);

  it("init: shows why a connection fails and only saves once it works", async () => {
    rmSync(settingsFile(), { force: true });
    const wrong = new URL(uriFor("e2e_app"));
    wrong.port = "1";
    const { frames, saved } = await guided(
      [
        ...key("return", "e", "return"),
        clear,
        ...type(uriFor("nope")),
        ...key("return"),
        clear,
        ...type(uriFor("e2e_app")),
        ...key("return", "return", "return"),
      ],
      {
        url: wrong.toString(),
        worktree: feature,
      }
    );

    const drawn = frames.join("");
    expect(drawn).toMatch(/Could not connect to Postgres at localhost:1/);
    expect(drawn).toContain('There is no database "nope" on this server.');
    expect(saved).toBe(true);
    expect(JSON.parse(readFileSync(settingsFile(), "utf8"))).toMatchObject({ url: uriFor("e2e_app") });
  }, 60_000);

  it("init: a URL that names no database, or the server's own, lists what is on that server", async () => {
    // Past e2e_app, other-app and the container's own `test` database, to "Another server, enter a URL".
    const another = key("down", "down", "down", "return");
    const { frames, saved } = await guided(
      [
        ...key("e", "return"),
        ...another,
        clear,
        ...type(uriFor("postgres")),
        ...key("return"),
        ...another,
        clear,
        ...type(uriFor("")),
        ...key("return"),
        ...another,
        clear,
        ...type(uriFor(NAMING.snapshotDbName)),
        ...key("return", "escape", "q", "q"),
      ],
      { worktree: feature }
    );

    const at = (text: string, from = 0): number => frames.findIndex((frame, index) => index >= from && frame.includes(text));
    const picker = "Which database do your branches start from?";
    const own = at(`${uriFor("postgres")} \r\n`);
    const bare = at(`${uriFor("")} \r\n`, own + 1);
    expect(own).toBeGreaterThan(0);
    expect(at(picker, own)).toBeGreaterThan(own);
    expect(bare).toBeGreaterThan(own);
    expect(at(picker, bare)).toBeGreaterThan(bare);
    // The server's own database is no choice while it is empty.
    expect(frames[at(picker, bare)]).not.toMatch(/\n[❯ ] postgres/);
    expect(frames.join("")).toContain(`"${NAMING.snapshotDbName}" is a snapshot or backup that Branchkit made, not your base.`);
    expect(saved).toBe(false);

    // An app that keeps its tables there (Supabase's local setup) can branch from it.
    await sql("postgres", "CREATE TABLE app_table (id int)");
    const withTables = await guided(key("e", "return", "q", "q"), { worktree: feature });
    await sql("postgres", "DROP TABLE app_table");
    expect(withTables.frames.join("")).toMatch(/\n {2}postgres +[\d.]+ MB, 1 table/);
  }, 60_000);

  it("init: a database with a name no branch can be derived from is refused in words when picked", async () => {
    rmSync(settingsFile(), { force: true });
    const { frames, saved } = await guided(key("e", "return", "down", "return", "return", "q", "q"), { worktree: feature });

    expect(frames.join("")).toMatch(/\n {2}other-app /);
    expect(frames.join("")).toContain('invalid baseDbName: "other-app"');
    expect(saved).toBe(false);
    expect(existsSync(settingsFile())).toBe(false);
  }, 60_000);

  it("new: writes the env file the setup names in a folder, also when run from that folder", async () => {
    const inside = join(feature, "apps", "web");
    mkdirSync(inside, { recursive: true });
    writeFileSync(join(inside, ".gitignore"), "*\n");
    rmSync(settingsFile(), { force: true });
    const init = await cli("init", "--url", uriFor("e2e_app"), "--env-path", "apps/web/.env.local", "--worktree", feature);
    expect(init.code, init.err.join("\n")).toBe(0);

    const result = await cli("new", "--worktree", inside);
    expect(result.code, result.err.join("\n")).toBe(0);
    expect(result.json.envFile).toBe(join(inside, ".env.local"));
    expect(readFileSync(join(inside, ".env.local"), "utf8")).toContain("DATABASE_URL=");
    rmSync(join(feature, "apps"), { recursive: true });
    rmSync(settingsFile());
  }, 60_000);

  it("init: offers to keep an env file that git would pick up out of git, in the repo's own exclude file", async () => {
    rmSync(settingsFile(), { force: true });
    const exclude = join(tmp, "repo", ".git", "info", "exclude");
    const before = existsSync(exclude) ? readFileSync(exclude, "utf8") : null;
    const question = "Keep config/db.env out of git?";

    mkdirSync(join(feature, "config"));
    // Env file, Another file; then accept the summary and decline the offer.
    const declined = await guided(
      [
        ...key("e", "down", "return", "down", "down", "down", "down", "return"),
        ...type("config/db.env"),
        ...key("return", "return", "return", "down", "return"),
      ],
      { worktree: feature }
    );
    expect(declined.saved).toBe(true);
    expect(declined.frames.join("")).toContain(question);
    expect(existsSync(exclude) ? readFileSync(exclude, "utf8") : null).toBe(before);

    // Run from a folder inside the worktree: the file is still the worktree's.
    const inside = join(feature, "apps", "web");
    mkdirSync(inside, { recursive: true });
    const nested = await guided(key("return", "return"), { worktree: inside });
    expect(readFileSync(exclude, "utf8")).toBe(`${before ?? ""}/config/db.env\n`);
    expect(nested.out.join("\n")).toContain(`Git now ignores config/db.env, by a line in ${exclude}`);
    rmSync(join(feature, "apps"), { recursive: true });
    // Asked about again, the cursor is on the file in use: Enter keeps it.
    const kept = await guided(key("e", "down", "return", "return", "return", "return", "return"), { worktree: feature });
    expect(kept.saved).toBe(true);
    expect(JSON.parse(readFileSync(settingsFile(), "utf8"))).toMatchObject({ injection: { targetFile: "config/db.env" } });
    rmSync(join(feature, "config"), { recursive: true });
    const gone = await cli("new", "--worktree", feature);
    expect(gone.code).toBe(2);
    expect(gone.err.join("\n")).toMatch(/folder of config\/db\.env does not exist/);
    mkdirSync(join(feature, "config"));
    expect(execFileSync("git", ["-C", feature, "check-ignore", "config/db.env"], { encoding: "utf8" }).trim()).toBe("config/db.env");

    const again = await guided(key("return"), { worktree: feature });
    expect(again.frames.join("")).toContain("ignored by git");
    expect(again.frames.join("")).not.toContain(question);

    if (before === null) {
      rmSync(exclude);
    } else {
      writeFileSync(exclude, before);
    }
    rmSync(settingsFile());
  }, 60_000);

  it("init off a terminal: takes flags, and refuses what it can't use without saving", async () => {
    rmSync(settingsFile(), { force: true });
    execFileSync("git", ["-C", feature, "add", "-f", "--intent-to-add", ".env.local"]);
    const tracked = await cli("init", "--env-path", ".env.local", "--worktree", feature);
    execFileSync("git", ["-C", feature, "reset", "-q"]);
    const gits = await cli("init", "--env-path", ".git/config", "--worktree", join(tmp, "repo"));
    const missing = await cli("init", "--url", uriFor("nope"), "--worktree", feature);
    const remote = await cli("init", "--url", "postgres://db.example.com/app", "--worktree", feature);
    const unsafe = await cli("init", "--url", uriFor("other-app"), "--worktree", feature);
    const config = await cli("config", "--url", uriFor("other-app"), "--worktree", feature);

    expect([tracked.code, gits.code, missing.code, remote.code, unsafe.code]).toEqual([2, 2, 2, 2, 2]);
    expect(unsafe.err.join("\n")).toMatch(/other-app/);
    expect(config).toMatchObject({ code: 0, json: { branchDatabases: null, refused: expect.stringContaining("other-app") } });
    expect(tracked.err.join("\n")).toMatch(/tracked by git/);
    expect(gits.err.join("\n")).toMatch(/\.git\/config is a file of git itself/);
    expect(missing.err.join("\n")).toMatch(/no database "nope"/);
    expect(remote.err.join("\n")).toMatch(/remote host/);
    expect(existsSync(settingsFile())).toBe(false);

    const ok = await cli("init", "--env-path", ".env.local", "--env-key", "PG_URL", "--url", uriFor("e2e_app"), "--worktree", feature);
    expect(ok.code, ok.err.join("\n")).toBe(0);
    expect(ok.json).toMatchObject({ base: "e2e_app", envFile: ".env.local", envKey: "PG_URL", file: settingsFile() });
    rmSync(settingsFile());
  });

  it("init: a base that derives the same names as the old one gets a snapshot of its own", async () => {
    rmSync(settingsFile(), { force: true });
    await sql("postgres", 'CREATE DATABASE "e2e_app_development"');
    try {
      const first = await cli("init", "--url", uriFor("e2e_app"), "--worktree", feature);
      const other = await cli("init", "--url", uriFor("e2e_app_development"), "--worktree", feature);
      expect([first.json.snapshotBuilt, other.json.snapshotBuilt]).toEqual([false, true]);
      expect(await comment(NAMING.snapshotDbName)).toMatchObject({ clonedFrom: "e2e_app_development" });
      expect((await cli("init", "--url", uriFor("e2e_app"), "--worktree", feature)).json.snapshotBuilt).toBe(true);
      expect(await widgets(NAMING.snapshotDbName)).toBeGreaterThan(0);
    } finally {
      await sql("postgres", 'DROP DATABASE IF EXISTS "e2e_app_development"');
      rmSync(settingsFile(), { force: true });
    }
  }, 60_000);

  it("init: a switch of env file offers to move each worktree's line, and off a terminal only says so", async () => {
    rmSync(settingsFile(), { force: true });
    expect((await cli("init", "--url", uriFor("e2e_app"), "--worktree", feature)).code).toBe(0);
    const made = await cli("new", "--worktree", feature);
    expect(made.code, made.err.join("\n")).toBe(0);
    const before = readFileSync(settingsFile(), "utf8");
    const oldFile = String(made.json.envFile);
    const newFile = join(feature, ".env.moved.local");
    const oldText = readFileSync(oldFile, "utf8");
    const primaryEnv = readFileSync(join(tmp, "repo", ".env"), "utf8");
    const line = `DATABASE_URL=${String(made.json.url)}`;
    const question = `Remove the old DATABASE_URL line from ${relative(feature, oldFile)}?`;
    expect(oldText).toContain(line);

    const scripted = await cli("init", "--env-path", ".env.moved.local", "--worktree", feature);
    expect(scripted.code, scripted.err.join("\n")).toBe(0);
    expect(scripted.err.join("\n")).toMatch(
      /still ha(?:s its|ve their) database URL as DATABASE_URL in .* `branchkit new` there writes DATABASE_URL in \.env\.moved\.local/
    );
    expect([readFileSync(oldFile, "utf8"), existsSync(newFile)]).toEqual([oldText, false]);

    writeFileSync(settingsFile(), before);
    const declined = await guided(key("return", "down", "return"), { worktree: feature }, { envPath: ".env.moved.local" });
    expect(declined.frames.join("")).toContain(question);
    expect(declined.out.join("\n")).not.toContain("Moved the database URL");
    expect([readFileSync(oldFile, "utf8"), existsSync(newFile)]).toEqual([oldText, false]);

    writeFileSync(settingsFile(), before);
    const accepted = await guided(key("return", "return"), { worktree: feature }, { envPath: ".env.moved.local" });
    expect(accepted.out.join("\n")).toMatch(/Moved the database URL of \d+ worktrees? to DATABASE_URL in \.env\.moved\.local/);
    expect(readFileSync(newFile, "utf8")).toContain(line);
    expect(existsSync(oldFile) ? readFileSync(oldFile, "utf8") : "").not.toContain("DATABASE_URL=");
    expect(readFileSync(join(tmp, "repo", ".env"), "utf8")).toBe(primaryEnv);

    // Nothing is left to move, so a run that changes nothing asks nothing.
    expect((await guided(key("return"), { worktree: feature })).frames.join("")).not.toContain("Remove the old");
    rmSync(newFile);
    rmSync(settingsFile());
  }, 60_000);

  it("has run every command that the README gives the JSON of", () => {
    // These have a test file of their own.
    expect([...documented.keys()].filter((name) => !seenCommands.has(name))).toEqual(["prune", "update", "changelog"]);
  });
});
