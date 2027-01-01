import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { defaultNamingForBase } from "@branchkit/core/worktree-naming";
import { describe, expect, it } from "vitest";

import {
  connectionsIn,
  databaseOf,
  detectEnvFile,
  envFiles,
  envFor,
  envSpotProblem,
  type Family,
  familyOf,
  findBeside,
  isLeftover,
  type LookedAt,
  lookForEnvFiles,
  readEnvValue,
  redirected,
  redirectEnvFiles,
  removeLeftover,
} from "./env-refs";
import { injectionFor } from "./settings";

const ANY_FILE = injectionFor(null, "DATABASE_URL");
const BASE = "postgres://me:pw@localhost:5432/shop";
const BRANCH = "shop_dev_feature";
const family = familyOf(BASE, defaultNamingForBase("shop"));

const of = (key: string, value: string, siblings: Record<string, string> = {}): string | null =>
  databaseOf(key, value, new Map(Object.entries({ ...siblings, [key]: value })), family);

function checkout(files: Record<string, string>, ...tracked: string[]): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "branchkit-refs-")));

  execFileSync("git", ["init", "-q", root]);

  for (const [file, text] of Object.entries({ ".gitignore": ".env*\n", ...files })) {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(join(root, file), text);
  }

  if (tracked.length > 0) {
    execFileSync("git", ["-C", root, "add", "-f", ...tracked]);
  }

  return root;
}

const read = (root: string, file: string): string => readFileSync(join(root, file), "utf8");

/** `opts` with the env files that both checkouts have now. */
const looked = async <T extends { family: Family; mainWorktreeRoot: string }>(
  root: string,
  opts: T
): Promise<T & { family: LookedAt }> => ({
  ...opts,
  family: { ...opts.family, files: await lookForEnvFiles(root, opts.mainWorktreeRoot) },
});

type Unlooked<T> = Omit<T, "family"> & { family: Family };

const redirectWith = async (opts: Unlooked<Parameters<typeof redirectEnvFiles>[0]>) =>
  redirectEnvFiles(await looked(opts.worktreePath, opts));

const envWith = async (opts: Unlooked<Parameters<typeof envFor>[0]>) => envFor(await looked(opts.worktreePath, opts));

const redirect = (worktreePath: string, mainWorktreeRoot = worktreePath, injection = ANY_FILE) =>
  redirectWith({ database: BRANCH, family, injection, mainWorktreeRoot, worktreePath });

describe("which settings lead to the project", () => {
  it.each([
    ["ANY_NAME", BASE],
    ["DIRECT_URL", "postgresql://other:x%40y@127.0.0.1/shop?schema=public"],
    ["SPRING_DATASOURCE_URL", "jdbc:postgresql://localhost:5432/shop"],
    ["SQLALCHEMY_URL", "postgresql+asyncpg://me@[::1]:5432/shop"],
    ["OLD_BRANCH", "postgres://localhost:5432/shop_dev_other"],
    ["PGDATABASE", "shop"],
    ["DB_NAME", "shop"],
    ["APP_DB_NAME", "shop"],
    ["DB_DATABASE", "shop"],
    ["LIBPQ_DSN", "host=localhost port=5432 dbname=shop user=me password=pw"],
    ["GORM_DSN", String.raw`user=me password='p w\'s' dbname=shop TimeZone=Europe/Amsterdam`],
    ["PSQL_DSN", "hostaddr=127.0.0.1 port='' dbname = 'shop_dev_other'"],
    ["NAMED_DSN", "host=db.example.com hostaddr=127.0.0.1 dbname=shop"],
    ["QUOTE_DSN", "host=localhost dbname=shop password=ab'cd"],
    ["ESCAPED_DSN", String.raw`host=localhost dbname=shop password=a\ b`],
  ])("%s=%s does", (key, value) => {
    expect(of(key, value)).not.toBeNull();
  });

  it("finds the server at an IPv6 address, however it is written", () => {
    const at = familyOf("postgres://me@[fd00::1]:5432/shop", defaultNamingForBase("shop"));

    const settings = new Map([
      ["URL", "postgres://me@[fd00::1]:5432/shop"],
      ["PGHOST", "fd00::1"],
      ["PGDATABASE", "shop"],
    ]);

    for (const key of ["URL", "PGDATABASE"]) {
      expect(databaseOf(key, settings.get(key) as string, settings, at)).toBe("shop");
    }
  });

  it("finds the server in a folder with a percent sign in its name", () => {
    const url = "postgres://me@%2Ftmp%2F100%25/shop";

    expect(databaseOf("URL", url, new Map([["URL", url]]), familyOf(url, defaultNamingForBase("shop")))).toBe("shop");
  });

  it.each([
    ["TEST_URL", "postgres://localhost:5432/shop_test"],
    ["SNAPSHOT", "postgres://localhost:5432/shop_snapshot"],
    ["OTHER_PORT", "postgres://localhost:6543/shop"],
    ["REMOTE", "postgres://db.example.com:5432/shop"],
    ["SOCKET", "postgres://localhost/shop?host=/tmp"],
    ["TWO_SERVERS", "postgres://localhost:5432,db.example.com:5432/shop"],
    ["REDIS_URL", "redis://localhost:5432/shop"],
    ["PRISMA_DEV", "prisma+postgres://localhost:5432/shop"],
    ["APP_NAME", "shop"],
    ["DB_NAME_SUFFIX", "shop"],
    ["EXPANDED", "postgres://localhost:5432/$DB_NAME"],
    ["COMPOSE_DSN", "host=db dbname=shop"],
    ["OTHER_PORT_DSN", "host=localhost port=6543 dbname=shop"],
    ["SOCKET_DSN", "host=/var/run/postgresql dbname=shop"],
    ["TWO_SERVERS_DSN", "host=localhost,db.example.com dbname=shop"],
    ["OTHER_DSN", "host=localhost dbname=analytics"],
    ["NO_NAME_DSN", "host=localhost user=shop"],
    ["EMPTY_NAME_DSN", "host=localhost dbname=''"],
    ["ADO_DSN", "Host=localhost;Database=shop"],
    ["HALF_DSN", "dbname=shop and more"],
    ["OPEN_DSN", "host=localhost dbname='shop"],
    ["SERVICE_DSN", "service=shop dbname=shop"],
    ["TUNNEL_DSN", "host=localhost hostaddr=10.0.0.5 dbname=shop"],
    ["TWO_PORTS_DSN", "host=localhost port=5432,5433 dbname=shop"],
    ["VARIABLE_PORT_DSN", "host=localhost port=$REPLICA_PORT dbname=shop"],
  ])("%s=%s does not", (key, value) => {
    expect(of(key, value)).toBeNull();
  });

  it("a database name counts only while the host and port beside it are the project's", () => {
    expect(of("DB_NAME", "shop", { DB_HOST: "localhost", DB_PORT: "5432" })).toBe("shop");
    expect(of("DB_NAME", "shop", { DB_HOST: "db.example.com" })).toBeNull();
    expect(of("DB_NAME", "shop", { DB_PORT: "6543" })).toBeNull();
    expect(of("app_db_name", "shop", { APP_DB_HOST: "db.example.com", DB_HOST: "localhost" })).toBeNull();
    expect(of("DB_NAME", "shop", { CACHE_DB_HOST: "elsewhere", DB_HOST_SUFFIX: ".example.com" })).toBe("shop");
  });

  it("a connection string of keywords takes what it leaves out from the variables beside it, as libpq does", () => {
    expect(of("LIBPQ_DSN", "dbname=shop user=me", { PGHOST: "127.0.0.1", PGPORT: "5432" })).toBe("shop");
    expect(of("LIBPQ_DSN", "dbname=shop user=me", { PGHOST: "db.example.com" })).toBeNull();
    expect(of("LIBPQ_DSN", "dbname=shop user=me", { PGPORT: "6543" })).toBeNull();
    expect(of("LIBPQ_DSN", "host=localhost dbname=shop", { PGHOSTADDR: "10.0.0.5" })).toBeNull();
    expect(of("LIBPQ_DSN", "host=localhost port=5432 dbname=shop", { PGHOST: "db.example.com", PGPORT: "6543" })).toBe("shop");

    const elsewhere = familyOf("postgres://localhost:5433/shop", defaultNamingForBase("shop"));
    const beside = new Map([["PGPORT", "5433"]]);

    expect(databaseOf("LIBPQ_DSN", "dbname=shop", beside, elsewhere)).toBe("shop");
    expect(databaseOf("LIBPQ_DSN", "dbname=shop", new Map(), elsewhere)).toBeNull();
    // An empty one is 5432: libpq asks no variable for what the string has.
    expect(databaseOf("LIBPQ_DSN", "port='' dbname=shop", beside, elsewhere)).toBeNull();
    expect(of("LIBPQ_DSN", "hostaddr='' host=localhost dbname=shop", { PGHOSTADDR: "10.0.0.5" })).toBe("shop");
  });

  it("changes only the database, keeping credentials and parameters", () => {
    expect(redirected("jdbc:postgresql://u:p$&@localhost:5432/shop?ssl=false#x", "b")).toBe(
      "jdbc:postgresql://u:p$&@localhost:5432/b?ssl=false#x"
    );

    expect(redirected("shop", "b")).toBe("b");
    expect(redirected("host=localhost dbname=shop user=me", "b")).toBe("host=localhost dbname=b user=me");
    // Of two the last one counts, and it keeps its quotes.
    expect(redirected("dbname=old dbname = 'shop' sslmode=disable", "b")).toBe("dbname=old dbname = 'b' sslmode=disable");
  });

  it("reads a name that is no valid URL text as it stands, and passes over a folder it can't open", async () => {
    expect(of("DATABASE_URL", "postgres://localhost:5432/shop%")).toBeNull();
    const root = checkout({ "a/.env": "", "b/.env": "" });

    chmodSync(join(root, "a"), 0);

    try {
      expect(await envFiles(root)).toEqual(["b/.env"]);
    } finally {
      chmodSync(join(root, "a"), 0o755);
    }
  });

  it("finds env files in packages, not templates, dependencies or checkouts inside this one", async () => {
    const files = ["apps/web/.env", ".env", ".env.default", "app.env", ".envrc", "nested/.env", ".environment", "a/b/c/d/.env"];
    const passedOver = [".env.example", "node_modules/x/.env", ".next/standalone/.env", "a/b/c/d/e/.env"];
    const root = checkout(Object.fromEntries([...files, ...passedOver].map((file) => [file, ""])));

    writeFileSync(join(root, "nested", ".git"), "gitdir: elsewhere\n");
    expect(await envFiles(root)).toEqual([".env", ".envrc", "apps/web/.env", "a/b/c/d/.env"]);
  });

  it("passes over a file that it may not read", () => {
    const root = checkout({ ".env": `URL=${BASE}\n` });

    chmodSync(join(root, ".env"), 0);
    expect(readEnvValue(join(root, ".env"), "URL")).toBeNull();
  });

  it("reads regular files only, and links to one: a named pipe would never end", async () => {
    const root = checkout({ ".env": `URL=${BASE}\n`, "folder/x": "" });

    execFileSync("mkfifo", [join(root, ".env.staging"), join(root, ".env.local")]);
    const links = { ".env.a": ".env", ".env.b": ".env.staging", ".env.c": "folder", ".env.d": "missing", ".env.e": ".env.e" };

    for (const [name, target] of Object.entries(links)) {
      symlinkSync(target, join(root, name));
    }

    expect(await envFiles(root)).toEqual([".env", ".env.a"]);
    expect(readEnvValue(join(root, ".env.local"), "URL")).toBeNull();
    expect(envSpotProblem(root, ".env.local")).toBe(".env.local is not a regular file");
  });
});

it("finds a setting in the file of the setup, else in another one beside it", async () => {
  const spot = { file: ".env.local", key: "URL" };

  const inFile = async (files: Record<string, string>): Promise<string | undefined> => {
    const root = checkout(files);

    return findBeside(root, spot, { ...family, files: await lookForEnvFiles(root) }, () => true)?.file;
  };

  const text = `URL=${BASE}\n`;

  expect(await inFile({ ".env": text, ".env.local": text })).toBe(".env.local");
  expect(await inFile({ ".env": text, ".env.local": "URL=1\n" })).toBe(".env");
  expect(await inFile({ ".env": `DIRECT_URL=${BASE}\n`, "apps/web/.env.local": text })).toBeUndefined();
});

describe("the connections that env files have in full", () => {
  /** What the env files of one folder give. */
  function inFiles(files: Record<string, string>): ReturnType<typeof connectionsIn> {
    const root = mkdtempSync(join(tmpdir(), "branchkit-found-"));

    for (const [file, text] of Object.entries(files)) {
      writeFileSync(join(root, file), text);
    }

    return connectionsIn(root, Object.keys(files));
  }

  const found = (...lines: string[]): Array<[key: string, url: string]> =>
    inFiles({ ".env": lines.join("\n") }).map(({ key, url }) => [key, url]);

  it("takes a Postgres URL under any name, as the file has it, and not one for tests or for another program", () => {
    expect(
      inFiles({
        ".env": [
          'POSTGRES_URL="postgresql://me:pw@localhost:5433/shop?sslmode=disable" # the app',
          "export DIRECT_URL=postgres://localhost/shop",
          "TEST_DATABASE_URL=postgres://localhost/shop_test",
          "JDBC_URL=jdbc:postgresql://localhost/shop",
          "REDIS_URL=redis://localhost:6379/0",
          // Another variable, or a parameter, decides where these lead.
          // eslint-disable-next-line no-template-curly-in-string
          "APP_URL=postgres://${DB_HOST}/shop",
          "SHELL_URL=postgres://$DB_USER:$DB_PASSWORD@localhost/shop",
          "SOCKET_URL=postgres://localhost/shop?host=/var/run/postgresql",
        ].join("\n"),
      })
    ).toEqual([
      { file: ".env", isUrl: true, key: "POSTGRES_URL", url: "postgresql://me:pw@localhost:5433/shop?sslmode=disable" },
      { file: ".env", isUrl: true, key: "DIRECT_URL", url: "postgres://localhost/shop" },
    ]);
  });

  it("puts separate parts together, with what a part that is left out means to Postgres", () => {
    expect(inFiles({ ".env": "DB_HOST=127.0.0.1\nDB_PORT=5433\nDB_DATABASE=shop\nDB_USERNAME=me\nDB_PASSWORD='p@ss/word'\n" })).toEqual([
      { file: ".env", isUrl: false, key: "DB_DATABASE", url: "postgres://me:p%40ss%2Fword@127.0.0.1:5433/shop" },
    ]);

    expect(found("PGDATABASE=shop", "PGUSER=me", "PGPASSWORD=")).toEqual([["PGDATABASE", "postgres://me@localhost:5432/shop"]]);
    expect(found("POSTGRES_DB=shop", "POSTGRES_HOST=::1")).toEqual([["POSTGRES_DB", "postgres://[::1]:5432/shop"]]);
    expect(found("DATABASE_NAME=shop", "DATABASE_HOST=[::1]")).toEqual([["DATABASE_NAME", "postgres://[::1]:5432/shop"]]);
    expect(found("DB_NAME=shop", "DB_USER=me", "DB_PASS=pw")).toEqual([["DB_NAME", "postgres://me:pw@localhost:5432/shop"]]);
  });

  it("takes a connection string of keywords under any name, as the URL that says the same", () => {
    const dsn = String.raw`POSTGRES_DSN="host=db.internal port=5433 user=me password='p@ss w\'d' dbname=shop sslmode=verify-ca sslrootcert=/certs/ca.crt"`;
    const url = "postgres://me:p%40ss%20w'd@db.internal:5433/shop?sslmode=verify-ca&sslrootcert=%2Fcerts%2Fca.crt";

    expect(inFiles({ ".env": `${dsn} # the app\n` })).toEqual([{ file: ".env", isUrl: false, key: "POSTGRES_DSN", url }]);

    expect(found("DSN=dbname=shop user=")).toEqual([["DSN", "postgres://localhost:5432/shop"]]);
    expect(found("DSN=hostaddr=::1 user=me dbname=shop")).toEqual([["DSN", "postgres://me@[::1]:5432/shop"]]);
    // The address is where it connects, and the host then only a name.
    expect(found("DSN=host=db.example.com hostaddr=127.0.0.1 dbname=shop")).toEqual([["DSN", "postgres://127.0.0.1:5432/shop"]]);

    // What it leaves out is in the variables beside it.
    expect(found("DSN=dbname=shop", "PGHOST=127.0.0.1", "PGPORT=5433", "PGUSER=me", "PGPASSWORD=pw")).toEqual([
      ["DSN", "postgres://me:pw@127.0.0.1:5433/shop"],
    ]);

    expect(found("DSN=host=localhost dbname=shop", "PGHOSTADDR=10.0.0.5")).toEqual([["DSN", "postgres://10.0.0.5:5432/shop"]]);
    // Not for what it has itself, also when that is empty.
    expect(found("DSN=host=localhost port='' dbname=shop", "PGPORT=5433")).toEqual([["DSN", "postgres://localhost:5432/shop"]]);
    // One keyword is no name, also in a variable for a name.
    expect(found("DB_NAME=dbname=shop", "DB_HOST=127.0.0.1")).toEqual([["DB_NAME", "postgres://localhost:5432/shop"]]);
    expect(found("DSN=dbname=shop", "PGHOST=$DB_HOST")).toEqual([]);
    // What no URL says, what another variable decides, and one for tests.
    expect(found("DSN=host=/var/run/postgresql dbname=shop")).toEqual([]);
    expect(found("DSN=host=localhost,db.example.com dbname=shop")).toEqual([]);
    expect(found("DSN=password=secret dbname=shop")).toEqual([]);
    expect(found("DSN=port=$DB_PORT dbname=shop")).toEqual([]);
    expect(found("TEST_DSN=dbname=shop_test")).toEqual([]);
    expect(found("DSN=host=localhost user=me")).toEqual([]);
    expect(found("DSN=host=localhost dbname=''")).toEqual([]);
  });

  it("gives each database the parts that start as its own name does, and no other", () => {
    expect(found("API_DB_NAME=api", "API_DB_PORT=5433", "JOBS_DB_NAME=jobs", "DB_HOST=elsewhere")).toEqual([
      ["API_DB_NAME", "postgres://localhost:5433/api"],
      ["JOBS_DB_NAME", "postgres://localhost:5432/jobs"],
    ]);

    expect(found("POSTGRES_DB_NAME=shop", "POSTGRES_DB_HOST=127.0.0.1", "POSTGRES_DB_PORT=5433", "POSTGRES_DB_USER=me")).toEqual([
      ["POSTGRES_DB_NAME", "postgres://me@127.0.0.1:5433/shop"],
    ]);

    // The app's settings beside those of the container that runs its database.
    const container = ["POSTGRES_USER=postgres", "POSTGRES_PASSWORD=pw", "POSTGRES_PORT=5432"];

    expect(found("DB_HOST=127.0.0.1", "DB_PORT=5433", "DB_DATABASE=shop", "DB_USERNAME=app", ...container)).toEqual([
      ["DB_DATABASE", "postgres://app@127.0.0.1:5433/shop"],
    ]);
  });

  it("takes no parts of another kind of database, of a test run, or that a URL can't say", () => {
    expect(found("DB_CONNECTION=mysql", "DB_DATABASE=shop", "DB_PORT=3306")).toEqual([]);
    expect(found("DB_TYPE=mysql", "DB_NAME=shop")).toEqual([]);
    expect(found("DATABASE_CLIENT=mysql", "DATABASE_NAME=shop", "DATABASE_PORT=3306")).toEqual([]);
    expect(found("MONGO_DB_NAME=docs", "MONGO_INITDB_DATABASE=docs", "INFLUXDB_DATABASE=metrics")).toEqual([]);
    expect(found("DB_CONNECTION=pgsql", "DB_DATABASE=shop")).toEqual([["DB_DATABASE", "postgres://localhost:5432/shop"]]);
    expect(found("DATABASE_ENGINE=django.db.backends.postgresql", "DATABASE_NAME=shop")).toHaveLength(1);
    expect(found("DB_DATABASE=database/shop.sqlite")).toEqual([]);
    expect(found("TEST_DB_NAME=shop_test")).toEqual([]);
    expect(found("DB_NAME=shop", "DB_HOST=/var/run/postgresql")).toEqual([]);
    expect(found("DB_NAME=shop", "DB_PORT=tcp://db:5432")).toEqual([]);
    expect(found("PGDATABASE=shop", "PGPASSWORD=secret")).toEqual([]);
    // Another variable decides these.
    // eslint-disable-next-line no-template-curly-in-string
    expect(found("DB_NAME=${APP}_dev")).toEqual([]);
    expect(found("DB_NAME=$APP")).toEqual([]);
    // eslint-disable-next-line no-template-curly-in-string
    expect(found("DB_NAME=shop", "DB_HOST=${REMOTE_HOST}")).toEqual([]);
    expect(found("DB_NAME=shop", "DB_USER=$USER")).toEqual([]);
  });

  it("reads the files as a loader does: the last line and the last file win, and a file for another mode is not read", () => {
    expect(found("POSTGRES_URL=postgres://localhost/old", "POSTGRES_URL=postgres://localhost/new")).toEqual([
      ["POSTGRES_URL", "postgres://localhost/new"],
    ]);

    expect(
      inFiles({
        ".env": "DB_HOST=127.0.0.1\nDB_PORT=5432\nDB_DATABASE=shop\nDB_USERNAME=app\n",
        ".env.local": "DB_PORT=5433\nDB_PASSWORD=mine\n",
        ".env.testing": "DB_DATABASE=shop_testing\n",
      })
    ).toEqual([{ file: ".env", isUrl: false, key: "DB_DATABASE", url: "postgres://app:mine@127.0.0.1:5433/shop" }]);

    expect(inFiles({ ".env.local": "DB_DATABASE=shop_mine\n", ".env": "DB_DATABASE=shop\n" })).toEqual([
      { file: ".env.local", isUrl: false, key: "DB_DATABASE", url: "postgres://localhost:5432/shop_mine" },
    ]);
  });

  it("names a URL before the parts beside it", () => {
    expect(found("DB_DATABASE=shop", "DB_URL=postgres://localhost/shop")).toEqual([
      ["DB_URL", "postgres://localhost/shop"],
      ["DB_DATABASE", "postgres://localhost:5432/shop"],
    ]);
  });
});

describe("redirecting a worktree's env files", () => {
  it("overrides what it can't write in the file the setup names, in the format saved for it", async () => {
    const root = checkout({ ".env": `URL=${BASE}\n` }, ".env");
    const injection = { key: "DATABASE_URL", mode: "file" as const };
    const there = { database: BRANCH, family, mainWorktreeRoot: root, worktreePath: root };
    const url = BASE.replace(/shop$/, BRANCH);

    await redirectWith({ ...there, injection: { ...injection, targetFile: ".env.mine" } });
    expect(read(root, ".env.mine")).toContain(url);
    await redirectWith({ ...there, injection: { ...injection, format: "shell", targetFile: ".envrc" } });
    expect(read(root, ".envrc")).toMatch(/^export URL=/);
    expect(read(root, ".env")).toBe(`URL=${BASE}\n`);
  });

  it("keeps quotes, comments, CRLF and other lines, and is idempotent", async () => {
    const text = (database: string): string => {
      const url = BASE.replace(/shop$/, database);

      return `# A=${BASE}\r\nexport A='${url}' # note\r\nB=${url} # "B"\r\nC=1\r\nD=${BASE.replace(/shop$/, BRANCH)}\r\n`;
    };

    const root = checkout({ ".env": text("shop") });

    expect((await redirect(root)).changed).toEqual([{ file: ".env", keys: ["A", "B"] }]);
    expect(read(root, ".env")).toBe(text(BRANCH));
    expect(await redirect(root)).toEqual({ changed: [], left: [] });
  });

  it("changes the name in a connection string of keywords, where it is", async () => {
    const text = (database: string): string =>
      `LIBPQ_DSN="host=localhost dbname=${database} user=me" # psql\nGORM_DSN=user=me dbname='${database}' TimeZone=UTC\nREMOTE_DSN=host=db.example.com dbname=shop\n`;

    const root = checkout({ ".env": text("shop") });

    expect((await redirect(root)).changed).toEqual([{ file: ".env", keys: ["LIBPQ_DSN", "GORM_DSN"] }]);
    expect(read(root, ".env")).toBe(text(BRANCH));
    expect(await redirect(root)).toEqual({ changed: [], left: [] });
  });

  it("leaves a setting for a container's host, and says which still lead to another database", async () => {
    const lines = [
      "COMPOSE_URL=postgres://me:pw@db:5432/shop",
      "COMPOSE_DSN=host=postgres port=5433 dbname=shop",
      "DB_CONNECTION=pgsql",
      "DB_HOST=pgsql",
      "DB_PORT=5432",
      "DB_DATABASE=shop",
      "MAC_URL=postgres://me@host.docker.internal/shop",
      // Not a name of another kind of database: its variable says so, the kind beside it, or its port.
      "MYSQL_DB_HOST=mysql",
      "MYSQL_DB_NAME=shop",
      "LEGACY_DB_CONNECTION=mysql",
      "LEGACY_DB_HOST=legacy",
      "LEGACY_DB_DATABASE=shop",
      "OLD_DB_HOST=old",
      "OLD_DB_PORT=3306",
      "OLD_DB_NAME=shop",
      // Nor these: a server with a name of its own, another port here, another database, one for tests, and the database it uses.
      "REMOTE_URL=postgres://db.example.com/shop",
      "OTHER_PORT_URL=postgres://localhost:6543/shop",
      "API_DB_PORT=6543",
      "API_DB_NAME=shop",
      "ANALYTICS_URL=postgres://db:5432/analytics",
      "TEST_DATABASE_URL=postgres://db:5432/shop",
      `BRANCH_URL=postgres://db:5432/${BRANCH}`,
    ];

    const text = `${lines.join("\n")}\n`;
    const root = checkout({ ".env": text, ".env.test": "COMPOSE_URL=postgres://db:5432/shop\n" });

    const left = (key: string, host: string) => ({
      file: ".env",
      host,
      key,
      overriddenIn: null,
      reason: `it leads to shop on the host "${host}"`,
    });

    expect(await redirect(root)).toEqual({
      changed: [],
      left: [
        left("COMPOSE_URL", "db"),
        left("COMPOSE_DSN", "postgres"),
        left("DB_DATABASE", "pgsql"),
        left("MAC_URL", "host.docker.internal"),
      ],
    });

    expect(read(root, ".env")).toBe(text);

    // On the base, the first four name the database that it uses.
    expect(
      (await redirectWith({ database: "shop", family, injection: ANY_FILE, mainWorktreeRoot: root, worktreePath: root })).left
    ).toEqual([{ ...left("BRANCH_URL", "db"), reason: `it leads to ${BRANCH} on the host "db"` }]);
  });

  it("writes one that only the primary checkout has with the quotes of its line, and a shell's file with its own", async () => {
    const main = checkout({
      ".env": `LIBPQ_DSN="host=localhost dbname=shop user=me"\nOPEN_DSN=dbname=shop user=me\nNAME_DSN='dbname=shop'\n`,
    });

    const [root, shell] = [checkout({}), checkout({ ".gitignore": ".envrc\n" })];
    const dsn = `host=localhost dbname=${BRANCH} user=me`;

    // In the same file, where the app reads it.
    await redirect(root, main);
    expect(read(root, ".env")).toBe(`LIBPQ_DSN="${dsn}"\nOPEN_DSN=dbname=${BRANCH} user=me\nNAME_DSN=dbname=${BRANCH}\n`);

    await redirect(shell, main, injectionFor(".envrc", "DATABASE_URL"));

    expect(read(shell, ".envrc")).toBe(
      `export LIBPQ_DSN='${dsn}'\nexport OPEN_DSN='dbname=${BRANCH} user=me'\nexport NAME_DSN=dbname=${BRANCH}\n`
    );
  });

  it("takes along the variable that a connection string of keywords uses, above it", async () => {
    const dsn = (database: string): string => `DSN="host=localhost dbname=${database} user=\${DB_USER}"\n`;
    const main = checkout({ ".env": `${dsn("shop")}DB_USER=$ME\nME=me\nOTHER=1\n` });
    const root = checkout({});

    await redirect(root, main);
    expect(read(root, ".env")).toBe(`DB_USER=$ME\nME=me\n${dsn(BRANCH)}`);
  });

  it("takes no parts along with a connection string of keywords, whatever its variable is called", async () => {
    const main = checkout({ ".env": 'DB_HOST=localhost\nDB_PASSWORD=pw\nDB_NAME="host=localhost dbname=shop"\n' });
    const root = checkout({});

    await redirect(root, main);
    expect(read(root, ".env")).toBe(`DB_NAME="host=localhost dbname=${BRANCH}"\n`);
  });

  it("overrides in the package what only the primary checkout has a file for, unless the worktree sets that itself", async () => {
    const main = checkout({ "apps/api/.env": `URL=${BASE}\n`, "apps/web/.env": `URL=${BASE}\n`, "gone/.env": `URL=${BASE}\n` });
    const own = "URL=postgres://localhost:5432/analytics\n";
    const root = checkout({ "apps/api/index.js": "", "apps/web/.env": own, ".env": "URL=1\n" });

    expect(await redirect(root, main)).toEqual({ changed: [{ file: "apps/api/.env", keys: ["URL"] }], left: [] });
    expect(await envFiles(root)).toEqual([".env", "apps/api/.env", "apps/web/.env"]);
    expect(read(root, "apps/web/.env")).toBe(own);
  });

  it("writes the host, port and login beside a database's name that only the primary checkout has, in the same file", async () => {
    const parts = "DB_CONNECTION=pgsql\nDB_HOST=localhost\nDB_PORT=5432 # ours\nDB_USERNAME=me\nDB_PASSWORD=\n";
    const main = checkout({ ".env": `APP_NAME=Shop\n${parts}DB_DATABASE=shop\nREDIS_HOST=cache\nURL=${BASE}\n` });
    const root = checkout({ ".env.local": "DB_HOST=127.0.0.1\n" });

    expect(await redirect(root, main)).toEqual({
      changed: [
        { file: ".env", keys: ["DB_DATABASE", "DB_CONNECTION", "DB_PORT", "DB_USERNAME", "DB_PASSWORD"] },
        { file: ".env.local", keys: ["URL"] },
      ],
      left: [],
    });

    // The worktree's own host stays. A URL takes nothing along, as it says all of it, and goes where the setup says.
    expect(read(root, ".env")).toBe(`DB_DATABASE=${BRANCH}\nDB_CONNECTION=pgsql\nDB_PORT=5432 # ours\nDB_USERNAME=me\nDB_PASSWORD=\n`);
    expect(read(root, ".env.local")).toBe(`DB_HOST=127.0.0.1\nURL=${BASE.replace(/shop$/, BRANCH)}\n`);
    expect(await redirect(root, main)).toEqual({ changed: [], left: [] });
  });

  it("reads those settings as a loader does: a later file wins, and a later line", async () => {
    const main = checkout({
      ".env": "DB_HOST=localhost\nDB_PASSWORD=first\nDB_PASSWORD=changeme\nDB_DATABASE=shop\n",
      ".env.local": "DB_PASSWORD=real\nDB_DATABASE=shop\n",
      ".env.production": "DB_PASSWORD=live\nDB_USERNAME=admin\n",
      ".envrc": "export DB_USERNAME=$(whoami)\n",
    });

    const root = checkout({});
    const complete = `DB_DATABASE=${BRANCH}\nDB_HOST=localhost\nDB_PASSWORD=real\n`;

    await redirect(root, main);

    // Both files name the database in the primary checkout, so both do here.
    expect([read(root, ".env"), read(root, ".env.local")]).toEqual([complete, complete]);
  });

  it("keeps the quotes of a setting, and takes along the variable that it is made from", async () => {
    // eslint-disable-next-line no-template-curly-in-string
    const made = 'ME=me\r\nDB_HOST=localhost\r\nDB_USERNAME=$DB_OWNER\r\nDB_OWNER="${ME}"\r\n';
    const main = checkout({ ".env": `${made}DB_PASSWORD='p w#$x'\r\nDB_DATABASE=shop\r\nOTHER=1\r\n` });
    const root = checkout({});

    await redirect(root, main);

    expect(read(root, ".env")).toBe(
      `DB_DATABASE=${BRANCH}\nME=me\nDB_HOST=localhost\nDB_USERNAME=$DB_OWNER\nDB_OWNER="\${ME}"\nDB_PASSWORD='p w#$x'\n`
    );
  });

  it("keeps the name of the branch's database when a setting beside it is made from that name", async () => {
    // eslint-disable-next-line no-template-curly-in-string
    const login = "DB_USERNAME=${DB_DATABASE}";
    const root = checkout({});

    await redirect(root, checkout({ ".env": `DB_HOST=localhost\nDB_DATABASE=shop\n${login}\n` }));
    expect(read(root, ".env")).toBe(`DB_DATABASE=${BRANCH}\nDB_HOST=localhost\n${login}\n`);
  });

  it("takes the settings of a file with a name of its own from that file alone", async () => {
    const docker = "DB_HOST=localhost\nDB_USERNAME=docker\nDB_DATABASE=shop\n";
    const root = checkout({});

    await redirect(root, checkout({ ".env": "DB_USERNAME=me\nDB_PASSWORD=pw\n", ".env.docker": docker }));
    expect(read(root, ".env.local")).toBe(`DB_DATABASE=${BRANCH}\nDB_HOST=localhost\nDB_USERNAME=docker\n`);
  });

  it("doesn't take a file for tests or another mode for the app's settings", async () => {
    const forTests = "DB_HOST=localhost\nDB_DATABASE=shop\n";

    const main = checkout({
      ".env": "DB_HOST=localhost\nDB_DATABASE=shop\n",
      ".env.testing": "DB_HOST=localhost\nDB_DATABASE=shop\nDB_PORT=1\n",
    });

    const root = checkout({ ".env.ci": "DB_HOST=ci\n", ".env.testing": forTests }, ".env.ci", ".env.testing");

    expect(await redirect(root, main)).toEqual({ changed: [{ file: ".env", keys: ["DB_DATABASE", "DB_HOST"] }], left: [] });
    expect(read(root, ".env")).toBe(`DB_DATABASE=${BRANCH}\nDB_HOST=localhost\n`);
    expect(read(root, ".env.testing")).toBe(forTests);
  });

  it("leaves what the worktree's file sets already, also one with a name of its own", async () => {
    const main = checkout({ ".env": "DB_HOST=localhost\nDB_PORT=5432\nDB_PASSWORD=theirs\nDB_DATABASE=shop\n" });
    const root = checkout({ ".dev.vars": "DB_HOST=127.0.0.1\nDB_PASSWORD=\n", ".gitignore": ".dev.vars\n" });

    await redirect(root, main, injectionFor(".dev.vars", "DATABASE_URL"));

    expect(read(root, ".dev.vars")).toBe(`DB_HOST=127.0.0.1\nDB_PASSWORD=\nDB_DATABASE=${BRANCH}\nDB_PORT=5432\n`);
  });

  it("writes only the name to a file that git can commit, to a shell's file, and from one", async () => {
    const dotenv = { ".env": "DB_HOST=localhost\nDB_PASSWORD=secret\nDB_DATABASE=shop\n" };
    const there = { database: BRANCH, family, mainWorktreeRoot: checkout(dotenv) };
    const [open, shell, fromShell] = [checkout({ ".gitignore": "" }), checkout({ ".gitignore": ".envrc\n" }), checkout({})];

    await redirectWith({ ...there, injection: ANY_FILE, worktreePath: open });
    expect(read(open, ".env.local")).toBe(`DB_DATABASE=${BRANCH}\n`);

    await redirectWith({ ...there, injection: injectionFor(".envrc", "DATABASE_URL"), worktreePath: shell });
    expect(read(shell, ".envrc")).toBe(`export DB_DATABASE=${BRANCH}\n`);

    await redirect(fromShell, checkout({ ".envrc": "export PGHOST=localhost\nexport PGPASSWORD=$(pass db)\nexport PGDATABASE=shop\n" }));
    expect(read(fromShell, ".env.local")).toBe(`PGDATABASE=${BRANCH}\n`);
  });

  it("takes only the parts with the same start of their name, in a package too", async () => {
    const main = checkout({ "apps/api/.env": "PGHOST=localhost\nPGUSER=me\nPGDATABASE=shop\nLEGACY_DB_HOST=old\n" });
    const root = checkout({ "apps/api/index.js": "" });

    expect(await redirect(root, main)).toEqual({
      changed: [{ file: "apps/api/.env", keys: ["PGDATABASE", "PGHOST", "PGUSER"] }],
      left: [],
    });

    expect(read(root, "apps/api/.env")).toBe(`PGDATABASE=${BRANCH}\nPGHOST=localhost\nPGUSER=me\n`);
  });

  it("writes the file at the root, where the setup already said whether git ignores it", async () => {
    const main = checkout({ ".env": `URL=${BASE}\n` });
    const root = checkout({ ".gitignore": "" });

    expect(await redirect(root, main)).toEqual({ changed: [{ file: ".env.local", keys: ["URL"] }], left: [] });
  });

  it("never writes a tracked file: overrides it beside, and says so every time", async () => {
    const root = checkout({ ".env.development": `URL=${BASE}\n` }, ".env.development");
    const left = [{ file: ".env.development", key: "URL", overriddenIn: ".env.local", reason: expect.stringContaining("tracked") }];

    expect(await redirect(root)).toEqual({ changed: [{ file: ".env.local", keys: ["URL"] }], left });
    expect(read(root, ".env.development")).toBe(`URL=${BASE}\n`);
    expect(read(root, ".env.local")).toContain(`/${BRANCH}`);
    expect(await redirect(root)).toEqual({ changed: [], left });
  });

  it("writes no tracked file to override another one either", async () => {
    const root = checkout({ ".env": `URL=${BASE}\n`, "apps/web/.env": `URL=${BASE}\n`, "apps/web/.env.local": "A=1\n" }, "apps/web");

    expect((await redirect(root)).left).toEqual([expect.objectContaining({ file: "apps/web/.env", overriddenIn: null })]);
    expect(read(root, "apps/web/.env.local")).toBe("A=1\n");
  });

  it("keeps an override of the user's that names another database, and fills in an empty one", async () => {
    const own = "URL=postgres://localhost:5432/shop_test\n";
    const root = checkout({ ".env": `URL=${BASE}\nDIRECT=${BASE}\n`, ".env.local": `${own}DIRECT=\n` }, ".env");

    expect(await redirect(root)).toEqual({
      changed: [{ file: ".env.local", keys: ["DIRECT"] }],
      left: [expect.objectContaining({ key: "DIRECT", overriddenIn: ".env.local" })],
    });

    expect(read(root, ".env.local")).toBe(`${own}DIRECT=${BASE.replace(/shop$/, BRANCH)}\n`);
  });

  it("leaves alone what is known to be another database, whatever its name", async () => {
    const text = `A=${BASE}\nTOOLS=${BASE}_dev_tools\n`;
    const root = checkout({ ".env": text });
    const others = new Set(["shop_dev_tools"]);

    await redirectWith({
      database: BRANCH,
      family: { ...family, others },
      injection: ANY_FILE,
      mainWorktreeRoot: root,
      worktreePath: root,
    });

    expect(read(root, ".env")).toBe(`A=${BASE.replace(/shop$/, BRANCH)}\nTOOLS=${BASE}_dev_tools\n`);
  });

  it("never writes through a link to the primary checkout's file", async () => {
    const main = checkout({ ".env": `URL=${BASE}\n` });
    const root = checkout({});

    symlinkSync(join(main, ".env"), join(root, ".env"));

    expect((await redirect(root, main)).left).toEqual([expect.objectContaining({ file: ".env", overriddenIn: ".env.local" })]);
    expect(read(main, ".env")).toBe(`URL=${BASE}\n`);
  });

  it("changes the file that a link in the worktree leads to once, unless git tracks that", async () => {
    const linked = checkout({ ".env": `URL=${BASE}\n`, "api/index.js": "" });

    symlinkSync("../.env", join(linked, "api", ".env"));
    execFileSync("git", ["-C", linked, "add", "-f", "api/.env"]);
    expect(await redirect(linked)).toEqual({ changed: [{ file: ".env", keys: ["URL"] }], left: [] });
    expect(existsSync(join(linked, "api", ".env.local"))).toBe(false);

    const tracked = checkout({ ".env.development": `URL=${BASE}\n` }, ".env.development");

    symlinkSync(".env.development", join(tracked, ".env.local"));
    expect((await redirect(tracked)).left).toContainEqual(expect.objectContaining({ file: ".env.local", overriddenIn: null }));
    expect(read(tracked, ".env.development")).toBe(`URL=${BASE}\n`);
  });

  it("overrides in a file it could not make, once the user has put the database there", async () => {
    const main = checkout({ "apps/api/.env": `DIRECT_URL=${BASE}\n` });
    const root = checkout({ "apps/api/.env.local": `DIRECT_URL=${BASE.replace(/shop$/, BRANCH)}\n` }, "apps/api/.env.local");

    const { changed, left } = await redirectWith({
      database: BRANCH,
      family,
      injection: ANY_FILE,
      mainWorktreeRoot: main,
      worktreePath: root,
    });

    expect({ changed, left }).toEqual({ changed: [], left: [] });
  });

  it("does not create a file with a password in a package where git would pick it up", async () => {
    const root = checkout({ ".gitignore": "/.env*\n", "apps/web/.env": `URL=${BASE}\n` }, "apps/web/.env");

    expect(await redirect(root)).toEqual({ changed: [], left: [expect.objectContaining({ key: "URL", overriddenIn: null })] });
    // Nor for a setting that only the primary checkout has a file for.
    const main = checkout({ "apps/web/.env": `URL=${BASE}\n` });

    expect((await redirect(checkout({ ".gitignore": "/.env*\n", "apps/web/index.js": "" }), main)).left).toEqual([
      { file: "apps/web/.env", key: "URL", overriddenIn: null, reason: "apps/web/.env.local is not ignored by git" },
    ]);
  });

  it("leaves a test run's settings to the test run", async () => {
    const main = checkout({ ".env.test": `URL=${BASE}\n` });

    expect(await redirect(checkout({}), main)).toEqual({ changed: [], left: [] });
    expect(await redirect(checkout({ ".env.test": `URL=${BASE}\n` }, ".env.test"))).toEqual({ changed: [], left: [] });
  });
});

describe("the env file for a worktree when nobody chose one", () => {
  const url = `DATABASE_URL=${BASE}\n`;
  const detect = (root: string, main: string): string => detectEnvFile(root, main, "DATABASE_URL");

  it("is .env when the primary checkout has the variable there and nowhere else, and git ignores it", () => {
    expect(detect(checkout({}), checkout({ ".env": url }))).toBe(".env");
    expect(detect(checkout({}), checkout({ ".env": url, ".env.local": url }))).toBe(".env.local");
    expect(detect(checkout({ ".envrc": `export ${url}` }), checkout({ ".env": url }))).toBe(".envrc");
    expect(detect(checkout({ ".gitignore": "" }), checkout({ ".env": url }))).toBe(".env.local");
    expect(detect(checkout({}), checkout({ ".env": url, ".env.local": "DB_DATABASE=shop\n" }))).toBe(".env");
  });

  it("is .env too when no file has the variable, and that names a database in a setting of its own", () => {
    const parts = { ".env": "DB_HOST=localhost\nDB_DATABASE=shop\n" };

    const others =
      "DB_HOST=localhost\nAPP_NAME=shop\nTEST_DB_NAME=shop_test\nMYSQL_DATABASE=shop\nDB_NAME=$APP_NAME\nTEST_DSN=dbname=shop_test\n";

    expect(detect(checkout({}), checkout(parts))).toBe(".env");
    expect(detect(checkout({}), checkout({ ".env": 'POSTGRES_DSN="host=localhost dbname=shop"\n' }))).toBe(".env");
    expect(detect(checkout({}), checkout({ ".env": others }))).toBe(".env.local");
    expect(detect(checkout({}), checkout({ ...parts, ".env.local": "DB_DATABASE=shop\n" }))).toBe(".env.local");
    expect(detect(checkout({ ".env.local": url }), checkout(parts))).toBe(".env.local");
    // The variable in another file says where the app looks for it, whatever `.env` has.
    expect(detect(checkout({}), checkout({ ...parts, ".env.local": url }))).toBe(".env.local");
  });
});

describe("the variables for a command", () => {
  const url = BASE.replace(/shop$/, BRANCH);
  const libpq = { PGDATABASE: BRANCH, PGHOST: "localhost", PGPASSWORD: "pw", PGPORT: "5432", PGUSER: "me" };

  const envIn = (root: string, cwd = root, environment: Record<string, string> = {}, to: { command?: string; url?: string } = {}) =>
    envWith({ cwd, database: BRANCH, environment, family, key: "DATABASE_URL", mainWorktreeRoot: root, url, worktreePath: root, ...to });

  it("always sets the configured one, and what the files set", async () => {
    const dsn = (database: string): string => `host=localhost dbname=${database} user=me password=pw`;

    expect((await envIn(checkout({ ".env": `DIRECT_URL=${BASE}\nLIBPQ_DSN="${dsn("shop")}"\nOTHER=1\n` }))).env).toEqual({
      DATABASE_URL: url,
      DIRECT_URL: url,
      LIBPQ_DSN: dsn(BRANCH),
      ...libpq,
    });
  });

  it("a package's own setting decides for a command there", async () => {
    const root = checkout({ ".env": `URL=${BASE}\n`, "apps/api/.env": "URL=postgres://localhost:5432/analytics\n" });

    for (const cwd of ["apps/api", "apps/api/src/routes"]) {
      expect((await envIn(root, join(root, cwd))).env).not.toHaveProperty("URL");
    }

    for (const cwd of [".", "apps", "apps/api-client"]) {
      expect((await envIn(root, join(root, cwd))).env).toHaveProperty("URL", url);
    }
  });

  it("a package's own setting of the configured variable is left alone when it leads elsewhere, and is named", async () => {
    const root = checkout({ ".env": `DATABASE_URL=${BASE}\n`, "apps/api/.env": "DATABASE_URL=postgres://localhost:5432/analytics\n" });
    const own = { file: "apps/api/.env", key: "DATABASE_URL" };
    const api = join(root, "apps", "api");

    expect(await envIn(root, api)).toEqual({ astray: [], env: {}, kept: own, overridden: [] });
    expect(await envIn(root)).toEqual({ astray: [], env: { DATABASE_URL: url }, kept: null, overridden: [] });

    // A shell that has the base in it beats the file already.
    expect(await envIn(root, api, { DATABASE_URL: BASE })).toEqual({
      astray: [],
      env: { DATABASE_URL: url },
      kept: null,
      overridden: [own],
    });

    expect((await envIn(root, api, { DATABASE_URL: "postgres://elsewhere/x" })).env).toEqual({});
    // One that is empty there is no setting.
    expect((await envIn(checkout({ ".env": `URL=${BASE}\n` }), undefined, { URL: "" })).env).toHaveProperty("URL", url);

    // The same for one that is written as keywords, unless a variable decides where it leads.
    const keywords = (dsn: string): string => checkout({ ".env": `DATABASE_URL=${BASE}\n`, "apps/api/.env": `DATABASE_URL="${dsn}"\n` });
    const analytics = keywords("host=localhost dbname=analytics");

    expect(await envIn(analytics, join(analytics, "apps", "api"))).toEqual({ astray: [], env: {}, kept: own, overridden: [] });
    const open = keywords("host=$DB_HOST dbname=analytics");

    expect((await envIn(open, join(open, "apps", "api"))).overridden).toEqual([own]);
  });

  it("names only the configured variable, and not where a nearer file has decided", async () => {
    const elsewhere = "postgres://me:pw@localhost:5432/analytics";

    const root = checkout({
      ".env": `DATABASE_URL=${elsewhere}\n`,
      "apps/api/.env": `DATABASE_URL=${BASE}\nREPORTS_URL=${elsewhere}\n`,
    });

    expect(await envIn(root, join(root, "apps", "api"))).toEqual({
      astray: [],
      env: { DATABASE_URL: url, ...libpq },
      kept: null,
      overridden: [],
    });
  });

  it("overrides the configured variable where the env file does not say in full where it leads, and at the root", async () => {
    for (const value of [`postgres://\${PGHOST}/shop`, "postgres:///shop?host=/tmp"]) {
      const root = checkout({ "apps/api/.env": `DATABASE_URL=${value}\n` });

      expect(await envIn(root, join(root, "apps", "api"))).toMatchObject({ env: { DATABASE_URL: url }, kept: null });
    }

    expect(await envIn(checkout({ ".env": "DATABASE_URL=postgres://localhost:5432/analytics\n" }))).toMatchObject({
      env: { DATABASE_URL: url },
      overridden: [{ file: ".env", key: "DATABASE_URL" }],
    });
  });

  it("fills in credentials an env file leaves to variables, which nothing expands in a real one", async () => {
    const root = checkout({ ".env": `DIRECT_URL=postgres://\${U}:\${P}@localhost:5432/shop?sslmode=disable\n` });

    expect((await envIn(root)).env.DIRECT_URL).toBe(`postgres://me:pw@localhost:5432/${BRANCH}?sslmode=disable`);

    // In keywords too, with quotes where the value needs them.
    const dsn = (login: string, database = BRANCH): string => `host=localhost dbname=${database} ${login} sslmode=disable`;

    const keywords = checkout({
      ".env": `LIBPQ_DSN="${dsn(`user=\${U} password='\${P}'`, "shop")}"\nFIXED_DSN="${dsn("user=you", "shop")}"\n`,
    });

    const odd = { url: `postgres://me:p%20w'%5C@localhost:5432/${BRANCH}` };

    expect((await envIn(keywords)).env).toMatchObject({ FIXED_DSN: dsn("user=you"), LIBPQ_DSN: dsn("user=me password='pw'") });
    expect((await envIn(keywords, undefined, {}, odd)).env.LIBPQ_DSN).toBe(dsn(String.raw`user=me password='p w\'\\'`));

    const bare = checkout({ ".env": `LIBPQ_DSN=${dsn(`password=\${P}`, "shop")}\n` });

    expect((await envIn(bare, undefined, {}, odd)).env.LIBPQ_DSN).toBe(dsn(String.raw`password='p w\'\\'`));
    expect((await envIn(bare, undefined, {}, { url: `postgres://localhost:5432/${BRANCH}` })).env.LIBPQ_DSN).toBe(dsn("password=''"));
  });

  it("goes by the last line of a file that sets a variable twice, as loaders do", async () => {
    const files = {
      ".env": `DATABASE_URL=${BASE}?schema=old\nDATABASE_URL=${BASE}?schema=new\nAPI_DB=${BASE}\nAPI_DB=postgres://localhost:5432/other\n`,
      "api/.env": `QUEUE_DB=${BASE}\nQUEUE_DB=postgres://localhost:5432/queue\n`,
    };

    const { env } = await envIn(checkout(files));

    expect(env.DATABASE_URL).toBe(`${url}?schema=new`);
    expect(env).not.toHaveProperty("API_DB");
    expect(env).not.toHaveProperty("QUEUE_DB");
  });

  it("from the root, a name packages disagree on is left to their own files", async () => {
    const agree = checkout({ "a/.env": `URL=${BASE}\n`, "b/.env": `URL=${BASE}\n` });
    const disagree = checkout({ "a/.env": `URL=${BASE}\n`, "b/.env": "URL=postgres://localhost:5432/analytics\n" });

    expect((await envIn(agree)).env).toHaveProperty("URL", url);
    expect((await envIn(disagree)).env).not.toHaveProperty("URL");
    // Another setting of that package doesn't speak for this one, and a test run is no package.
    const other = checkout({ "a/.env": `URL=${BASE}\n`, "b/.env": `URL=postgres://localhost:5432/analytics\nDIRECT_URL=${BASE}\n` });

    expect((await envIn(other)).env).toEqual({ DATABASE_URL: url, DIRECT_URL: url });
    const tested = checkout({ "a/.env": `URL=${BASE}\n`, "a/.env.test": "URL=postgres://localhost:5432/shop_test\n" });

    expect(await envIn(tested)).toMatchObject({ env: { URL: url }, overridden: [{ file: "a/.env.test", key: "URL" }] });
  });

  it("the environment it already has wins over files, except for the configured variable", async () => {
    const root = checkout({ ".env": `DIRECT_URL=${BASE}\n` });

    const { env } = await envIn(root, root, {
      DATABASE_URL: "postgres://elsewhere/x",
      DIRECT_URL: "postgres://elsewhere/x",
      SECRET_URL: BASE,
    });

    expect(env).toEqual({ DATABASE_URL: url, SECRET_URL: url });
  });

  it("reads the nearest file first, and one that no loader has a place for last", async () => {
    const at = (database: string): string => `DIRECT_URL=postgres://localhost:5432/${database}?application_name=${database}\n`;
    const root = checkout({ ".env.custom": at("shop"), ".env.local": at("shop_dev_a"), "apps/api/.env": at("shop_dev_b") });

    expect((await envIn(root)).env.DIRECT_URL).toContain("application_name=shop_dev_a");
    expect((await envIn(root, join(root, "apps", "api"))).env.DIRECT_URL).toContain("application_name=shop_dev_b");
    expect((await envIn(checkout({ ".env.custom": at("shop") }))).env.DIRECT_URL).toContain("application_name=shop");
  });

  it("the primary checkout's files count where the worktree has none of that name", async () => {
    const main = checkout({ ".env": `DIRECT_URL=${BASE}\n`, ".env.local": `OTHER_URL=${BASE}\n` });
    const root = checkout({ ".env": "DIRECT_URL=postgres://localhost:5432/analytics\n" });

    const { env } = await envWith({
      cwd: root,
      database: BRANCH,
      environment: {},
      family,
      key: "DATABASE_URL",
      mainWorktreeRoot: main,
      url,
      worktreePath: root,
    });

    expect(env).toEqual({ DATABASE_URL: url, OTHER_URL: url });
  });

  it("the primary checkout's files count for what the worktree's of that name leaves out", async () => {
    const main = checkout({
      ".env": `DATABASE_URL=${BASE}\nDIRECT_URL=${BASE}\n`,
      "apps/jobs/.env": `DATABASE_URL=postgres://localhost:5432/jobs\nSHOP_URL=${BASE}\n`,
    });

    // As `new` writes them: with only what leads to the project.
    const root = checkout({ ".env": `DATABASE_URL=${url}\n`, "apps/jobs/.env": `SHOP_URL=${url}\n` });

    const at = {
      command: undefined,
      database: BRANCH,
      environment: {},
      family,
      key: "DATABASE_URL",
      mainWorktreeRoot: main,
      url,
      worktreePath: root,
    };

    expect((await envWith({ ...at, cwd: root })).env).toMatchObject({ DATABASE_URL: url, DIRECT_URL: url });
    const inJobs = await envWith({ ...at, cwd: join(root, "apps", "jobs") });

    expect(inJobs.kept).toEqual({ file: "apps/jobs/.env", key: "DATABASE_URL" });
    expect(inJobs.env).not.toHaveProperty("DATABASE_URL");
    expect(inJobs.env).toHaveProperty("SHOP_URL", url);
  });

  it("says which test database it overrides", async () => {
    const root = checkout({ ".env.test": `DATABASE_URL=postgres://localhost:5432/shop_test\nDIRECT_URL=${BASE}\n` });

    expect((await envIn(root)).overridden).toEqual([{ file: ".env.test", key: "DATABASE_URL" }]);
    // One of this project's own is led to the branch, as every other setting is.
    expect((await envIn(checkout({ ".env.test": `DATABASE_URL=${BASE}_dev_test\nCI_URL=1\n` }))).overridden).toEqual([]);

    const keywords = { ".env": 'LIBPQ_DSN="host=localhost dbname=shop"\n', ".env.test": 'LIBPQ_DSN="host=localhost dbname=shop_test"\n' };

    expect((await envIn(checkout(keywords))).overridden).toEqual([{ file: ".env.test", key: "LIBPQ_DSN" }]);
  });

  describe("the variables libpq goes by", () => {
    const variables = async (files: Record<string, string>, environment = {}, to = {}) =>
      Object.fromEntries(
        Object.entries((await envIn(checkout(files), undefined, environment, to)).env).filter(([key]) => key.startsWith("PG"))
      );

    it("are only what the URL says, unescaped", async () => {
      expect(await variables({})).toEqual(libpq);
      expect(await variables({}, {}, { url: `postgres:///${BRANCH}` })).toEqual({ PGDATABASE: BRANCH });

      expect(await variables({}, {}, { url: `postgres://a%40b:p%2Fw%25@[::1]:5433/${BRANCH}?sslmode=disable` })).toEqual({
        PGDATABASE: BRANCH,
        PGHOST: "::1",
        PGPASSWORD: "p/w%",
        PGPORT: "5433",
        PGSSLMODE: "disable",
        PGSSLROOTCERT: "",
        PGUSER: "a@b",
      });
    });

    it("are set beside settings that say the same, or that say in full where else they lead", async () => {
      const env = "PGHOST=127.0.0.1\nPGPORT=5432\nPGDATABASE=shop\nPGPASSWORD=\nOTHER_URL=postgres://you:pw@example.com/other\n";

      const keywords =
        "OTHER_DSN=host=example.com user=you password=pw dbname=other\nTHIRD_DSN=hostaddr=10.0.0.1 user=you password=pw dbname=other\n";

      expect(await variables({ ".env": env + keywords }, { PGDATABASE: "shop_dev_other", PGUSER: "me" })).toEqual(libpq);
    });

    it.each([
      ["the database of a test run", { ".env.test": "PGDATABASE=shop_test\n" }],
      ["another role", { ".env": "PGUSER=reader\n" }],
      ["a role that differs in its capitals", { ".env": "PGUSER=ME\n" }],
      ["the driver's URL without a role", { ".env": "OTHER_URL=postgresql+psycopg://localhost:5432/other\n" }],
      ["another server, in one package", { "apps/api/.env": "PGHOST=example.com\n" }],
      ["a URL without a role", { ".env": "OTHER_URL=postgres://localhost:5432/other\n" }],
      ["a connection string of keywords without a role", { ".env": "OTHER_DSN=host=localhost dbname=other\n" }],
      ["one without a database, on another server", { ".env": "ADMIN_DSN=host=example.com user=you password=pw\n" }],
      ["one that a service file completes", { ".env": "ADMIN_DSN=service=admin dbname=other user=you password=pw\n" }],
      ["a URL that a variable completes", { ".env": `OTHER_URL=postgresql://\${HOST}:\${PORT}/other\n` }],
    ])("are left out when they would replace %s", async (_what, files) => {
      expect(await variables(files)).toEqual({});
    });

    it("are left out when a URL counts on the default port, which this one is not", async () => {
      const files = { ".env": "OTHER_URL=postgres://me:pw@localhost/other\n" };

      expect(await variables(files)).toEqual(libpq);
      expect(await variables(files, {}, { url: `postgres://me:pw@localhost:5433/${BRANCH}` })).toEqual({});
    });

    it("are left out in a shell that has them for something else", async () => {
      for (const environment of [{ PGHOST: "example.com" }, { PGDATABASE: "other" }, { PGSERVICE: "other" }, { PGHOSTADDR: "10.0.0.1" }]) {
        expect(await variables({}, environment)).toEqual({});
      }
    });

    it("are always set for a tool that reads nothing else", async () => {
      const files = { ".env.test": "PGDATABASE=shop_test\n" };

      for (const command of ["psql", "/opt/pg/bin/pg_dump", "pgcli"]) {
        expect(await variables(files, { PGHOST: "example.com" }, { command })).toEqual(libpq);
      }

      for (const command of ["npm", "mypsql", "psql.sh", "pg_dump.sh", undefined]) {
        expect(await variables(files, {}, { command })).toEqual({});
      }
    });

    describe("when the URL says how to encrypt", () => {
      const strict = { url: `${url}?sslmode=verify-full&sslrootcert=/ca.crt&sslcert=/me.crt&sslkey=/me.key` };
      const tls = { PGSSLCERT: "/me.crt", PGSSLKEY: "/me.key", PGSSLMODE: "verify-full", PGSSLROOTCERT: "/ca.crt" };
      const said = "sslmode=verify-ca&sslrootcert=/other.crt&sslcert=/other.crt&sslkey=/other.key";

      it("say that too, beside URLs that say it themselves", async () => {
        expect(await variables({}, {}, strict)).toEqual({ ...libpq, ...tls });
        const env = `DATABASE_URL=${BASE}?${said}\nOTHER_URL=postgres://you:pw@example.com/other?${said}\n`;

        expect(await variables({ ".env": env }, {}, strict)).toEqual({ ...libpq, ...tls });
      });

      it.each([
        ["another project's URL", "OTHER_URL=postgres://you:pw@example.com:5432/other?"],
        ["one of this project", `DIRECT_URL=${BASE}?`],
      ])("are left out when %s does not say all of it", async (_what, setting) => {
        for (const params of ["", "sslmode=require", said.replace(/&sslkey=.*/, "")]) {
          expect(await variables({ ".env": `${setting}${params}\n` }, {}, strict)).toEqual({});
        }
      });

      it("go by what a connection string of keywords says about it too", async () => {
        const dsn = "LIBPQ_DSN=host=localhost dbname=shop";

        expect(await variables({ ".env": `${dsn} ${said.replaceAll("&", " ")}\n` }, {}, strict)).toEqual({ ...libpq, ...tls });
        expect(await variables({ ".env": `${dsn} sslmode=require\n` }, {}, strict)).toEqual({});
      });

      it("are left out for an app that is told only the name, unless it is about not encrypting", async () => {
        const files = { ".env": "DB_NAME=shop\nDB_HOST=localhost\nDB_PORT=5432\n" };

        expect(await variables(files, {}, strict)).toEqual({});

        expect(await variables(files, {}, { url: `${url}?sslmode=disable` })).toEqual({
          ...libpq,
          PGSSLMODE: "disable",
          PGSSLROOTCERT: "",
        });
      });

      it.each(["allow", "prefer"])("leave out %s, which some drivers take for a must, but not for a tool", async (mode) => {
        const to = { url: `${url}?sslmode=${mode}` };

        expect(await variables({}, {}, to)).toEqual(libpq);
        expect(await variables({}, {}, { ...to, command: "psql" })).toEqual({ ...libpq, PGSSLMODE: mode, PGSSLROOTCERT: "" });
      });

      it("replace what the shell says for a tool that reads nothing else, and are left out for others", async () => {
        const shell = { PGSSLMODE: "disable", PGSSLROOTCERT: "/shell.crt" };

        expect(await variables({}, shell, { ...strict, command: "psql" })).toEqual({ ...libpq, ...tls });
        expect(await variables({}, shell, strict)).toEqual({});
        // The shell decides for a URL that does not say it, as it does for Branchkit itself.
        expect(await variables({}, shell)).toEqual(libpq);
      });
    });
  });
});

describe("the line a switch of env file or variable leaves", () => {
  const URL = `postgres://me:pw@localhost:5432/${BRANCH}`;
  const old = { file: ".env.local", key: "DATABASE_URL" };
  const otherFile = { file: ".env.development.local", key: "DATABASE_URL" };
  const otherKey = { file: ".env.local", key: "DB_URL" };

  const left = (root: string, to: typeof old, main = root, from = old): Promise<boolean> =>
    looked(root, { family, from, mainWorktreeRoot: main, root, to }).then(isLeftover);

  it("is left over after a switch of file, also while the primary checkout sets the variable", async () => {
    const main = checkout({ ".env": `DATABASE_URL=${BASE}\n` });
    const worktree = checkout({ ".env.local": `DATABASE_URL=${URL}\n` });

    expect(await left(worktree, otherFile, main)).toBe(true);
    expect(await left(worktree, old, main)).toBe(false);
    writeFileSync(join(worktree, otherFile.file), `DATABASE_URL=${URL}\n`);
    expect(await left(worktree, otherFile, main)).toBe(true);
  });

  it("is not left over when the new file is the same one, spelled differently", async () => {
    const worktree = checkout({ ".env.local": `DATABASE_URL=${URL}\n` });

    symlinkSync(".env.local", join(worktree, ".env.alias"));

    expect(await left(worktree, { ...old, file: "./.env.local" })).toBe(false);
    expect(await left(worktree, { ...old, file: ".env.alias" })).toBe(false);
  });

  it("after a switch of variable, is an override while another file still sets the old one", async () => {
    const worktree = checkout({ ".env.local": `DATABASE_URL=${URL}\n` });

    writeFileSync(join(worktree, ".env"), `DIRECT_URL=${BASE}\n`);
    expect(await left(worktree, otherKey, checkout({ ".env": `DB_URL=${BASE}\n` }))).toBe(true);
    expect(await left(worktree, otherKey, checkout({ ".env": `DATABASE_URL=${BASE}\n` }))).toBe(false);
    // Whichever of the two has it, and whatever else they set.
    const main = checkout({ ".env": `DATABASE_URL=${BASE}\nDB_URL=${BASE}\n` });

    expect(await left(worktree, otherKey, main)).toBe(false);
    const both = checkout({ ".env": `DATABASE_URL=${BASE}\n`, ".env.local": `DATABASE_URL=${URL}\nDB_URL=${URL}\n` }, ".env");

    expect(await left(both, otherKey, checkout({}))).toBe(false);
  });

  it("is the user's own when it leads elsewhere, and never in a file git tracks", async () => {
    expect(await left(checkout({ ".env.local": "DATABASE_URL=postgres://localhost:5432/shop_test\n" }), otherFile)).toBe(false);
    expect(await left(checkout({ ".env.local": `OTHER=${URL}\n` }), otherFile)).toBe(false);
    expect(await left(checkout({ ".env.local": `DATABASE_URL=${URL}\n` }, ".env.local"), otherFile)).toBe(false);
  });

  it("goes only once the new place leads there, and takes nothing else along", () => {
    const text = `# mine\r\nDIRECT_URL=${URL}\r\nexport DATABASE_URL="${URL}"\r\nB=2\r\n`;
    const root = checkout({ ".env.local": text });

    expect(removeLeftover(root, old, otherFile, family)).toBe(false);
    expect(read(root, ".env.local")).toBe(text);

    writeFileSync(join(root, ".env.development.local"), `DATABASE_URL=${URL}\n`);
    expect(removeLeftover(root, old, otherFile, family)).toBe(true);
    expect(read(root, ".env.local")).toBe(`# mine\r\nDIRECT_URL=${URL}\r\nB=2\r\n`);
    expect(read(root, ".env.development.local")).toBe(`DATABASE_URL=${URL}\n`);
    expect(removeLeftover(root, old, otherFile, family)).toBe(false);
  });

  it("leaves a line of the same name that leads elsewhere, and removes a file it emptied", () => {
    const elsewhere = "DATABASE_URL=postgres://db.example.com/shop\n";
    const kept = checkout({ ".env.development.local": `DATABASE_URL=${URL}\n`, ".env.local": elsewhere });
    const emptied = checkout({ ".env.local": `\nDATABASE_URL=${URL}\n\n`, ".env.development.local": `DATABASE_URL=${URL}\n` });

    expect(removeLeftover(kept, old, otherFile, family)).toBe(false);
    expect(read(kept, ".env.local")).toBe(elsewhere);
    expect(removeLeftover(emptied, old, otherFile, family)).toBe(true);
    expect(existsSync(join(emptied, ".env.local"))).toBe(false);

    const linked = checkout({ ".env.development.local": `DATABASE_URL=${URL}\n`, "shared.env": `DATABASE_URL=${URL}\n` });

    symlinkSync("shared.env", join(linked, ".env.local"));
    expect(removeLeftover(linked, old, otherFile, family)).toBe(true);
    expect(read(linked, ".env.local")).toBe("");
  });
});

describe("envSpotProblem", () => {
  it("names a file git tracks and a folder that is not there", () => {
    const root = checkout({ "apps/web/.env": "A=1\n", "app.env": "A=1\n" }, "app.env");

    expect(envSpotProblem(root, "app.env")).toMatch(/tracked by git/);
    expect(envSpotProblem(root, "ap/web/.env")).toMatch(/folder of ap\/web\/\.env does not exist/);
    expect(envSpotProblem(root, "apps/web/.env.local")).toBeNull();
  });
});
