/**
 * A project to run commands in: a Postgres of its own (testcontainers) and, new for each test, a repo with the worktrees
 * `feature`, which has a database, and `hotfix`, which has none, on the base `shop`.
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { startPostgres } from "@branchkit/core/testing/postgres-container";
import { clearGitCaches } from "@branchkit/node/git";
import type { StartedPostgreSqlContainer } from "@testcontainers/postgresql";
import { Client } from "pg";
import { afterAll, afterEach, beforeAll, beforeEach, expect, vi } from "vitest";

import type { CliContext } from "../context";
import type { Io } from "../io";
import { runCli } from "../program";

export interface Ran {
  code: number;
  err: string;
  out: string;
}

export interface Project {
  /** What a database says of itself, with `fields` changed in it: undefined takes one out. */
  editMeta(name: string, fields?: Record<string, string | undefined>): Promise<Record<string, string>>;
  /** Run the CLI as someone at a terminal reads it, who gives `answer` to every question. */
  cli(argv: string[], answer?: boolean, io?: Partial<Io>): Promise<Ran>;
  dbNames(): Promise<string[]>;
  feature: string;
  git(...args: string[]): string;
  hotfix: string;
  /** Run the CLI, which has to succeed. */
  ok(...argv: string[]): Promise<Ran>;
  repo: string;
  sql(db: string, text: string): Promise<Record<string, unknown>[]>;
  /** The folder that all of it is in. */
  tmp: string;
  uriFor(db: string): string;
}

/** The project, for all tests of a suite. */
export function useProject(major: number): Project {
  let container: StartedPostgreSqlContainer;
  const project: Project = {
    async cli(argv, answer = false, more = {}) {
      const [err, out]: [string[], string[]] = [[], []];
      const io: Io = {
        color: false,
        confirm: (question) => {
          err.push(question);
          return Promise.resolve(answer);
        },
        err: (line) => err.push(line),
        out: (line) => out.push(line),
        ...more,
      };
      clearGitCaches();
      return { code: await runCli(argv, io), err: err.join("\n"), out: out.join("\n") };
    },
    dbNames: async () =>
      (await project.sql("postgres", "SELECT datname FROM pg_database WHERE datname LIKE '%shop%' ORDER BY datname")).map((row) =>
        String(row.datname)
      ),
    async editMeta(name, fields = {}) {
      const [{ comment }] = await project.sql(
        "postgres",
        `SELECT shobj_description(oid, 'pg_database') AS comment FROM pg_database WHERE datname = '${name}'`
      );
      const meta = { ...(JSON.parse(String(comment)) as Record<string, string>), ...fields };
      await project.sql("postgres", `COMMENT ON DATABASE "${name}" IS '${JSON.stringify(meta)}'`);
      return meta as Record<string, string>;
    },
    feature: "",
    git: (...args) => execFileSync("git", ["-C", project.repo, ...args], { encoding: "utf8" }),
    hotfix: "",
    async ok(...argv) {
      const ran = await project.cli(argv);
      expect(ran.code, ran.err).toBe(0);
      return ran;
    },
    repo: "",
    async sql(db, text) {
      const client = new Client({ connectionString: project.uriFor(db) });
      await client.connect();
      try {
        return (await client.query(text)).rows as Record<string, unknown>[];
      } finally {
        await client.end();
      }
    },
    tmp: "",
    uriFor(db) {
      const url = new URL(container.getConnectionUri());
      url.pathname = `/${db}`;
      return url.toString();
    },
  };
  beforeAll(async () => {
    container = await startPostgres(major);
  }, 180_000);
  afterAll(async () => {
    await container?.stop();
  });

  beforeEach(async () => {
    const { git, sql } = project;
    const tmp = realpathSync(mkdtempSync(join(tmpdir(), "branchkit-project-")));
    const [repo, feature, hotfix] = ["repo", "feature", "hotfix"].map((name) => join(tmp, name));
    Object.assign(project, { feature, hotfix, repo, tmp });
    execFileSync("git", ["init", "-q", "-b", "main", repo]);
    writeFileSync(join(repo, ".gitignore"), ".env*\n");
    git("add", "-A");
    git("-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-q", "-m", "init");
    git("worktree", "add", "-q", "-b", "feature", feature);
    git("worktree", "add", "-q", "-b", "hotfix", hotfix);
    writeFileSync(join(repo, ".env"), `DATABASE_URL=${project.uriFor("shop")}\n`);
    for (const name of ["DATABASE_URL", "BRANCHKIT_PG_DIR", "CODEX_HOME"]) {
      vi.stubEnv(name, "");
    }
    vi.stubEnv("XDG_CACHE_HOME", join(tmp, "cache"));
    vi.stubEnv("HOME", join(tmp, "home"));
    await sql("postgres", 'CREATE DATABASE "shop"');
    await sql("shop", "CREATE TABLE item (id int PRIMARY KEY); INSERT INTO item VALUES (1), (2);");
    await project.ok("new", "--worktree", feature);
  });
  afterEach(async () => {
    vi.unstubAllEnvs();
    rmSync(project.tmp, { force: true, recursive: true });
    for (const name of await project.dbNames()) {
      await project.sql("postgres", `DROP DATABASE "${name}" WITH (FORCE)`);
    }
  });
  return project;
}

/** `context` on a server that first waits for `before` with each statement, which can also refuse it. */
export function interrupted(context: CliContext, before: (text: string) => unknown): CliContext {
  const { connector } = context.ctx;
  const withClient: typeof connector.withClient = (db, fn) =>
    connector.withClient(db, (client) =>
      fn({
        query: async (text, values) => {
          await before(text);
          return client.query(text, values);
        },
      })
    );
  return { ...context, ctx: { ...context.ctx, connector: { withClient } } };
}
