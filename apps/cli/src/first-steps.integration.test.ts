/**
 * The first commands in a project that nobody set up: which database is found as the base, where a branch gets its
 * connection string, and what is said when something is wrong. The real `runCli()` against a real Postgres of its own
 * (testcontainers) and real git worktrees. Needs Docker and pg_dump/pg_restore on PATH; skips (never fails) without them.
 */
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { beforeEach, describe, expect, it, vi } from "vitest";

import { Setup } from "./commands/init/setup";
import { withContext } from "./context";
import { silent } from "./io";
import { guided, key } from "./testing/guided";
import type { Ran } from "./testing/project";
import { useShop } from "./testing/shop";
import { systemPgMajor } from "./testing/system-pg";

const major = systemPgMajor();
const suite = major === null ? describe.skip : describe;

const SALE = "shop_dev_add_sale";

suite("the first commands in a project", () => {
  const shop = useShop(major as number);
  const { git, sql, uriFor } = shop;
  let repo = "";
  let settingsFile = "";

  beforeEach(() => {
    ({ repo } = shop);
    settingsFile = join(repo, ".git", "branchkit.json");
  });

  const at = (path: string, ...argv: string[]): Promise<Ran> => shop.cli([...argv, "--worktree", path]);
  const read = (...path: string[]): string => readFileSync(join(...path), "utf8");

  const write = (path: string, text: string): void => {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, text);
  };

  const url = (db: string, name = "DATABASE_URL"): string => `${name}=${uriFor(db)}\n`;

  /** A worktree on the branch add-sale. */
  function worktree(): string {
    const path = join(shop.tmp, "add-sale");

    git(repo, "worktree", "add", "-q", "-b", "add-sale", path);

    return path;
  }

  describe("with a connection string that is wrong", () => {
    it("saves nothing, says where it is from, and works once that is corrected", async () => {
      git(repo, "switch", "-q", "-c", "add-sale");
      write(join(repo, ".env"), url("shop_typo"));
      const wrong = await at(repo, "new");

      expect(wrong.code).toBe(1);
      expect(wrong.err).toMatch(/base database "shop_typo" does not exist.+\nThe connection string is from \.env$/);
      expect(existsSync(settingsFile)).toBe(false);

      write(join(repo, ".env"), url("shop_development"));
      expect(await at(repo, "new")).toMatchObject({ code: 0, out: expect.stringContaining(`created ${SALE}`) });
      expect(existsSync(settingsFile)).toBe(true);
    }, 60_000);

    it("says how to change one that is saved, and names the file in the primary checkout from a worktree", async () => {
      const path = worktree();

      write(join(repo, ".env"), url("shop_typo"));
      expect((await at(path, "new")).err).toContain(`\nThe connection string is from ${join(repo, ".env")}`);

      await sql("CREATE DATABASE shop_gone");
      expect((await at(repo, "init", "--url", uriFor("shop_gone"), "--no-snapshot")).code).toBe(0);
      await sql("DROP DATABASE shop_gone");
      expect((await at(repo, "ls", "--url", uriFor("shop_gone"))).err).not.toContain("The connection string is from");
      expect((await at(path, "new")).err).toMatch(/is from the saved setup, .+branchkit\.json\. `branchkit init --url <url>` changes it$/);
    }, 60_000);

    it("says so of a password that is refused, and of a $DATABASE_URL", async () => {
      vi.stubEnv("DATABASE_URL", uriFor("shop_development", { name: "nobody", password: "wrong" }));

      try {
        expect((await at(repo, "ls")).err).toMatch(/authentication failed.+\nThe connection string is from \$DATABASE_URL$/);
      } finally {
        vi.stubEnv("DATABASE_URL", "");
      }
    }, 60_000);
  });

  it("says what a user needs that may not create databases, and passes on what else is refused", async () => {
    await sql("CREATE ROLE limited LOGIN PASSWORD 'pw'");

    try {
      const path = worktree();

      write(join(repo, ".env"), `DATABASE_URL=${uriFor("shop_development", { name: "limited", password: "pw" })}\n`);
      const { code, err } = await at(path, "new");

      expect(code).toBe(2);
      expect(err).toContain('the Postgres user "limited" may not create databases');
      expect(err).toContain('ALTER ROLE "limited" CREATEDB');
    } finally {
      await sql("DROP ROLE limited");
    }

    write(join(repo, ".env"), url("shop_development"));
    const refused = Object.assign(new Error("must be owner"), { code: "42501" });

    const failing = (before: (context: Parameters<Parameters<typeof withContext>[2]>[0]) => void): Promise<never> =>
      withContext({ worktree: repo }, silent, (context) => {
        before(context);

        throw refused;
      });

    await expect(failing(() => undefined)).rejects.toBe(refused);

    // Also when the server doesn't say what the user may do.
    await expect(
      failing(({ ctx }) => {
        ctx.connector.withClient = () => Promise.reject(new Error("gone"));
      })
    ).rejects.toBe(refused);
  }, 60_000);

  describe("in a worktree", () => {
    const made = async (path: string): Promise<string> => {
      const { code, err, out } = await at(path, "new", "--json");

      expect(code, err).toBe(0);

      return (JSON.parse(out) as { envFile: string }).envFile.slice(path.length + 1);
    };

    it("writes .env where the project has its connection string there, with what else leads to the base", async () => {
      write(join(repo, ".env"), url("shop_development") + url("shop_development", "DIRECT_URL"));
      const path = worktree();

      expect(await made(path)).toBe(".env");
      expect(read(path, ".env")).toBe(url(SALE) + url(SALE, "DIRECT_URL"));
      expect(existsSync(join(path, ".env.local"))).toBe(false);
      expect(await made(path)).toBe(".env");
      expect(JSON.parse((await at(path, "config", "--json")).out)).toMatchObject({ envFile: { source: "detected", value: ".env" } });
    }, 60_000);

    it("changes only the database in a .env that is there already", async () => {
      const path = worktree();
      const line = (db: string): string => `DATABASE_URL="${uriFor(db)}?application_name=app" # mine\nPORT=3001\n`;

      write(join(path, ".env"), line("shop_development"));
      expect(await made(path)).toBe(".env");
      expect(read(path, ".env")).toBe(line(SALE));

      // The same database from before the server got another port.
      write(join(path, ".env"), `DATABASE_URL=postgres://localhost:1/${SALE}\n`);
      expect(await made(path)).toBe(".env");
      expect(read(path, ".env")).toBe(url(SALE));
    }, 60_000);

    it("leaves a .env that names another database, and overrides it", async () => {
      const path = worktree();

      write(join(path, ".env"), url("shop_test"));

      for (let times = 0; times < 2; times++) {
        expect(await made(path)).toBe(".env.local");
        expect(read(path, ".env")).toBe(url("shop_test"));
        expect(read(path, ".env.local")).toBe(url(SALE));
      }
    }, 60_000);

    it("writes no password to a .env.local that git tracks, to override that", async () => {
      const path = worktree();

      write(join(path, ".env"), url("shop_test"));
      write(join(path, ".env.local"), "PORT=1\n");
      git(path, "add", "-f", ".env.local");
      expect(await at(path, "new")).toMatchObject({ code: 2, err: expect.stringContaining(".env.local is tracked by git") });
      expect(read(path, ".env.local")).toBe("PORT=1\n");
      expect(read(path, ".env")).toBe(url("shop_test"));
    }, 60_000);

    it.each<[why: string, prepare: (path: string) => void]>([
      ["the project has one in .env.local too", () => write(join(repo, ".env.local"), url("shop_development"))],
      ["the worktree has it there already", (path) => write(join(path, ".env.local"), url("shop_development"))],
      ["git does not ignore .env", (path) => write(join(path, ".gitignore"), ".env.local\n")],
      [
        "git tracks .env",
        (path) => {
          write(join(path, ".env"), "PORT=1\n");
          git(path, "add", "-f", ".env");
        },
      ],
    ])(
      "writes .env.local when %s",
      async (_why, prepare) => {
        const path = worktree();

        prepare(path);
        expect(await made(path)).toBe(".env.local");
        expect(read(path, ".env.local")).toBe(url(SALE));
      },
      60_000
    );
  });

  describe("without the variable in an env file", () => {
    /** The settings of `db`, as a project has them that gives each part a variable. `name`: its line with the name. */
    function parts(db: string, name = `DB_DATABASE=${db}\n`): string {
      const { hostname, password, port, username } = new URL(uriFor(db));

      return `DB_CONNECTION=pgsql\nDB_HOST=${hostname}\nDB_PORT=${port}\n${name}DB_USERNAME=${username}\nDB_PASSWORD=${password}\n`;
    }

    it("init finds the base in separate parts, says so, and a worktree gets its database", async () => {
      write(join(repo, ".env"), `APP_NAME=Shop\n${parts("shop_development")}`);
      const path = worktree();

      // Only `init` looks there: it shows what it found, and saves it.
      expect(await at(path, "new")).toMatchObject({
        code: 2,
        err: expect.stringContaining("no connection string found — run `branchkit init`"),
      });

      const { code, out } = await at(repo, "init", "--yes", "--no-snapshot");

      expect(code).toBe(0);
      expect(out).toMatch(/^The base is shop_development, found by DB_DATABASE in \.env\nSaved for this repo in /);
      expect(JSON.parse(read(settingsFile))).toMatchObject({ injection: { key: "DATABASE_URL" }, url: uriFor("shop_development") });
      const made = await at(path, "new");

      expect(made).toMatchObject({ code: 0, out: expect.stringContaining(`created ${SALE}`) });

      // An app that reads the parts finds all of them in the worktree's one file, with its own database.
      expect(made.err).toContain(`.env: DB_DATABASE, DB_CONNECTION, DB_HOST, DB_PORT, DB_USERNAME, DB_PASSWORD → ${SALE}`);
      expect(read(path, ".env")).toBe(`${url(SALE)}DB_DATABASE=${SALE}\n${parts("shop_development", "")}`);
      expect(existsSync(join(path, ".env.local"))).toBe(false);

      // Once it is saved, there is nothing left to find.
      expect((await at(repo, "init", "--yes", "--no-snapshot")).out).not.toContain("The base is");
    }, 60_000);

    it("init finds the base in a connection string of keywords, and each checkout gets its own database in it", async () => {
      const { hostname, password, port, username } = new URL(uriFor("shop_development"));
      const dsn = (db: string): string => `LIBPQ_DSN="host=${hostname} port=${port} user=${username} password=${password} dbname=${db}"\n`;

      write(join(repo, ".env"), `APP_NAME=Shop\n${dsn("shop_development")}`);
      const { code, out } = await at(repo, "init", "--yes", "--no-snapshot");

      expect(code).toBe(0);
      expect(out).toMatch(/^The base is shop_development, found by LIBPQ_DSN in \.env\n/);
      expect(JSON.parse(read(settingsFile))).toMatchObject({ injection: { key: "DATABASE_URL" }, url: uriFor("shop_development") });

      // A worktree that has no env file yet gets the line as the project has it, in the one file.
      const path = worktree();
      const made = await at(path, "new");

      expect(made).toMatchObject({ code: 0, err: expect.stringContaining(`.env: LIBPQ_DSN → ${SALE}`) });
      expect(read(path, ".env")).toBe(`${url(SALE)}${dsn(SALE)}`);

      // What a command is started with leads there too.
      const ran = await shop.cli(["--worktree", path, "run", "--", process.execPath, "-e", "0"]);

      expect(ran.err).toContain(`runs on ${SALE} (LIBPQ_DSN, DATABASE_URL, PGDATABASE)`);

      // A branch in the primary checkout changes the name in the line that is there.
      git(repo, "switch", "-q", "-c", "fix-tax");
      expect((await at(repo, "new")).code).toBe(0);
      expect(read(repo, ".env")).toBe(`APP_NAME=Shop\n${dsn("shop_dev_fix_tax")}`);
    }, 60_000);

    it("new and status say which setting for a container's host still leads to the dev database", async () => {
      const inContainer = `DATABASE_URL=${uriFor("shop_development").replace(/@[^/]+/, "@db:5432")}\n`;
      const settings = async (): Promise<unknown> => JSON.parse((await at(repo, "status", "--json")).out).settings;

      write(join(repo, ".env"), inContainer);
      write(join(repo, ".env.test"), inContainer);
      expect((await at(repo, "init", "--yes", "--no-snapshot", "--url", uriFor("shop_development"))).code).toBe(0);
      // On the main branch that is the database this checkout uses.
      expect(await settings()).toEqual([]);

      git(repo, "switch", "-q", "-c", "add-sale");
      const made = await at(repo, "new");
      const where = 'shop_development on the host "db"';

      expect(made).toMatchObject({
        code: 0,
        err: expect.stringContaining(`note: DATABASE_URL in .env was left alone: it leads to ${where}\n`),
      });

      expect(read(repo, ".env")).toBe(inContainer);
      expect((await at(repo, "status")).out).toContain(`! DATABASE_URL in .env leads to ${where}, which Branchkit leaves alone\n`);
      expect(await settings()).toEqual([{ branch: null, database: "shop_development", file: ".env", host: "db", key: "DATABASE_URL" }]);

      // Another branch's database counts too. Not a name that only looks like one, such as a shadow database.
      git(repo, "switch", "-q", "-c", "fix-tax");
      expect((await at(repo, "new")).code).toBe(0);
      git(repo, "switch", "-q", "add-sale");

      const named = (variable: string, database: string): string =>
        inContainer.replace("DATABASE_URL", variable).replace("shop_development", database);

      write(join(repo, ".env"), `${inContainer}${named("TAX_URL", "shop_dev_fix_tax")}${named("SHADOW_DATABASE_URL", "shop_dev_shadow")}`);

      expect(JSON.parse((await at(repo, "new", "--json")).out).left).toEqual([
        { file: ".env", host: "db", key: "DATABASE_URL", overriddenIn: null, reason: `it leads to ${where}` },
        { file: ".env", host: "db", key: "TAX_URL", overriddenIn: null, reason: 'it leads to shop_dev_fix_tax on the host "db"' },
      ]);

      expect(await settings()).toEqual([
        { branch: null, database: "shop_development", file: ".env", host: "db", key: "DATABASE_URL" },
        { branch: null, database: "shop_dev_fix_tax", file: ".env", host: "db", key: "TAX_URL" },
      ]);
    }, 60_000);

    it("a worktree's own line for a container stays, also when it names the branch's database", async () => {
      const inContainer = (database: string): string => `DATABASE_URL=${uriFor(database).replace(/@[^/]+/, "@db:5432")}\n`;

      write(join(repo, ".env"), inContainer("shop_development"));
      expect((await at(repo, "init", "--yes", "--no-snapshot", "--url", uriFor("shop_development"))).code).toBe(0);
      const path = worktree();

      // Changed by hand, as the docs say, before Branchkit wrote anything there: the URL goes beside it.
      write(join(path, ".env"), inContainer(SALE));
      expect((await at(path, "new")).err).not.toContain("left alone");
      expect(read(path, ".env")).toBe(inContainer(SALE));
      expect(read(path, ".env.local")).toBe(url(SALE));
    }, 60_000);

    it("a worktree gets the parts where the app reads them, also after a branch in the primary checkout", async () => {
      write(join(repo, ".env"), parts("shop_development"));
      expect((await at(repo, "init", "--yes", "--no-snapshot")).code).toBe(0);

      // A branch there gets the variable in `.env.local`, and has its own database's name in `.env`.
      git(repo, "switch", "-q", "-c", "fix-tax");
      expect((await at(repo, "new")).code).toBe(0);
      expect(read(repo, ".env.local")).toBe(url("shop_dev_fix_tax"));
      const path = worktree();

      expect((await at(path, "new")).code).toBe(0);
      expect(read(path, ".env.local")).toBe(url(SALE));
      expect(read(path, ".env")).toBe(`DB_DATABASE=${SALE}\n${parts("shop_development", "")}`);
    }, 60_000);

    it("init takes a URL under another name, and has each worktree get it under that name", async () => {
      write(join(repo, ".env"), `${url("shop_development", "POSTGRES_URL")}${url("shop_test", "TEST_DATABASE_URL")}`);

      const { frames, saved } = await guided(key("q"), { worktree: repo });

      expect(saved).toBe(false);
      expect(frames.join("")).toMatch(/Base database +shop_development .+from POSTGRES_URL in \.env/);
      expect(frames.join("")).toMatch(/Variable +POSTGRES_URL/);

      // The same database, picked again from the list, keeps the variable that it was found in.
      const again = await guided(key("e", "return", "return"), { worktree: repo });

      expect(again.frames.findLast((frame) => frame.includes("What do you want to change?"))).toMatch(/Variable +POSTGRES_URL/);

      const found = await at(repo, "init", "--no-snapshot", "--json");

      expect(JSON.parse(found.out)).toMatchObject({ base: "shop_development", envKey: "POSTGRES_URL" });
      const path = worktree();

      expect((await at(path, "new")).code).toBe(0);
      expect(read(path, ".env")).toBe(url(SALE, "POSTGRES_URL"));
    }, 60_000);

    it("keeps the variable that somebody chose", async () => {
      write(join(repo, ".env"), url("shop_development", "POSTGRES_URL"));

      const chosen = await at(repo, "init", "--env-key", "APP_DATABASE_URL", "--no-snapshot", "--json");

      expect(JSON.parse(chosen.out)).toMatchObject({ base: "shop_development", envKey: "APP_DATABASE_URL" });

      // Until somebody chooses one, the variable goes with the database: back to the usual one for a database that has none.
      rmSync(settingsFile);
      const setup = await Setup.open({ json: false, worktree: repo, yes: false }, {});
      const found = setup.draft.base;

      expect(setup.draft.envKey).toBe("POSTGRES_URL");
      setup.take(found && { ...found, named: undefined });
      expect(setup.draft.envKey).toBe("DATABASE_URL");
      setup.take(found);
      expect(setup.draft.envKey).toBe("POSTGRES_URL");

      // One that is typed in the guided setup stays, whatever database is chosen after it.
      setup.chooseEnvKey("MY_URL");
      setup.take(found);
      expect(setup.draft.envKey).toBe("MY_URL");
    }, 60_000);

    it("finds the base under a name that no connection string belongs in, and doesn't take that name over", async () => {
      write(join(repo, ".env"), url("shop_development", "db.url"));
      const { code, out } = await at(repo, "init", "--yes", "--no-snapshot");

      expect(code).toBe(0);
      expect(out).toMatch(/^The base is shop_development, found by db\.url in \.env\n/);
      expect(JSON.parse(read(settingsFile))).toMatchObject({ injection: { key: "DATABASE_URL" }, url: uriFor("shop_development") });
    }, 60_000);

    it("says where a database is from that can't be used", async () => {
      write(join(repo, ".env"), parts("shop_typo"));
      const { code, err } = await at(repo, "init", "--yes");

      expect(code).toBe(2);
      expect(err).toMatch(/There is no database "shop_typo" on this server\.\nThe database is from DB_DATABASE in \.env$/);
      expect(existsSync(settingsFile)).toBe(false);
    }, 60_000);

    it("asks which one when the env files name several databases, and takes none by itself", async () => {
      await sql("CREATE DATABASE shop_jobs");
      write(join(repo, ".env"), `${parts("shop_development")}${url("shop_jobs", "JOBS_URL")}`);

      const several =
        /this project has several databases: shop_jobs by JOBS_URL in \.env, shop_development by DB_DATABASE in \.env\. Choose the one/;

      expect(await at(repo, "init", "--yes")).toMatchObject({ code: 2, err: expect.stringMatching(several) });
      expect(existsSync(settingsFile)).toBe(false);

      const { frames, saved } = await guided(key("return", "return", "return"), { worktree: repo }, { snapshot: false });

      expect(frames.join("")).toMatch(/shop_jobs .+, from JOBS_URL in \.env/);
      expect(saved).toBe(true);
      expect(JSON.parse(read(settingsFile))).toMatchObject({ injection: { key: "JOBS_URL" }, url: uriFor("shop_jobs") });

      // The list keeps the database of a variable that is typed before one is chosen.
      rmSync(settingsFile);
      const setup = await Setup.open({ json: false, worktree: repo, yes: false }, {});

      setup.chooseEnvKey("JOBS_URL");
      expect((await setup.named()).map(({ named }) => named?.key)).toEqual(["JOBS_URL", "DB_DATABASE"]);
    }, 60_000);
  });

  describe("in a monorepo", () => {
    beforeEach(() => {
      rmSync(join(repo, ".env"));
      write(join(repo, "apps", "web", "package.json"), "{}\n");
      git(repo, "add", "-A");
      git(repo, "-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-q", "-m", "web");
      write(join(repo, "apps", "web", ".env"), url("shop_development"));
    });

    it("finds the base in the env file of a package, and gives the package in a worktree the same file", async () => {
      // The same database, a test run's, one that is made of other variables, and none at all.
      write(join(repo, "apps", "api", ".env"), url("shop_development").replace("localhost", "127.0.0.1"));
      write(join(repo, "apps", "web", ".env.test"), url("shop_test"));
      // eslint-disable-next-line no-template-curly-in-string
      write(join(repo, "apps", "jobs", ".env"), "DATABASE_URL=postgres://${HOST}/jobs\n");
      write(join(repo, "apps", "mail", ".env"), "DATABASE_URL=file:mail.db\n");
      const path = worktree();

      expect(await at(path, "new")).toMatchObject({ code: 0, out: expect.stringContaining(`created ${SALE}`) });
      expect(read(path, "apps", "web", ".env")).toBe(url(SALE));

      const { frames, saved } = await guided(key("return"), { worktree: repo }, { snapshot: false });

      expect(frames.join("")).toMatch(/Base database +shop_development .+from apps\/(?:api|web)\/\.env/);
      expect(saved).toBe(true);
    }, 60_000);

    it("remembers a --url that the packages say something else than", async () => {
      await sql("CREATE DATABASE shop_jobs");
      const path = worktree();

      expect(await at(path, "use-base", "--url", uriFor("shop_typo"))).toMatchObject({ code: 1 });
      expect(await at(path, "new", "--url", uriFor("shop_development"))).toMatchObject({ code: 0 });
      // The package has the same one.
      expect(existsSync(settingsFile)).toBe(false);
      expect(await at(path, "new", "--url", uriFor("shop_jobs"))).toMatchObject({ code: 0 });
      expect(JSON.parse(read(settingsFile))).toMatchObject({ url: uriFor("shop_jobs") });
    }, 60_000);

    it("asks which one when packages have different databases, and takes none by itself", async () => {
      await sql("CREATE DATABASE shop_jobs");
      write(join(repo, "apps", "jobs", ".env"), url("shop_jobs"));
      const path = worktree();

      const several =
        /this project has several databases: shop_jobs in apps\/jobs\/\.env, shop_development in apps\/web\/\.env\. Choose the one/;

      for (const command of [["new"], ["init", "--yes"]]) {
        expect(await at(path, ...command)).toMatchObject({ code: 2, err: expect.stringMatching(several) });
      }

      expect(existsSync(settingsFile)).toBe(false);

      const back = await guided(key("return", "escape", "q"), { worktree: repo });

      expect(back.saved).toBe(false);
      expect(back.frames.join("")).toContain("The env files of this project name several.");

      const { saved } = await guided(key("return", "down", "return", "return"), { worktree: repo }, { snapshot: false });

      expect(saved).toBe(true);
      expect(JSON.parse(read(settingsFile))).toMatchObject({ url: uriFor("shop_development") });
    }, 60_000);
  });
});
