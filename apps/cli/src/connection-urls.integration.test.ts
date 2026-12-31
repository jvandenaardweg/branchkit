/**
 * What a connection string means is up to Postgres' own programs. So every one here goes to `psql` first, and what
 * Branchkit makes of it has to end up in the same database, as the same role: the driver, pg_dump, the string for another
 * database, and the variables that `run` sets. Needs Docker and Postgres' programs; skipped without them.
 */
import { execFile } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { startPostgres } from "@branchkit/core/testing/postgres-container";
import { dbNameFromConnectionString } from "@branchkit/core/worktree-naming";
import { connectionStringForDb, createConnector } from "@branchkit/node/pg-client";
import { createPgToolRunnerAt } from "@branchkit/node/pg-tool-runner";
import type { StartedPostgreSqlContainer } from "@testcontainers/postgresql";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { libpqVariables } from "./env-refs";
import { pgToolsRoot } from "./pg-tools";
import { PROGRAM } from "./testing/one-file";
import { systemPgMajor } from "./testing/system-pg";

const major = systemPgMajor();
const suite = major === null || PROGRAM !== null ? describe.skip : describe;

/** Roles and passwords with what has a meaning in a URL, a shell or SQL. Branchkit refuses a database with such a name. */
const ROLES = [
  { name: "plain", password: "secret" },
  { name: "me@work", password: "p@ss:w/rd?#%41" },
  { name: "O'Brien", password: `it's "$HOME" \\ + &` },
  { name: "Ünï", password: "pässwörd 1" },
];

const DATABASES = ["plain_db", "Shop_Dev", "123"];

const ASK = "SELECT current_user || ' in ' || current_database() AS who";
const e = encodeURIComponent;

suite("a connection string", () => {
  let server: StartedPostgreSqlContainer;
  let tmp: string;

  beforeAll(async () => {
    tmp = mkdtempSync(join(tmpdir(), "branchkit-urls-"));
    server = await startPostgres(major as number);

    await createConnector(server.getConnectionUri()).withClient("postgres", async (client) => {
      for (const { name, password } of ROLES) {
        await client.query(`CREATE ROLE "${name}" SUPERUSER LOGIN PASSWORD '${password.replaceAll("'", "''")}'`);
      }

      for (const name of DATABASES) {
        await client.query(`CREATE DATABASE "${name}"`);
      }
    });
  }, 120_000);

  afterAll(async () => {
    await server?.stop();
    rmSync(tmp, { force: true, recursive: true });
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  /** What psql says, or null when it doesn't get in. */
  const psql = (args: string[], env: Record<string, string> = {}): Promise<string | null> =>
    new Promise((resolve) => {
      execFile("psql", ["-XAtwc", ASK, ...args], { env: { ...process.env, ...env } }, (error, stdout) => {
        resolve(error ? null : stdout.trim());
      });
    });

  /** What each part of Branchkit that uses `url` ends up with. */
  async function ours(url: string): Promise<Record<string, string | null>> {
    const database = dbNameFromConnectionString(url) as string;
    const none = (): null => null;

    const [driver, moved, run, tools] = await Promise.all([
      createConnector(url)
        .withClient(database, async (client) => (await client.query<{ who: string }>(ASK)).rows[0].who)
        .catch(none),
      psql([connectionStringForDb(connectionStringForDb(url, "other"), database)]),
      psql([], libpqVariables(url)),
      createPgToolRunnerAt(pgToolsRoot({ serverMajor: major, url }), url, { serverMajor: major })
        .dumpSchema(database)
        .then(() => "works", none),
    ]);

    return { driver, moved, run, tools };
  }

  async function expectSame(url: string): Promise<string | null> {
    const who = await psql([url]);

    expect(await ours(url), url).toEqual({ driver: who, moved: who, run: who, tools: who === null ? null : "works" });

    return who;
  }

  const at = (): string => `${server.getHost()}:${server.getPort()}`;

  it.each(ROLES)("means the same with the role $name", async ({ name, password }) => {
    expect(await expectSame(`postgres://${e(name)}:${e(password)}@${at()}/plain_db`)).toBe(`${name} in plain_db`);
    expect(await expectSame(`postgres://${e(name)}:wrong@${at()}/plain_db`)).toBeNull();
  });

  it.each(DATABASES)("means the same with the database %s", async (database) => {
    expect(await expectSame(`postgresql://plain:secret@${at()}/${e(database)}?connect_timeout=5`)).toBe(`plain in ${database}`);
  });

  it("means the same with the role and password somewhere else", async () => {
    const file = join(tmp, "pgpass");

    vi.stubEnv("PGUSER", "me@work");
    expect(await expectSame(`postgres://${at()}/plain_db`)).toBeNull();

    vi.stubEnv("PGPASSWORD", ROLES[1].password);
    expect(await expectSame(`postgres://${at()}/plain_db`)).toBe("me@work in plain_db");
    expect(await expectSame(`postgres://plain:secret@${at()}/plain_db`)).toBe("plain in plain_db");

    vi.stubEnv("PGPASSWORD", undefined);
    writeFileSync(file, "*:*:*:plain:secret\n", { mode: 0o600 });
    vi.stubEnv("PGPASSFILE", file);
    expect(await expectSame(`postgres://plain@${at()}/plain_db`)).toBe("plain in plain_db");
  });

  it("means the same with variables for another server in the shell", async () => {
    vi.stubEnv("PGHOST", "nowhere.invalid");
    vi.stubEnv("PGPORT", "1");
    vi.stubEnv("PGDATABASE", "nothing");
    vi.stubEnv("PGUSER", "nobody");

    expect(await expectSame(`postgres://plain:secret@${at()}/plain_db`)).toBe("plain in plain_db");
  });
});
