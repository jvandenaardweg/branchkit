/**
 * Every `sslmode` against two real Postgres servers: one that refuses a connection without encryption, and one that
 * can't encrypt. What works on the first is encrypted, whoever says so. Both consumers of a connection string are asked,
 * the driver and pg_dump. Needs Docker, pg_dump/pg_restore and openssl; skips (never fails) without the first two.
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { RefusalError } from "@branchkit/core/errors";
import { startPostgres } from "@branchkit/core/testing/postgres-container";
import { createConnector, testConnection } from "@branchkit/node/pg-client";
import { createPgToolRunnerAt } from "@branchkit/node/pg-tool-runner";
import type { StartedPostgreSqlContainer } from "@testcontainers/postgresql";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { pgToolsRoot } from "./pg-tools";
import { runCli } from "./testing/documented-cli";
import { PROGRAM } from "./testing/one-file";
import { putOnServer } from "./testing/server-files";
import { systemPgMajor } from "./testing/system-pg";

const major = systemPgMajor();
// The one-file build uses its own pg_dump only without encryption: one-file.integration.test.ts has its share of this.
const suite = major === null || PROGRAM !== null ? describe.skip : describe;

suite("sslmode, against real servers", () => {
  let tmp: string;
  /** Only takes encrypted connections. */
  let strict: StartedPostgreSqlContainer;
  /** Can't encrypt. */
  let plain: StartedPostgreSqlContainer;

  const file = (name: string): string => join(tmp, name);

  const urlOf = (server: StartedPostgreSqlContainer, params: string, { db = "postgres", host = "localhost", user = "test" } = {}): string =>
    `postgres://${user}:test@${host}:${server.getPort()}/${db}${params && `?${params}`}`;

  /** Whether the driver and pg_dump each get in. */
  async function getsIn(url: string): Promise<{ driver: boolean; tools: boolean }> {
    const works = (attempt: Promise<unknown>): Promise<boolean> =>
      attempt.then(
        () => true,
        () => false
      );

    const [driver, tools] = await Promise.all([
      works(createConnector(url).withClient("postgres", (client) => client.query("SELECT 1"))),
      works(createPgToolRunnerAt(pgToolsRoot({ serverMajor: major, url }), url, { serverMajor: major }).dumpSchema("postgres")),
    ]);

    return { driver, tools };
  }

  /** A CA, and what it signed: the server's certificate for `localhost`, and one for the role `cert_user`. */
  function makeCertificates(): void {
    const openssl = (...args: string[]) => execFileSync("openssl", args, { cwd: tmp, stdio: "pipe" });

    for (const ca of ["ca", "other-ca"]) {
      openssl(
        "req",
        "-x509",
        "-newkey",
        "rsa:2048",
        "-nodes",
        "-days",
        "2",
        "-subj",
        `/CN=${ca}`,
        "-keyout",
        `${ca}.key`,
        "-out",
        `${ca}.crt`
      );
    }

    writeFileSync(file("names"), "subjectAltName=DNS:localhost\n");

    for (const [name, subject] of [
      ["server", "localhost"],
      ["client", "cert_user"],
    ]) {
      openssl("req", "-newkey", "rsa:2048", "-nodes", "-subj", `/CN=${subject}`, "-keyout", `${name}.key`, "-out", `${name}.csr`);
      const signed = ["-CA", "ca.crt", "-CAkey", "ca.key", "-CAcreateserial", "-days", "2", "-extfile", "names"];

      openssl("x509", "-req", "-in", `${name}.csr`, ...signed, "-out", `${name}.crt`);
    }
  }

  async function requireTls(server: StartedPostgreSqlContainer): Promise<void> {
    const client = new Client({ connectionString: urlOf(server, "") });

    await client.connect();
    const put = (name: string, text: string) => putOnServer((sql) => client.query(sql), name, text);

    for (const name of ["ca.crt", "server.crt", "server.key"]) {
      await put(name, readFileSync(file(name), "utf8"));
    }

    // With `md5` it takes both kinds of passwords: Postgres 13 still makes those by itself.
    await put("pg_hba.conf", "hostssl all cert_user all cert\nhostssl all all all md5");
    await client.query("CREATE ROLE cert_user LOGIN");
    await client.query("CREATE DATABASE shop_development");
    await client.query("ALTER SYSTEM SET ssl_ca_file = 'ca.crt'");
    await client.query("ALTER SYSTEM SET ssl = on");
    await client.query("SELECT pg_reload_conf()");
    await client.end();

    await vi.waitFor(
      async () => {
        const ready = await getsIn(urlOf(server, "sslmode=require"));

        if (!(ready.driver && ready.tools)) {
          throw new Error("the server does not take encrypted connections yet");
        }
      },
      { interval: 200, timeout: 15_000 }
    );
  }

  beforeAll(async () => {
    vi.stubEnv("PGSSLMODE", undefined);
    vi.stubEnv("PGSSLROOTCERT", undefined);
    vi.stubEnv("DATABASE_URL", undefined);
    tmp = realpathSync(mkdtempSync(join(tmpdir(), "branchkit-tls-")));
    vi.stubEnv("HOME", file("home"));
    vi.stubEnv("XDG_CACHE_HOME", file("cache"));
    makeCertificates();
    [strict, plain] = await Promise.all([startPostgres(major as number), startPostgres(major as number)]);
    await requireTls(strict);
  }, 180_000);

  afterAll(async () => {
    vi.unstubAllEnvs();
    await Promise.all([strict?.stop(), plain?.stop()]);
    rmSync(tmp, { force: true, recursive: true });
  });

  const both = { driver: true, tools: true };
  const none = { driver: false, tools: false };

  it.each(["sslmode=require", "sslmode=no-verify", "ssl=true", "sslmode=prefer&sslmode=require"])(
    "%s encrypts, or does not connect",
    async (params) => {
      expect(await getsIn(urlOf(strict, params))).toEqual(both);
      expect(await getsIn(urlOf(plain, params))).toEqual(none);
    }
  );

  it.each(["verify-ca", "verify-full"])("sslmode=%s takes only the certificate of a server it can trust", async (mode) => {
    const trusting = (ca: string): string => `sslmode=${mode}&sslrootcert=${file(ca)}`;

    expect(await getsIn(urlOf(strict, trusting("ca.crt")))).toEqual(both);
    expect(await getsIn(urlOf(strict, trusting("other-ca.crt")))).toEqual(none);
    expect(await getsIn(urlOf(plain, trusting("ca.crt")))).toEqual(none);
    // The certificate is for localhost: only verify-full looks at that.
    expect(await getsIn(urlOf(strict, trusting("ca.crt"), { host: "127.0.0.1" }))).toEqual(mode === "verify-ca" ? both : none);
  });

  it("sslmode=verify-full without a CA trusts the usual ones, and this is none of those", async () => {
    expect(await getsIn(urlOf(strict, "sslmode=verify-full"))).toEqual(none);
    expect(await getsIn(urlOf(strict, "sslrootcert=system"))).toEqual(none);
  });

  it("sslrootcert is a CA to check, also with sslmode=require or without any", async () => {
    for (const mode of ["sslmode=require&", ""]) {
      expect(await getsIn(urlOf(strict, `${mode}sslrootcert=${file("ca.crt")}`))).toEqual(both);
      expect(await getsIn(urlOf(strict, `${mode}sslrootcert=${file("other-ca.crt")}`))).toEqual(none);
    }
  });

  it("sslcert and sslkey show the server who this is", async () => {
    const own = `sslcert=${file("client.crt")}&sslkey=${file("client.key")}`;

    expect(await getsIn(urlOf(strict, `sslmode=require&${own}`, { user: "cert_user" }))).toEqual(both);
    expect(await getsIn(urlOf(strict, "sslmode=require", { user: "cert_user" }))).toEqual(none);
  });

  it.each(["", "sslmode=disable", "ssl=false"])("%j does not encrypt", async (params) => {
    // Without a word about it, libpq tries encryption first.
    expect(await getsIn(urlOf(strict, params))).toEqual({ driver: false, tools: params === "" });
    expect(await getsIn(urlOf(plain, params))).toEqual(both);
  });

  it.each(["allow", "prefer"])("sslmode=%s is fine without encryption, and only the tools use it where they must", async (mode) => {
    expect(await getsIn(urlOf(strict, `sslmode=${mode}`))).toEqual({ driver: false, tools: true });
    expect(await getsIn(urlOf(plain, `sslmode=${mode}`))).toEqual(both);
  });

  it("$PGSSLMODE decides for a connection string that says nothing, and only for that", async () => {
    vi.stubEnv("PGSSLMODE", "require");

    try {
      expect(await getsIn(urlOf(plain, ""))).toEqual(none);
      expect(await getsIn(urlOf(plain, "sslmode=disable"))).toEqual(both);
    } finally {
      vi.stubEnv("PGSSLMODE", undefined);
    }
  });

  describe("a command", () => {
    async function cli(...argv: string[]): Promise<{ code: number; err: string; out: string }> {
      const out: string[] = [];
      const err: string[] = [];

      const code = await runCli([...argv, ...(argv.includes("--worktree") ? [] : ["--worktree", file("feature")])], {
        color: false,
        confirm: () => Promise.reject(new RefusalError("pass --yes", { code: "NEEDS_YES" })),
        err: (line) => err.push(line),
        out: (line) => out.push(line),
      });

      return { code, err: err.join("\n"), out: out.join("\n") };
    }

    beforeAll(() => {
      const git = (...args: string[]) =>
        execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { stdio: "pipe" });

      git("init", "-q", "-b", "main", file("repo"));
      git("-C", file("repo"), "commit", "-q", "--allow-empty", "-m", "init");
      git("-C", file("repo"), "worktree", "add", "-q", "-b", "feature", file("feature"));
    });

    it("copies a database over an encrypted connection, and keeps the setting in the env file", async () => {
      const url = urlOf(strict, `sslmode=verify-full&sslrootcert=${file("ca.crt")}`, { db: "shop_development" });
      const made = await cli("new", "--json", "--url", url);

      expect(made.code, made.err).toBe(0);
      expect(JSON.parse(made.out)).toMatchObject({ created: true, database: "shop_dev_feature" });
      expect(readFileSync(join(file("feature"), ".env.local"), "utf8")).toContain(url.replace("shop_development", "shop_dev_feature"));
    }, 60_000);

    it("encrypts whatever else it does: this server takes nothing else", async () => {
      const url = urlOf(strict, `sslmode=verify-full&sslrootcert=${file("ca.crt")}`, { db: "shop_development" });

      const sql = (db: string, statement: string) =>
        createConnector(url).withClient(db, async (client) => (await client.query(statement)).rows as unknown[]);

      const works = async (...argv: string[]) => {
        const { code, err, out } = await cli(...argv, "--url", url);

        expect(code, `${argv.join(" ")}: ${err}`).toBe(0);

        return out;
      };

      await sql("shop_development", "CREATE TABLE items (id int PRIMARY KEY); INSERT INTO items SELECT generate_series(1, 1000)");
      await works("reset", "--yes");
      // Only the changed rows are copied now, over a connection of its own.
      await sql("shop_development", "INSERT INTO items VALUES (1001)");
      await works("reset", "--yes");
      expect(await sql("shop_dev_feature", "SELECT max(id) FROM items")).toEqual([{ max: 1001 }]);

      await works("checkpoint", "save", "before");
      await sql("shop_dev_feature", "INSERT INTO items VALUES (2000)");
      expect(await works("diff")).toContain("items");
      await works("merge", "feature", "--yes", "--worktree", file("repo"));
      expect(await sql("shop_development", "SELECT max(id) FROM items")).toEqual([{ max: 2000 }]);
      expect(await works("ls")).toContain("shop_dev_feature");
    }, 60_000);

    it("run: psql encrypts as the connection string says, whatever the shell has", async () => {
      const url = urlOf(strict, `sslmode=verify-full&sslrootcert=${file("ca.crt")}`, { db: "shop_development" });

      expect((await cli("new", "--url", url)).code).toBe(0);

      const query = "SELECT current_database(), ssl FROM pg_stat_ssl WHERE pid = pg_backend_pid()";
      const psql = ["psql", "-XAtq", "-o", file("seen"), "-c", query];

      vi.stubEnv("PGSSLMODE", "disable");
      const { code, err } = await cli("run", "--worktree", file("feature"), "--url", url, "--", ...psql);

      vi.stubEnv("PGSSLMODE", undefined);
      expect(code, err).toBe(0);
      expect(readFileSync(file("seen"), "utf8").trim()).toBe("shop_dev_feature|t");

      const { env } = JSON.parse((await cli("env", "--json", "--url", url)).out) as { env: Record<string, string> };

      expect(env).toMatchObject({ PGDATABASE: "shop_dev_feature", PGSSLMODE: "verify-full", PGSSLROOTCERT: file("ca.crt") });
    }, 60_000);

    it("run: a driver without settings still connects to a server that can't encrypt, where that is fine", async () => {
      const worktree = file("fine");

      execFileSync("git", ["-C", file("repo"), "worktree", "add", "-q", "-b", "fine", worktree], { stdio: "pipe" });
      const url = urlOf(plain, "sslmode=prefer", { db: "test" });

      expect((await cli("new", "--worktree", worktree, "--url", url)).code).toBe(0);

      const app = `const c = new (require("pg").Client)(); c.connect().then(() => c.query("SELECT current_database() AS db")).then(({ rows }) => { require("fs").writeFileSync(process.env.SEEN, rows[0].db); return c.end(); });`;

      vi.stubEnv("NODE_PATH", join(import.meta.dirname, "..", "node_modules"));
      vi.stubEnv("SEEN", file("seen"));
      const { code, err } = await cli("run", "--worktree", worktree, "--url", url, "--", process.execPath, "-e", app);

      vi.stubEnv("NODE_PATH", undefined);
      vi.stubEnv("SEEN", undefined);
      expect(code, err).toBe(0);
      expect(readFileSync(file("seen"), "utf8")).toBe("test_dev_fine");
    }, 60_000);

    it("says that it does not trust the server", async () => {
      const url = urlOf(strict, `sslmode=verify-full&sslrootcert=${file("other-ca.crt")}`, { db: "shop_development" });

      expect(await cli("ls", "--url", url)).toMatchObject({ code: 1, err: expect.stringContaining("certificate") });
    });

    it("stops when the server can't encrypt", async () => {
      expect(await cli("new", "--url", urlOf(plain, "sslmode=require", { db: "test" }))).toMatchObject({
        code: 1,
        err: expect.stringContaining("The server does not support SSL connections"),
      });
    });

    it("says what is wrong with the settings, before it connects", async () => {
      const refusal = async (params: string) => cli("ls", "--url", urlOf(plain, params, { db: "test" }));

      expect(await refusal("sslmode=required")).toMatchObject({
        code: 2,
        err: expect.stringContaining('sslmode "required" — use one of disable,'),
      });

      expect(await refusal("sslmode=verify-ca")).toMatchObject({ code: 2, err: expect.stringContaining("add sslrootcert=<file>") });

      expect(await refusal(`sslmode=require&sslrootcert=${file("gone.crt")}`)).toMatchObject({
        code: 2,
        err: expect.stringContaining(`can't read the sslrootcert of the connection string, ${file("gone.crt")} (ENOENT)`),
      });
    });
  });

  it("tells the app that a server can't encrypt", async () => {
    expect(await testConnection(urlOf(plain, "sslmode=require"))).toMatchObject({ error: expect.stringContaining("SSL"), ok: false });
    expect(await testConnection(urlOf(strict, "sslmode=require"))).toMatchObject({ ok: true });

    expect(await testConnection(urlOf(strict, "sslmode=required"))).toMatchObject({
      error: expect.stringContaining("required"),
      ok: false,
    });
  });
});
