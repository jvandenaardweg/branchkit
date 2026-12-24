/**
 * The program that scripts/one-file.mjs builds, on a computer with git and a Postgres server and nothing else: no Node,
 * no pg_dump. Only when BRANCHKIT_BIN says where the program is, see testing/one-file.ts. Its Postgres is in Docker,
 * or the one that BRANCHKIT_TEST_URL leads to: CI has no Docker on a Mac.
 */
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { startPostgres } from "@branchkit/core/testing/postgres-container";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { builtForPg, PROGRAM } from "./testing/one-file";

const SCHEMA = `
  CREATE TYPE mood AS ENUM ('happy', 'zażółć');
  CREATE TABLE author (id serial PRIMARY KEY, name text NOT NULL UNIQUE, mood mood DEFAULT 'happy', extra jsonb);
  CREATE TABLE book (id bigint GENERATED ALWAYS AS IDENTITY, author_id int NOT NULL REFERENCES author, title text, CHECK (title <> ''));
  CREATE INDEX book_title ON book (lower(title));
  CREATE VIEW titles AS SELECT name, title FROM book JOIN author ON author.id = author_id;
  CREATE FUNCTION shout(text) RETURNS text LANGUAGE sql AS 'SELECT upper($1)';
  INSERT INTO author (name, mood, extra) VALUES ('Ada', 'happy', '{"a": [1, null]}'), (E'tab\\there\\nand a line', 'zażółć', NULL);
  INSERT INTO book (author_id, title) SELECT 1 + n % 2, 'Book ' || n FROM generate_series(1, 5000) n;`;
const CONTENTS = `
  SELECT (SELECT md5(string_agg(author::text, '|' ORDER BY id)) FROM author) AS authors,
    (SELECT md5(string_agg(titles::text, '|' ORDER BY title, name)) FROM titles) AS titles,
    (SELECT string_agg(indexdef, '|' ORDER BY indexname) FROM pg_indexes WHERE schemaname = 'public') AS indexes,
    (SELECT string_agg(pg_get_constraintdef(oid), '|' ORDER BY conname) FROM pg_constraint WHERE connamespace = 'public'::regnamespace) AS constraints,
    shout('x') AS shout, nextval('author_id_seq') AS next`;

describe.skipIf(PROGRAM === null)("the one-file build, with only git on the computer", () => {
  let server: { stop?(): Promise<unknown>; url: string };
  let tmp: string;
  let repo: string;
  let env: Record<string, string>;

  function uriFor(db: string): string {
    const url = new URL(server.url);
    url.pathname = `/${db}`;
    return url.toString();
  }

  async function sql(db: string, text: string): Promise<Record<string, unknown>[]> {
    const client = new Client({ connectionString: uriFor(db) });
    await client.connect();
    try {
      return (await client.query(text)).rows as Record<string, unknown>[];
    } finally {
      await client.end();
    }
  }

  const branchkit = (cwd: string, ...args: string[]): { code: number | null; err: string; out: string } => {
    const { error, status, stderr, stdout } = spawnSync(PROGRAM as string, args, { cwd, encoding: "utf8", env });
    if (error) {
      throw error;
    }
    return { code: status, err: stderr, out: stdout };
  };
  const git = (...args: string[]): string => execFileSync("git", ["-C", repo, ...args], { encoding: "utf8", env, stdio: "pipe" });

  beforeAll(async () => {
    tmp = realpathSync(mkdtempSync(join(tmpdir(), "branchkit-one-file-")));
    if (process.env.BRANCHKIT_TEST_URL) {
      server = { url: process.env.BRANCHKIT_TEST_URL };
    } else {
      const container = await startPostgres(builtForPg());
      server = { stop: () => container.stop(), url: container.getConnectionUri() };
    }
    // Not /usr/bin, where a Linux has Node and pg_dump as well.
    const bin = join(tmp, "bin");
    mkdirSync(bin);
    for (const name of ["git", "sh"]) {
      symlinkSync(execFileSync("sh", ["-c", `command -v ${name}`], { encoding: "utf8" }).trim(), join(bin, name));
    }
    env = { GIT_CONFIG_NOSYSTEM: "1", HOME: join(tmp, "home"), PATH: bin, TMPDIR: tmp };
    mkdirSync(env.HOME);

    await sql("postgres", "CREATE DATABASE onefile_development");
    await sql("onefile_development", SCHEMA);
    repo = join(tmp, "repo");
    execFileSync("git", ["init", "-q", "-b", "main", repo], { env });
    writeFileSync(join(repo, ".env"), `DATABASE_URL=${uriFor("onefile_development")}\nONLY_IN_THE_FILE=yes\n`);
    writeFileSync(join(repo, ".gitignore"), ".env*\n");
    git("add", "-A");
    git("-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-q", "-m", "init");
  }, 180_000);

  afterAll(async () => {
    if (server) {
      for (const { datname } of await sql("postgres", String.raw`SELECT datname FROM pg_database WHERE datname LIKE '%onefile\_%'`)) {
        await sql("postgres", `DROP DATABASE "${String(datname)}" WITH (FORCE)`);
      }
      await server.stop?.();
    }
    rmSync(tmp, { force: true, recursive: true });
  });

  it("really has nothing else to use", () => {
    for (const name of ["bun", "node", "pg_dump", "pg_restore", "psql"]) {
      expect(spawnSync("sh", ["-c", `command -v ${name}`], { env }).status, name).not.toBe(0);
    }
  });

  it("copies the base with the pg_dump and pg_restore inside it", async () => {
    const feature = join(tmp, "feature");
    git("worktree", "add", "-q", "-b", "feature", feature);
    const made = branchkit(feature, "new", "--json");

    expect(made.code, made.err).toBe(0);
    expect(JSON.parse(made.out)).toMatchObject({ created: true, database: "onefile_dev_feature" });
    expect(await sql("onefile_dev_feature", CONTENTS)).toEqual(await sql("onefile_development", CONTENTS));
    const [version] = readdirSync(join(env.HOME, ".cache", "branchkit", "own-tools"));
    expect(readdirSync(join(env.HOME, ".cache", "branchkit", "own-tools", version)).toSorted()).toEqual(["pg_dump", "pg_restore"]);
    expect(JSON.parse(branchkit(feature, "config", "--json").out)).toMatchObject({ pgTools: { source: "own" } });
  }, 60_000);

  it("puts a branch's database in place of the base, after a backup", async () => {
    const feature = join(tmp, "feature");
    await sql("onefile_dev_feature", "INSERT INTO author (name) VALUES ('Only on the branch')");
    const promoted = branchkit(feature, "promote", "--yes", "--json");

    expect(promoted.code, promoted.err).toBe(0);
    expect(await sql("onefile_development", "SELECT 1 FROM author WHERE name = 'Only on the branch'")).toHaveLength(1);
    const { backup } = JSON.parse(promoted.out) as { backup: string };
    expect(await sql(backup, "SELECT count(*)::int AS count FROM author")).toEqual([{ count: 2 }]);
  }, 60_000);

  it("passes on the environment it got, and nothing that it found in an env file", () => {
    const run = branchkit(join(tmp, "feature"), "run", "--", "sh", "-c", 'echo "$DATABASE_URL $ONLY_IN_THE_FILE."');

    expect(run).toMatchObject({ code: 0, out: `${uriFor("onefile_dev_feature")} .\n` });
    // The base's env file is not $DATABASE_URL either.
    expect(JSON.parse(branchkit(repo, "config", "--json").out)).toMatchObject({ base: { source: "dotenv" } });
  });

  it("is found by the git hook, wherever it is", () => {
    git("switch", "-q", "-c", "side");
    const made = branchkit(repo, "new", "--json");
    expect(made.code, made.err).toBe(0);
    const envFile = (): string => readFileSync((JSON.parse(made.out) as { envFile: string }).envFile, "utf8");
    expect(envFile()).toContain("/onefile_dev_side");
    const hook = branchkit(repo, "hook", "install");
    expect(hook.code, hook.err).toBe(0);

    git("switch", "-q", "main");
    expect(envFile()).toContain("/onefile_development");
    git("switch", "-q", "side");
    expect(envFile()).toContain("/onefile_dev_side");
  }, 60_000);

  it("never copies in plain text over a connection that asks for encryption", async () => {
    const [key, cert] = [join(tmp, "key.pem"), join(tmp, "cert.pem")];
    execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-subj", "/CN=localhost", "-keyout", key, "-out", cert], {
      stdio: "pipe",
    });
    for (const [name, file] of [
      ["server.key", key],
      ["server.crt", cert],
    ]) {
      const lines = readFileSync(file, "utf8").trim().split("\n");
      const rows = lines.map((line) => `('${line}')`).join(", ");
      await sql("postgres", `COPY (VALUES ${rows}) TO PROGRAM 'cat > ${name} && chmod 600 ${name}'`);
    }
    await sql("postgres", "ALTER SYSTEM SET ssl = on");
    await sql("postgres", "SELECT pg_reload_conf()");
    try {
      const encrypted = ["--url", `${uriFor("onefile_development")}?sslmode=no-verify`];
      const feature = join(tmp, "feature");
      // The program itself can: it reads the databases over that connection.
      await expect.poll(() => branchkit(feature, "status", ...encrypted, "--json").code).toBe(0);

      // Its tools can't, so they stay packed. Whether a copy works then depends on the tools of this computer.
      const unpacked = join(env.HOME, ".cache", "branchkit", "own-tools");
      rmSync(unpacked, { recursive: true });
      expect(JSON.parse(branchkit(feature, "config", ...encrypted, "--json").out)).toMatchObject({ pgTools: { source: "found" } });
      branchkit(feature, "promote", "--yes", ...encrypted);
      const second = join(tmp, "second");
      await sql("postgres", "CREATE DATABASE onefile_second");
      execFileSync("git", ["init", "-q", second], { env });
      expect(branchkit(second, "init", "--yes", "--url", `${uriFor("onefile_second")}?sslmode=no-verify`).code).toBe(0);
      expect(existsSync(unpacked)).toBe(false);
      expect(branchkit(feature, "promote", "--yes").code).toBe(0);
      expect(existsSync(unpacked)).toBe(true);
    } finally {
      await sql("postgres", "ALTER SYSTEM RESET ssl");
      await sql("postgres", "SELECT pg_reload_conf()");
    }
  }, 60_000);

  it("has the agent skill and the changelog in it, and says what it runs on", () => {
    expect(branchkit(tmp, "skill").out).toBe(readFileSync(join(import.meta.dirname, "..", "skill", "SKILL.md"), "utf8"));
    const { changes } = JSON.parse(branchkit(tmp, "changelog", "--json").out) as { changes: { version: string }[] };
    expect(changes[0]?.version).toBe(branchkit(tmp, "--version").out.trim());
    expect(branchkit(repo, "feedback", "slow").out).toMatch(/^- Bun \d+\.\d+\.\d+$/m);
  });

  it("offers no update: there is no release of it", () => {
    expect(branchkit(tmp, "update")).toMatchObject({ code: 2, err: expect.stringContaining("no release to update it to") });
  });
});
