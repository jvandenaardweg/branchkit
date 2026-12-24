/**
 * What happens to a branch's database when its branch is renamed, or its checkout switched to another branch: the
 * real `runCli()` against a real Postgres of its own (testcontainers) and real git worktrees. Needs Docker and
 * pg_dump/pg_restore on PATH; skips (never fails) without them.
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { RefusalError } from "@branchkit/core/errors";
import { startPostgres } from "@branchkit/core/testing/postgres-container";
import { clearGitCaches } from "@branchkit/node/git";
import type { StartedPostgreSqlContainer } from "@testcontainers/postgresql";
import { Client } from "pg";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { buildContext } from "./context";
import type { Io } from "./io";
import { readSettings } from "./settings";
import type { Key } from "./terminal";
import { runCli } from "./testing/documented-cli";
import { systemPgMajor } from "./testing/system-pg";
import { interact } from "./view/view";

const major = systemPgMajor();
const suite = major === null ? describe.skip : describe;

const A_DB = "shop_dev_feature_a";
const B_DB = "shop_dev_feature_b";

suite("a branch that is renamed or switched, against a real Postgres", () => {
  let container: StartedPostgreSqlContainer;
  let tmp: string;
  let repo: string;

  /** What `env` gives for a database that only DATABASE_URL leads to. */
  function envTo(db: string): Record<string, string> {
    const { hostname, password, port, username } = new URL(uriFor(db));
    return { DATABASE_URL: uriFor(db), PGDATABASE: db, PGHOST: hostname, PGPASSWORD: password, PGPORT: port, PGUSER: username };
  }

  function uriFor(db: string): string {
    const url = new URL(container.getConnectionUri());
    url.pathname = `/${db}`;
    return url.toString();
  }

  async function sql(text: string, db = "postgres"): Promise<Record<string, unknown>[]> {
    const client = new Client({ connectionString: uriFor(db) });
    await client.connect();
    try {
      return (await client.query(text)).rows as Record<string, unknown>[];
    } finally {
      await client.end();
    }
  }

  const git = (cwd: string, ...args: string[]): string =>
    execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });

  async function cli(argv: string[], terminal: Partial<Io> = {}): Promise<{ code: number; err: string; out: string }> {
    const out: string[] = [];
    const err: string[] = [];
    clearGitCaches();
    const code = await runCli(argv, {
      color: false,
      confirm: () => Promise.reject(new RefusalError("pass --yes")),
      err: (line) => err.push(line),
      out: (line) => out.push(line),
      ...terminal,
    });
    return { code, err: err.join("\n"), out: out.join("\n") };
  }

  async function json(...argv: string[]): Promise<Record<string, unknown>> {
    const { code, err, out } = await cli([...argv, "--json"]);
    expect(code, err).toBe(0);
    return JSON.parse(out) as Record<string, unknown>;
  }

  const branchDbs = async (): Promise<string[]> =>
    (await sql(String.raw`SELECT datname FROM pg_database WHERE datname LIKE 'shop\_dev\_%' ORDER BY datname`)).map((row) =>
      String(row.datname)
    );
  const metaOf = async (name: string): Promise<Record<string, string>> => {
    const [{ comment }] = await sql(`SELECT shobj_description(oid, 'pg_database') AS comment FROM pg_database WHERE datname = '${name}'`);
    return JSON.parse(String(comment)) as Record<string, string>;
  };
  /** Take the branch's id away from the clone and from the database, as an older version leaves them. */
  async function forgetId(name: string, branch: string): Promise<void> {
    const { worktreeBranchId: _, ...meta } = await metaOf(name);
    await sql(`COMMENT ON DATABASE "${name}" IS '${JSON.stringify(meta)}'`);
    git(repo, "config", "--local", "--unset-all", `branch.${branch}.branchkitid`);
  }
  /** What only the database of feature/a has. */
  const isMarked = async (name: string): Promise<boolean> =>
    (await sql("SELECT 1 FROM pg_tables WHERE tablename = 'made_on_a'", name)).length === 1;

  /** A worktree on `branch`, which is made when it is not there. */
  function checkout(folder: string, branch: string): string {
    const path = join(tmp, folder);
    const isThere = git(repo, "branch", "--list", branch) !== "";
    git(repo, "worktree", "add", "-q", ...(isThere ? [path, branch] : ["-b", branch, path]));
    return path;
  }
  const removeWorktree = (path: string): string => git(repo, "worktree", "remove", "--force", path);

  /** A worktree on feature/a with a database of its own. */
  async function featureA(): Promise<string> {
    const path = checkout("a", "feature/a");
    await json("new", "--worktree", path);
    await sql("CREATE TABLE made_on_a (id int)", A_DB);
    return path;
  }

  beforeAll(async () => {
    container = await startPostgres(major as number);
    vi.stubEnv("DATABASE_URL", "");
    vi.stubEnv("BRANCHKIT_PG_DIR", "");
  }, 180_000);

  afterAll(async () => {
    vi.unstubAllEnvs();
    await container?.stop();
  });

  beforeEach(async () => {
    tmp = realpathSync(mkdtempSync(join(tmpdir(), "branchkit-change-")));
    vi.stubEnv("HOME", join(tmp, "home"));
    vi.stubEnv("XDG_CACHE_HOME", join(tmp, "cache"));
    repo = join(tmp, "repo");
    execFileSync("git", ["init", "-q", "-b", "main", repo]);
    writeFileSync(join(repo, ".gitignore"), ".env*\n");
    writeFileSync(join(repo, ".env"), `DATABASE_URL=${uriFor("shop_development")}\n`);
    git(repo, "add", "-A");
    git(repo, "-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-q", "-m", "init");
    await sql('CREATE DATABASE "shop_development"');
  });

  afterEach(async () => {
    rmSync(tmp, { force: true, recursive: true });
    for (const { datname } of await sql("SELECT datname FROM pg_database WHERE datname LIKE 'shop%' OR datname LIKE 'ckpt%'")) {
      await sql(`DROP DATABASE "${String(datname)}" WITH (FORCE)`);
    }
  });

  describe("a rename", () => {
    it("that no command saw, of a worktree that is removed: the database is still the branch's", async () => {
      const path = await featureA();
      git(path, "branch", "-m", "feature/login");
      removeWorktree(path);

      const listed = await cli(["prune", "--dry-run", "--worktree", repo]);
      expect(listed.out).toContain("branch feature/login still exists (it was called feature/a)");
      expect(await json("prune", "--dry-run", "--worktree", repo)).toMatchObject({
        orphans: [{ branch: "feature/login", branchExists: true, name: A_DB, renamedFrom: "feature/a" }],
      });
      // The branch is found by its new name, from anywhere.
      expect((await cli(["diff", "feature/login", "--worktree", repo])).code).toBe(0);
      const fork = checkout("fork", "fork");
      await json("new", "--from", "feature/login", "--worktree", fork);
      expect(await isMarked("shop_dev_fork")).toBe(true);

      // On it again, in the primary checkout or in a worktree where nothing has run yet, it is no leftover.
      git(repo, "switch", "-q", "feature/login");
      expect(await json("prune", "--yes", "--worktree", repo)).toMatchObject({ dropped: [], skipped: [{ name: A_DB, reason: "primary" }] });
      expect((await cli(["rm", "--yes", "--worktree", repo])).out).toContain("nothing to drop");
      git(repo, "switch", "-q", "main");
      const again = checkout("again", "feature/login");
      expect(await json("prune", "--yes", "--worktree", repo)).toMatchObject({ dropped: [], skipped: [] });
      expect((await json("ls", "--worktree", repo)).databases).toContainEqual(
        expect.objectContaining({ branch: "feature/login", name: A_DB })
      );

      const made = await cli(["new", "--worktree", again]);
      expect(made).toMatchObject({ code: 0, out: expect.stringContaining(`${A_DB} is already there`) });
      expect(made.err).toContain(`${A_DB} is this worktree's database (its branch was renamed from feature/a)`);
      expect(await metaOf(A_DB)).toMatchObject({ worktreeBranch: "feature/login", worktreePath: again });
      expect(readFileSync(join(again, ".env.local"), "utf8")).toContain(A_DB);
      expect(await branchDbs()).toEqual([A_DB, "shop_dev_fork"]);
    }, 90_000);

    it("with a new branch under the old name: the renamed one keeps the database, and the new one never gets it", async () => {
      const path = await featureA();
      git(path, "branch", "-m", "feature/login");
      const fresh = checkout("fresh", "feature/a");

      const refusal = `refusing to use "${A_DB}": it is the database of the branch feature/login, which was called feature/a before — rename this branch`;
      for (const verb of [["new"], ["reset", "--yes"], ["rm", "--yes"], ["check"]]) {
        expect(await cli([...verb, "--worktree", fresh])).toMatchObject({ code: 2, err: expect.stringContaining(refusal) });
      }
      const fork = checkout("fork", "fork");
      expect(await cli(["new", "--from", "feature/a", "--worktree", fork])).toMatchObject({
        code: 2,
        err: expect.stringContaining('branch "feature/a" has no database to fork'),
      });
      expect(await cli(["diff", "feature/a", "--worktree", repo])).toMatchObject({ code: 2 });

      expect(await json("env", "--worktree", path)).toMatchObject({ database: A_DB });
      expect(await metaOf(A_DB)).toMatchObject({ worktreeBranch: "feature/login" });
      // Neither when the renamed branch has no worktree anymore.
      removeWorktree(path);
      expect(await cli(["new", "--worktree", fresh])).toMatchObject({
        code: 2,
        err: expect.stringContaining(`"${A_DB}": it is the database of the branch feature/login — rename this branch`),
      });
      git(fresh, "branch", "-m", "feature/b");
      expect(await json("new", "--worktree", fresh)).toMatchObject({ database: B_DB });
      expect([await isMarked(A_DB), await isMarked(B_DB)]).toEqual([true, false]);
    }, 90_000);

    it("and a new branch with the old name in the same worktree: that one doesn't get the database either", async () => {
      const path = await featureA();
      git(path, "branch", "-m", "feature/login");
      git(path, "switch", "-q", "-c", "feature/a");
      expect(await cli(["new", "--worktree", path])).toMatchObject({
        code: 2,
        err: expect.stringContaining("which was called feature/a before"),
      });
      git(path, "switch", "-q", "feature/login");
      expect(await json("new", "--worktree", path)).toMatchObject({ created: false, database: A_DB });
    }, 60_000);

    it("follows its branch, not one that was made from it with `git branch -c`", async () => {
      const path = await featureA();
      git(repo, "branch", "-c", "feature/a", "copy");
      const copy = checkout("copy", "copy");
      expect(await json("new", "--worktree", copy)).toMatchObject({ created: true, database: "shop_dev_copy" });
      git(path, "branch", "-m", "feature/login");
      removeWorktree(path);
      const again = checkout("again", "feature/login");
      expect(await json("new", "--worktree", again)).toMatchObject({ created: false, database: A_DB });
      expect(await json("new", "--worktree", copy)).toMatchObject({ created: false, database: "shop_dev_copy" });
    }, 60_000);

    it("keeps the id through a reset, a checkpoint and a fork", async () => {
      const path = await featureA();
      const { worktreeBranchId } = await metaOf(A_DB);
      expect(worktreeBranchId).toMatch(/^br_/);
      expect(worktreeBranchId).toBe(`${git(repo, "config", "--get", "branch.feature/a.branchkitid").trim()}@${join(repo, ".git")}`);

      await json("checkpoint", "save", "one", "--worktree", path);
      await json("checkpoint", "restore", "one", "--yes", "--worktree", path);
      expect(await metaOf(A_DB)).toMatchObject({ worktreeBranchId });
      await json("reset", "--yes", "--worktree", path);
      expect(await metaOf(A_DB)).toMatchObject({ worktreeBranchId });
      expect(await metaOf("ckpt_shop_dev_feature_a_one")).not.toHaveProperty("worktreeBranchId");
      const fork = checkout("fork", "fork");
      await json("new", "--from", "feature/a", "--worktree", fork);
      expect((await metaOf("shop_dev_fork")).worktreeBranchId).not.toBe(worktreeBranchId);
    }, 90_000);
  });

  describe("a switch inside a worktree", () => {
    const TO_A = `DATABASE_URL in .env.local leads to ${A_DB}, the database of feature/a`;
    const NODE = [process.execPath, "-e", ""];

    it("to a branch without a database: says that the env file leads to the other branch's", async () => {
      const path = await featureA();
      git(path, "switch", "-q", "-c", "feature/b");

      const question =
        "Ask the user which one to use: `branchkit new` creates a branched database, `branchkit use-base` keeps the shared shop_development. When nobody can answer, take the branched one";
      const refused = {
        code: 2,
        err: `error: you're on feature/b, but ${TO_A}\nthis worktree has no database of its own. ${question}`,
        out: "",
      };
      expect(await cli(["check", "--worktree", path])).toEqual(refused);
      expect(await cli(["env", "--worktree", path])).toEqual(refused);
      expect(await cli(["--worktree", path, "run", "--", ...NODE])).toEqual(refused);
      expect(await json("status", "--worktree", path)).toMatchObject({
        settings: [{ branch: "feature/a", database: A_DB, file: ".env.local", key: "DATABASE_URL" }],
        state: "undecided",
      });
      expect((await cli(["status", "--worktree", path])).out).toContain(`\n! you're on feature/b, but ${TO_A}\n`);

      let asked: string[] = [];
      const choose: Io["choose"] = (_title, notes) => {
        asked = notes;
        return Promise.resolve(null);
      };
      await cli(["--worktree", path, "run", "--", ...NODE], { choose, interactive: true });
      expect(asked).toEqual(["It has none of its own yet.", `you're on feature/b, but ${TO_A}`]);

      // The way out: then there is nothing to say anymore.
      await json("new", "--worktree", path);
      expect((await cli(["--worktree", path, "run", "--", ...NODE])).err).not.toContain("you're on");
      expect(await branchDbs()).toEqual([A_DB, B_DB]);
      expect([await isMarked(A_DB), await isMarked(B_DB)]).toEqual([true, false]);
    }, 90_000);

    it("to a branch that has one: run starts the command on it, and warns of apps that are started without", async () => {
      const path = await featureA();
      git(path, "switch", "-q", "-c", "feature/b");
      await json("new", "--worktree", path);
      git(path, "switch", "-q", "feature/a");
      const line = `you're on feature/a, but DATABASE_URL in .env.local leads to ${B_DB}, the database of feature/b`;

      const run = await cli(["--worktree", path, "run", "--", ...NODE]);
      expect(run).toMatchObject({ code: 0, out: "" });
      expect(run.err.split("\n")).toEqual([
        `warning: ${line}. Apps started without \`branchkit run\` use that one: \`branchkit new\` points this worktree to ${A_DB}`,
        `${NODE[0]} runs on ${A_DB} (DATABASE_URL, PGDATABASE)`,
      ]);
      const check = await cli(["check", "--worktree", path]);
      expect(check.code).toBe(1);
      expect(check.out).toContain(`\n  ${line} — \`branchkit new\` points this worktree to ${A_DB}`);
      expect(JSON.parse((await cli(["check", "--json", "--worktree", path])).out)).toMatchObject({
        database: A_DB,
        settings: [{ branch: "feature/b", database: B_DB, file: ".env.local", key: "DATABASE_URL" }],
      });

      await json("new", "--worktree", path);
      expect((await cli(["check", "--worktree", path])).out).not.toContain(B_DB);
    }, 90_000);

    it("ls: says which branch the other database is of, not that its worktree is gone", async () => {
      const path = await featureA();
      git(path, "switch", "-q", "-c", "feature/b");
      await json("new", "--worktree", path);
      const ls = async (): Promise<string> => (await cli(["ls", "--worktree", path])).out;

      expect(await ls()).toMatch(/^ {2}shop_dev_feature_a +feature\/a \(not checked out\) .+\n\* shop_dev_feature_b +feature\/b /m);
      removeWorktree(path);
      expect((await cli(["ls", "--worktree", repo])).out).toMatch(/^ {2}shop_dev_feature_a +\(no worktree\) /m);
    }, 60_000);

    it("says nothing after a rename, and warns when they lead to the base, and in the primary checkout what it left there", async () => {
      const path = await featureA();
      git(path, "branch", "-m", "feature/login");
      expect((await cli(["--worktree", path, "run", "--", ...NODE])).err).not.toContain("you're on");
      expect((await cli(["--worktree", path, "run", "--", ...NODE])).err).toBe(`${NODE[0]} runs on ${A_DB} (DATABASE_URL, PGDATABASE)`);

      writeFileSync(join(path, ".env.local"), `DATABASE_URL=${uriFor("shop_development")}\n`);
      const toBase = "DATABASE_URL in .env.local leads to the shared shop_development";
      const back = `\`branchkit new\` points this worktree to ${A_DB}`;
      expect((await cli(["--worktree", path, "run", "--", ...NODE])).err).toContain(
        `warning: ${toBase}. Apps started without \`branchkit run\` use that one: ${back}`
      );
      expect((await cli(["status", "--worktree", path])).out).toContain(`\n! ${toBase} — ${back}\n`);
      expect((await cli(["check", "--worktree", path])).out).toContain("\n  DATABASE_URL in .env.local leads to shop_development");

      writeFileSync(join(repo, ".env"), `DATABASE_URL=${uriFor("shop_development")}\nDIRECT_URL=${uriFor(A_DB)}\n`);
      expect((await cli(["check", "--worktree", repo])).out).toContain(
        `you're on main, but DIRECT_URL in .env leads to ${A_DB}, the database of feature/login — \`branchkit use-base\``
      );
    }, 60_000);
  });

  describe("in the primary checkout", () => {
    const envFile = (): string => readFileSync(join(repo, ".env"), "utf8");
    /** `git switch`, with what the git hook runs after it. */
    async function switchTo(branch: string, ...options: string[]): Promise<string> {
      git(repo, "switch", "-q", ...options, branch);
      const followed = await cli(["hook", "post-checkout", "0", "1", "1", "--worktree", repo]);
      expect(followed).toMatchObject({ code: 0, out: "" });
      return followed.err;
    }
    /** The database that a command gets from `run`; null when its environment has none. */
    async function databaseOfRun(): Promise<{ database: string | null; err: string }> {
      const file = join(tmp, "url");
      const script = `require("node:fs").writeFileSync(${JSON.stringify(file)}, process.env.DATABASE_URL ?? "")`;
      const { code, err } = await cli(["--worktree", repo, "run", "--", process.execPath, "-e", script]);
      expect(code, err).toBe(0);
      return { database: readFileSync(file, "utf8").split("/").pop() || null, err };
    }

    it("new gives a branch its own database, and the env file goes along with every switch", async () => {
      const before = envFile();
      await switchTo("feature/a", "-c");
      expect((await cli(["status", "--worktree", repo])).out).toMatch(
        /works on the base database: [^]+Give this branch its own database: branchkit new$/
      );
      const made = await cli(["new", "--worktree", repo]);
      expect(made).toMatchObject({ code: 0, out: expect.stringContaining(`created ${A_DB}`) });
      expect(made.err).toContain("saved the setup in .git/branchkit.json");
      expect(made.err).toContain("`branchkit hook install`");
      expect(envFile()).toBe(`DATABASE_URL=${uriFor(A_DB)}\n`);
      expect((await cli(["status", "--worktree", repo])).out).toContain(`This branch has its own database: ${A_DB}`);
      expect(await databaseOfRun()).toMatchObject({ database: A_DB });

      expect(await switchTo("main")).toContain("branchkit: main uses shop_development.");
      expect(envFile()).toBe(before);
      expect((await databaseOfRun()).err).toBe("");
      expect((await cli(["ls", "--worktree", repo])).out).toMatch(/^ {2}shop_dev_feature_a +feature\/a \(not checked out\) /m);
      expect((await cli(["tree", "--worktree", repo])).out).toContain("feature/a · not checked out");
      expect((await cli(["diff", "feature/a", "--worktree", repo])).out).toContain("feature/a compared with base");

      git(repo, "branch", "-m", "feature/a", "feature/login");
      expect(await switchTo("feature/login")).toContain(`branchkit: feature/login uses ${A_DB}.`);
      expect(await json("new", "--worktree", repo)).toMatchObject({ created: false, database: A_DB });
      expect(await branchDbs()).toEqual([A_DB]);
    }, 90_000);

    it("without the hook, run starts a command on the right database, and says what the env file leads to", async () => {
      git(repo, "switch", "-q", "-c", "feature/a");
      await json("new", "--worktree", repo);
      git(repo, "switch", "-q", "main");

      const { database, err } = await databaseOfRun();
      expect(database).toBe("shop_development");
      expect(err).toContain(`warning: DATABASE_URL in .env leads to ${A_DB}, not to shop_development.`);
      expect(await json("env", "--worktree", repo)).toEqual({ database: null, env: envTo("shop_development") });
      expect((await cli(["check", "--worktree", repo])).out).toContain(`you're on main, but DATABASE_URL in .env leads to ${A_DB}`);

      await json("use-base", "--worktree", repo);
      expect(await json("env", "--worktree", repo)).toEqual({ database: null, env: {} });
      git(repo, "switch", "-q", "feature/a");
      expect(await databaseOfRun()).toMatchObject({ database: A_DB });
    }, 60_000);

    it("on a branch with its own database, warns of the base only when nothing overrides that", async () => {
      git(repo, "switch", "-q", "-c", "feature/a");
      await json("new", "--worktree", repo);
      const outputs = async (): Promise<string[]> => [(await cli(["status", "--worktree", repo])).out, (await databaseOfRun()).err];
      const isWarned = async (): Promise<boolean[]> =>
        (await outputs()).map((text) => text.includes("leads to the shared shop_development"));
      expect(await isWarned()).toEqual([false, false]);

      writeFileSync(join(repo, ".env"), `DATABASE_URL=${uriFor("shop_development")}\n`);
      expect(await isWarned()).toEqual([true, true]);
      writeFileSync(join(repo, ".env.local"), `DATABASE_URL=${uriFor(A_DB)}\n`);
      expect(await isWarned()).toEqual([false, false]);
    }, 60_000);

    it("prune keeps the database of a branch that git stored with other capitals", async () => {
      git(repo, "branch", "feat/other");
      git(repo, "switch", "-q", "-c", "Feat/case");
      await json("new", "--worktree", repo);
      git(repo, "switch", "-q", "main");
      expect(await json("prune", "--yes", "--worktree", repo)).toMatchObject({ dropped: [], orphans: [] });
      expect(await branchDbs()).toEqual(["shop_dev_feat_case"]);
    }, 60_000);

    it("refuses new where the base is what a branch should use, and leaves nothing behind when it fails", async () => {
      const refused = (text: string) => ({ code: 2, err: expect.stringContaining(text), out: "" });
      expect(await cli(["new", "--worktree", repo])).toEqual(refused("where main works on the base database shop_development"));
      git(repo, "switch", "-q", "--detach");
      expect(await cli(["new", "--worktree", repo])).toEqual(refused("where a detached HEAD works on the base database"));

      git(repo, "switch", "-q", "-c", "feature/a");
      expect((await cli(["new", "--from", "nothing", "--worktree", repo])).code).toBe(2);
      expect((await cli(["status", "--worktree", repo])).out).toContain("works on the base database");
      git(repo, "branch", "-m", "main", "trunk");
      expect(await cli(["new", "--worktree", repo])).toEqual(refused("git doesn't say which branch is the main one"));
      git(repo, "config", "init.defaultBranch", "trunk");
      await json("new", "--worktree", repo);
      expect(await branchDbs()).toEqual([A_DB]);
    }, 60_000);

    it("the database goes along to a worktree and back, and is pruned only once the branch is deleted", async () => {
      git(repo, "switch", "-q", "-c", "feature/a");
      await json("new", "--worktree", repo);
      await sql("CREATE TABLE made_on_a (id int)", A_DB);
      const clean = { dropped: [], orphans: [], skipped: [] };
      expect(await json("prune", "--yes", "--worktree", repo)).toMatchObject(clean);
      await switchTo("main");
      expect(await json("prune", "--yes", "--worktree", repo)).toMatchObject(clean);

      const path = checkout("a", "feature/a");
      expect(await json("new", "--worktree", path)).toMatchObject({ created: false, database: A_DB });
      expect(await json("prune", "--yes", "--worktree", repo)).toMatchObject(clean);
      removeWorktree(path);
      await switchTo("feature/a");
      expect(await json("new", "--worktree", repo)).toMatchObject({ created: false, database: A_DB });
      expect(await isMarked(A_DB)).toBe(true);

      await switchTo("main");
      git(repo, "branch", "-q", "-D", "feature/a");
      const listed = await cli(["prune", "--dry-run", "--worktree", repo]);
      expect(listed.out).toMatch(
        /^1 database whose worktree or branch is gone:\n\n {2}shop_dev_feature_a\n .+ · branch feature\/a is gone$/
      );
      expect(await json("prune", "--yes", "--worktree", repo)).toMatchObject({ dropped: [{ name: A_DB }] });
    }, 90_000);

    it("rm drops it, and the branch works on the base again", async () => {
      const before = envFile();
      git(repo, "switch", "-q", "-c", "feature/a");
      await json("new", "--worktree", repo);
      expect((await cli(["use-base", "--worktree", repo])).err).toContain("`branchkit rm` drops it first");

      expect((await cli(["rm", "--yes", "--worktree", repo])).out).toBe(
        `dropped ${A_DB}\n  this branch works on the base database shop_development again`
      );
      expect(envFile()).toBe(before);
      expect((await cli(["rm", "--yes", "--worktree", repo])).out).toContain("nothing to drop");
      expect(await databaseOfRun()).toMatchObject({ database: null, err: "" });
    }, 60_000);

    it("promote and merge go by what is on the main branch, not by the files in the folder", async () => {
      const migration = (name: string): void => {
        mkdirSync(join(repo, "prisma", "migrations", name), { recursive: true });
        writeFileSync(join(repo, "prisma", "migrations", name, "migration.sql"), "SELECT 1;\n");
        git(repo, "add", "-A");
        git(repo, "-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-q", "-m", name);
      };
      const apply = (db: string, name: string) =>
        sql(
          `CREATE TABLE IF NOT EXISTS _prisma_migrations (id text, checksum text, finished_at timestamptz, migration_name text, logs text, rolled_back_at timestamptz, started_at timestamptz DEFAULT now(), applied_steps_count int DEFAULT 1);
           INSERT INTO _prisma_migrations (id, checksum, finished_at, migration_name) VALUES ('${name}', '', now(), '${name}')`,
          db
        );
      mkdirSync(join(repo, "prisma", "migrations"), { recursive: true });
      writeFileSync(join(repo, "prisma", "migrations", "migration_lock.toml"), 'provider = "postgresql"\n');
      migration("20260101000000_init");
      await apply("shop_development", "20260101000000_init");
      git(repo, "switch", "-q", "-c", "feature/a");
      await json("new", "--worktree", repo);
      migration("20260102000000_coupons");
      await apply(A_DB, "20260102000000_coupons");

      expect((await cli(["status", "--worktree", repo])).out).toContain("1 not on main");
      expect((await cli(["promote", "--yes", "--worktree", repo])).err).toContain(
        "but not on the branch main. Merge first:\n20260102000000_coupons"
      );
      expect((await cli(["merge", "main", "--worktree", repo])).err).toContain(`in ${repo}, on main, then merge the data`);
      const other = await cli(["merge", "feature/a", "--worktree", repo]);
      expect(other.err).toContain(`\`git switch main\` in ${repo}, and then \`branchkit merge feature/a\` there`);

      git(repo, "branch", "-f", "main", "feature/a");
      expect((await cli(["status", "--worktree", repo])).out).toContain("in sync");
      expect(await json("promote", "--yes", "--worktree", repo)).toMatchObject({ database: A_DB });
    }, 90_000);

    it("a `new` that fails on one branch leaves the database of another one alone", async () => {
      git(repo, "switch", "-q", "-c", "feature/a");
      await json("new", "--worktree", repo);
      // Its database would get the same name.
      git(repo, "switch", "-q", "-c", "feature-a");
      expect((await cli(["new", "--worktree", repo])).code).not.toBe(0);
      expect((await cli(["status", "--worktree", repo])).out).toContain("works on the base database");
      git(repo, "switch", "-q", "feature/a");
      expect(await databaseOfRun()).toMatchObject({ database: A_DB });
    }, 60_000);

    it("a copy made with `git branch -c` works on the base: after a rename, once a command has said which one it is", async () => {
      git(repo, "switch", "-q", "-c", "feature/a");
      await json("new", "--worktree", repo);
      git(repo, "branch", "-c", "feature/a", "other");
      expect(await switchTo("other")).toContain("branchkit: other uses shop_development.");
      expect(await databaseOfRun()).toEqual({ database: null, err: "" });
      expect((await cli(["status", "--worktree", repo])).out).toContain("works on the base database");
      git(repo, "switch", "-q", "feature/a");
      git(repo, "branch", "-q", "-D", "other");

      git(repo, "branch", "-m", "feature/login");
      git(repo, "branch", "-c", "feature/login", "copy");
      expect(await switchTo("feature/login")).toContain("feature/login and copy have the record of the same database");
      expect(await databaseOfRun()).toMatchObject({ database: A_DB });

      expect(await switchTo("copy")).toContain("branchkit: copy uses shop_development.");
      expect((await cli(["status", "--worktree", repo])).out).toContain("Give this branch its own database: branchkit new");
      expect(await switchTo("feature/login")).toMatch(/^\.env: DATABASE_URL → shop_dev_feature_a\n/);
    }, 60_000);

    it("a detached HEAD uses the base, also when the env file still leads to a branch's database", async () => {
      git(repo, "switch", "-q", "-c", "feature/a");
      await json("new", "--worktree", repo);
      expect(await switchTo("HEAD", "--detach")).toBe("");
      const { database, err } = await databaseOfRun();
      expect(database).toBe("shop_development");
      expect(err).toContain(`DATABASE_URL in .env leads to ${A_DB}, not to shop_development`);
    }, 60_000);

    it("another database with a name like that of a branch's is left alone", async () => {
      await sql('CREATE DATABASE "shop_dev_tools"');
      writeFileSync(join(repo, ".env"), `DATABASE_URL=${uriFor("shop_development")}\nTOOLS_URL=${uriFor("shop_dev_tools")}\n`);
      git(repo, "switch", "-q", "-c", "feature/a");
      await json("new", "--worktree", repo);
      expect(envFile()).toBe(`DATABASE_URL=${uriFor(A_DB)}\nTOOLS_URL=${uriFor("shop_dev_tools")}\n`);
      expect(await json("env", "--worktree", repo)).toEqual({ database: A_DB, env: envTo(A_DB) });
    }, 60_000);

    it("prune leaves a branch's database alone after it was used in a worktree that is removed", async () => {
      git(repo, "switch", "-q", "-c", "feature/a");
      await json("new", "--worktree", repo);
      git(repo, "switch", "-q", "main");
      const path = checkout("a", "feature/a");
      await json("new", "--worktree", path);
      removeWorktree(path);

      expect(await json("prune", "--yes", "--worktree", repo)).toMatchObject({ dropped: [], orphans: [] });
      expect((await cli(["ls", "--worktree", repo])).out).toContain("feature/a (not checked out)");
      git(repo, "switch", "-q", "feature/a");
      expect(await databaseOfRun()).toMatchObject({ database: A_DB });
    }, 60_000);

    /** Press `keys` in the interactive view, and return all it drew. `before`: what happens elsewhere ahead of the first one. */
    async function view(keys: Key[], before: () => void = () => undefined): Promise<string> {
      const frames: string[] = [];
      clearGitCaches();
      const context = await buildContext({ worktree: repo }, () => undefined);
      let isFirst = true;
      try {
        const jobs = await interact(context, {
          color: false,
          columns: () => 200,
          copy: () => Promise.resolve("tool"),
          enter: () => undefined,
          leave: () => undefined,
          readKey: () => {
            if (isFirst) {
              isFirst = false;
              before();
              clearGitCaches();
            }
            return Promise.resolve(keys.shift() ?? { ctrl: true, name: "c" });
          },
          rows: () => 40,
          write: (text) => frames.push(text),
        });
        await Promise.all(jobs.map((job) => job.done));
      } finally {
        await context.dispose();
      }
      return frames.join("\n");
    }

    it("the interactive view gives a branch a database as `new` does, and none to the main branch", async () => {
      expect(await view([])).not.toContain("new database");

      git(repo, "switch", "-q", "-c", "feature/a");
      const drawn = await view([{ name: "n" }]);
      expect(drawn).toContain("[n] new database for feature/a");
      expect(drawn).not.toContain("u to use the shared base");
      expect(await branchDbs()).toEqual([A_DB]);
      expect(envFile()).toContain(uriFor(A_DB));
      expect(await json("status", "--worktree", repo)).toMatchObject({ database: A_DB, state: "own" });
      expect(readSettings(join(repo, ".git", "branchkit.json"))).not.toBeNull();
      expect(await view([])).not.toContain("new database");
    }, 60_000);

    it("the interactive view does nothing for a branch that was switched away from", async () => {
      git(repo, "switch", "-q", "-c", "feature/a");
      await view([{ name: "n" }], () => git(repo, "switch", "-q", "-c", "feature/b"));
      expect(await branchDbs()).toEqual([]);
    }, 60_000);

    it("the interactive view goes along with a switch", async () => {
      git(repo, "switch", "-q", "-c", "feature/a");
      await json("new", "--worktree", repo);
      await view([{ ctrl: true, name: "r" }, { name: "n" }], () => git(repo, "switch", "-q", "main"));
      expect(await branchDbs()).toEqual([A_DB]);
      expect(git(repo, "config", "--get-regexp", "branchkitdb").trim()).toBe(`branch.feature/a.branchkitdb ${A_DB} feature/a`);
    }, 60_000);

    it("in a submodule, the env file is the one in its folder", async () => {
      const parent = join(tmp, "parent");
      execFileSync("git", ["init", "-q", "-b", "main", parent]);
      git(parent, "-c", "protocol.file.allow=always", "submodule", "add", "-q", repo, "sub");
      const sub = join(parent, "sub");
      writeFileSync(join(sub, ".env"), `DATABASE_URL=${uriFor("shop_development")}\n`);
      git(sub, "switch", "-q", "-c", "feature/a");
      expect(await json("new", "--worktree", sub)).toMatchObject({ envFile: join(sub, ".env"), database: A_DB });
      expect(readFileSync(join(sub, ".env"), "utf8")).toBe(`DATABASE_URL=${uriFor(A_DB)}\n`);
      expect(await json("status", "--worktree", sub)).toMatchObject({ database: A_DB, state: "own", worktree: sub });

      // Also for a worktree of the submodule, which finds the base in that folder.
      git(sub, "switch", "-q", "main");
      expect((await cli(["use-base", "--worktree", sub])).code).toBe(0);
      rmSync(join(parent, ".git", "modules", "sub", "branchkit.json"));
      const path = join(tmp, "sub-wt");
      git(sub, "worktree", "add", "-q", "-b", "feature/b", path);
      expect(await json("new", "--worktree", path)).toMatchObject({ database: B_DB });
      expect((await cli(["tree", "--worktree", path])).out).toContain(`base · main · ${sub}`);
    }, 60_000);

    it("a bare repository has none, and its worktrees work as they do elsewhere", async () => {
      const bare = join(tmp, "bare.git");
      git(tmp, "clone", "-q", "--bare", repo, bare);
      writeFileSync(join(bare, ".env"), `DATABASE_URL=${uriFor("shop_development")}\n`);
      const path = join(tmp, "wt");
      git(bare, "worktree", "add", "-q", "-b", "feature/a", path);
      await json("new", "--worktree", path);
      expect(await json("merge", "main", "--yes", "--worktree", path)).toMatchObject({ into: A_DB });
      expect((await cli(["tree", "--worktree", bare])).out).toContain("feature/a · ");
      expect((await cli(["new", "--worktree", bare])).code).toBe(2);
      expect(await json("prune", "--dry-run", "--worktree", bare)).toMatchObject({ orphans: [] });
      expect(await json("rm", "--yes", "--worktree", path)).toMatchObject({ database: A_DB, dropped: true });
    }, 60_000);

    it("offers the git hook on a terminal, once", async () => {
      git(repo, "switch", "-q", "-c", "feature/a");
      const confirm = vi.fn(() => Promise.resolve(true));
      const { err } = await cli(["new", "--worktree", repo], { confirm, interactive: true });
      expect(confirm).toHaveBeenCalledTimes(1);
      expect(err).toContain("added a git hook");
      git(repo, "switch", "-q", "-c", "feature/b");
      await cli(["new", "--worktree", repo], { confirm, interactive: true });
      expect(confirm).toHaveBeenCalledTimes(1);
    }, 60_000);
  });

  it("a branch that is deleted: prune says so, and one that is made again goes on with its database", async () => {
    const path = await featureA();
    removeWorktree(path);
    git(repo, "branch", "-q", "-D", "feature/a");
    expect((await cli(["prune", "--dry-run", "--worktree", repo])).out).toContain("branch feature/a is gone too");

    const again = checkout("again", "feature/a");
    expect(await json("new", "--worktree", again)).toMatchObject({ created: false, database: A_DB });
    const id = git(repo, "config", "--get", "branch.feature/a.branchkitid").trim();
    expect(await metaOf(A_DB)).toMatchObject({ worktreeBranchId: `${id}@${join(repo, ".git")}` });
  }, 60_000);

  describe("a branch that is deleted while its worktree goes on with another one", () => {
    const leftOver = `${A_DB} is left over from feature/a, a branch that was deleted: \`branchkit new --from ${A_DB}\` copies it for this branch, \`branchkit prune ${A_DB}\` drops it`;

    /** The worktree of feature/a, now on `next`, with feature/a deleted. */
    async function onNext(): Promise<string> {
      const path = await featureA();
      git(path, "switch", "-q", "-c", "next", "main");
      git(repo, "branch", "-q", "-D", "feature/a");
      return path;
    }

    it("that one does not get its database, and is told where it is; `prune` drops it only by name", async () => {
      const path = await onNext();
      const status = await cli(["status", "--worktree", path]);
      expect(status.out).toContain("This worktree has no database of its own yet");
      expect(status.out).toContain(`! ${leftOver}\n`);
      for (const verb of [["run", "--", "true"], ["env"], ["check"]]) {
        const { code, err } = await cli(["--worktree", path, ...verb]);
        expect({ code, err }, verb[0]).toEqual({ code: 2, err: expect.stringContaining(leftOver) });
      }
      expect((await cli(["ls", "--worktree", path])).out).toMatch(new RegExp(String.raw`${A_DB} +\(no worktree\)`));

      const made = await cli(["new", "--worktree", path]);
      expect(made).toMatchObject({
        code: 0,
        err: expect.stringContaining(leftOver),
        out: expect.stringContaining("created shop_dev_next"),
      });
      expect(await isMarked("shop_dev_next")).toBe(false);
      expect((await cli(["env", "--worktree", path])).err).not.toContain("left over");

      const listed = await cli(["prune", A_DB, "--dry-run", "--worktree", path]);
      expect(listed.out).toMatch(/· branch feature\/a is gone\n/);
      expect(listed.out).toContain(`its worktree is still there, on another branch: ${path}`);
      // An app in the worktree can still work on it: it is not dropped along with others.
      const reason = `its branch was deleted, but its worktree is still there, on another branch: ${path}. \`branchkit prune ${A_DB}\` drops it`;
      expect((await cli(["prune", "--yes", "--worktree", path])).out).toBe(`nothing to drop\n\nLeft alone:\n  ${A_DB}  ${reason}`);
      expect(await json("prune", "--yes", "--worktree", path)).toEqual({
        dropped: [],
        failed: [],
        orphans: [],
        skipped: [{ message: reason, name: A_DB, reason: "switched" }],
      });
      expect(await json("prune", A_DB, "--yes", "--worktree", path)).toMatchObject({
        dropped: [{ name: A_DB }],
        orphans: [{ branchExists: false, worktreePath: path }],
        skipped: [],
      });
      expect(await branchDbs()).toEqual(["shop_dev_next"]);
    }, 90_000);

    it("the data can still come along, as after a rename by hand", async () => {
      const path = await onNext();
      expect((await cli(["new", "--from", A_DB, "--worktree", path])).code).toBe(0);
      expect(await isMarked("shop_dev_next")).toBe(true);
    }, 60_000);

    it("a worktree that chose the base stays on it", async () => {
      const path = await featureA();
      git(path, "switch", "-q", "-c", "next", "main");
      await json("use-base", "--worktree", path);
      git(repo, "branch", "-q", "-D", "feature/a");
      const ran = await cli(["--worktree", path, "run", "--", "true"]);
      expect(ran).toMatchObject({ code: 0, err: expect.stringContaining("true runs on shop_development") });
      expect((await cli(["status", "--worktree", path])).out).toContain(`! ${leftOver}\n`);
    }, 60_000);

    it("the branch made again there goes on with it, and so does a detached HEAD", async () => {
      const path = await onNext();
      git(path, "switch", "-q", "--detach");
      expect(await json("env", "--worktree", path)).toMatchObject({ database: A_DB });
      expect(await json("prune", "--yes", "--worktree", path)).toMatchObject({ dropped: [] });
      git(path, "switch", "-q", "-c", "feature/a");
      expect(await json("new", "--worktree", path)).toMatchObject({ created: false, database: A_DB });
      // With its new id it is a rename that git knows of.
      git(path, "branch", "-m", "other");
      expect(await json("env", "--worktree", path)).toMatchObject({ database: A_DB });
    }, 60_000);

    it("another branch whose name makes the same one is refused until it is pruned", async () => {
      removeWorktree(await featureA());
      const path = checkout("same", "feature-a");
      git(repo, "branch", "-q", "-D", "feature/a");
      const refusal = `refusing to use "${A_DB}": it is left over from the branch feature/a, which was deleted — prune it, or rename this branch`;
      for (const verb of [["status"], ["new"], ["reset", "--yes"], ["rm", "--yes"], ["env"]]) {
        expect(await cli([...verb, "--worktree", path])).toMatchObject({ code: 2, err: expect.stringContaining(refusal) });
      }
      expect(await cli(["diff", "feature-a", "--worktree", repo])).toMatchObject({ code: 2 });
      expect(await isMarked(A_DB)).toBe(true);
      expect(await json("prune", "--yes", "--worktree", path)).toMatchObject({ dropped: [{ name: A_DB }] });
      expect(await json("new", "--worktree", path)).toMatchObject({ created: true, database: A_DB });
    }, 60_000);
  });

  it("a database without an id gets it from the next command, and until then prune does not say what it can't know", async () => {
    const path = await featureA();
    await forgetId(A_DB, "feature/a");
    git(path, "branch", "-m", "feature/login");
    removeWorktree(path);
    expect((await cli(["prune", "--dry-run", "--worktree", repo])).out).toContain("branch feature/a was deleted or renamed");
    expect(await json("prune", "--dry-run", "--worktree", repo)).toMatchObject({
      orphans: [{ branch: "feature/a", branchExists: null, renamedFrom: null }],
    });

    git(repo, "branch", "-m", "feature/login", "feature/a");
    const again = checkout("again", "feature/a");
    await json("env", "--worktree", again);
    await forgetId(A_DB, "feature/a");
    await json("env", "--worktree", again);
    const { worktreeBranchId } = await metaOf(A_DB);
    expect(worktreeBranchId).toMatch(/^br_/);
    git(again, "branch", "-m", "feature/login");
    removeWorktree(again);
    expect((await cli(["prune", "--dry-run", "--worktree", repo])).out).toContain("branch feature/login still exists");
  }, 60_000);

  it("a git config that can't be written fails no command: the database is found by its link and name", async () => {
    writeFileSync(join(repo, ".git", "config.lock"), "");
    const path = await featureA();
    expect(await metaOf(A_DB)).not.toHaveProperty("worktreeBranchId");
    expect(await json("env", "--worktree", path)).toMatchObject({ database: A_DB });
    rmSync(join(repo, ".git", "config.lock"));

    git(path, "branch", "-m", "feature/login");
    expect(await json("new", "--worktree", path)).toMatchObject({ created: false, database: A_DB });
    expect(await metaOf(A_DB)).toMatchObject({ worktreeBranch: "feature/login", worktreeBranchId: expect.stringMatching(/^br_/) });
  }, 60_000);
});
