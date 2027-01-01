import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { RefusalError } from "@branchkit/core/errors";
import { writeFiles } from "@branchkit/core/testing/write-files";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { savedSettingsOnly } from "./checkout-settings";
import {
  assertBaseUrl,
  buildContext,
  connectionCandidates,
  connectionTargets,
  detectMigration,
  elsewhereCandidates,
  isBranchNameOf,
  migrationToolName,
  serverAddress,
} from "./context";
import { envFiles } from "./env-refs";
import { writeSettings } from "./settings";

/** Why a base URL is refused, without and with --allow-remote; null when it is not. */
const refusal = (url: string, allowRemote = false): string | null => {
  try {
    assertBaseUrl(url, allowRemote);

    return null;
  } catch (error) {
    expect(error).toBeInstanceOf(RefusalError);

    return (error as Error).message;
  }
};

const REMOTE = /^the connection string points at a remote host/;
const AMBIGUOUS = /^the connection string is ambiguous/;

describe("the base's connection string", () => {
  it.each([
    ['"postgres://localhost/app" # local', "postgres://localhost/app"],
    ["postgres://localhost/app # local", "postgres://localhost/app"],
    ["'postgres://localhost/app' ", "postgres://localhost/app"],
    ["postgres://localhost/old\nDATABASE_URL=postgres://localhost/app\r", "postgres://localhost/app"],
  ])("is read from an env file as a loader reads it: %j", async (line, url) => {
    const dir = mkdtempSync(join(tmpdir(), "branchkit-context-"));

    try {
      writeFileSync(join(dir, ".env"), `DATABASE_URL=${line}\n`);

      expect((await connectionCandidates({}, dir, savedSettingsOnly(null))).filter((candidate) => candidate.source === "dotenv")).toEqual([
        { file: ".env", source: "dotenv", url },
      ]);
    } finally {
      rmSync(dir, { recursive: true });
    }
  });

  it("is refused when no database names can be derived from it", () => {
    expect(() => assertBaseUrl("postgres://localhost/my-app", false)).toThrow(
      /^the database "my-app" can't be the base: .+ for example to my_app,/
    );

    for (const url of ["not a url", "mysql://localhost/app", "postgres://localhost", "postgres://localhost/"]) {
      expect(refusal(url)).toMatch(/^connection string must be a postgres:\/\/ URL that includes a database name/);
    }

    expect(assertBaseUrl("postgres://localhost/app?sslmode=disable", false)).toBe("app");
  });
});

describe("the databases that env files name without the variable", () => {
  it("is one for each database, the first that names it, and not one of a file for another mode or that can't be read", async () => {
    const dir = mkdtempSync(join(tmpdir(), "branchkit-context-"));

    const files = {
      ".env":
        "DB_NAME=app\nAPP_URL=postgres://127.0.0.1:5432/app\nBAD_URL=postgres://localhost:port/jobs\nODD_URL=postgres://localhost/a%zz\n",
      ".env.production": "PROD_URL=postgres://localhost/live\n",
      "apps/api/.env": "API_URL=postgres://localhost/api\n",
    };

    try {
      for (const [file, text] of Object.entries(files)) {
        mkdirSync(join(dir, file, ".."), { recursive: true });
        writeFileSync(join(dir, file), text);
      }

      expect(elsewhereCandidates(dir, await envFiles(dir))).toEqual([
        { file: ".env", named: { isUrl: true, key: "APP_URL" }, source: "dotenv", url: "postgres://127.0.0.1:5432/app" },
        { file: "apps/api/.env", named: { isUrl: true, key: "API_URL" }, source: "dotenv", url: "postgres://localhost/api" },
      ]);
    } finally {
      rmSync(dir, { recursive: true });
    }
  });
});

describe("isBranchNameOf", () => {
  it.each([
    ["shop_dev_a", "postgres://localhost/shop", true],
    ["shop", "postgres://localhost/shop", false],
    ["other_dev_a", "postgres://localhost/shop", false],
    // No names can be derived from these, so none is one of their branches.
    ["_dev_a", "postgres://localhost", false],
    ["my_app_dev_a", "postgres://localhost/my-app", false],
  ])("%s, of the base in %s: %s", (name, url, isBranch) => {
    expect(isBranchNameOf(name, url)).toBe(isBranch);
  });
});

describe("detectMigration", () => {
  const detectIn = async (...dirs: string[]) => {
    const root = mkdtempSync(join(tmpdir(), "branchkit-context-"));

    try {
      for (const dir of dirs) {
        mkdirSync(join(root, dir), { recursive: true });
      }

      return await detectMigration(root);
    } finally {
      rmSync(root, { recursive: true });
    }
  };

  const PRISMA_7 = "prisma/migrations/20260101000000_init";
  const PRISMA_8 = "migrations/app/20260102T0900_init";

  it("finds Drizzle by its journal, and nothing in a repo without either", async () => {
    const root = mkdtempSync(join(tmpdir(), "branchkit-context-"));

    try {
      mkdirSync(join(root, "db", "drizzle", "meta"), { recursive: true });
      expect(await detectMigration(root)).toEqual({ type: "none" });
      writeFileSync(join(root, "db", "drizzle", "meta", "_journal.json"), "{}");
      expect(await detectMigration(root)).toEqual({ migrationsPath: "db/drizzle", type: "drizzle" });
    } finally {
      rmSync(root, { recursive: true });
    }
  });

  it("goes by a journal that can't be read, which does not say that it is for another database", async () => {
    const root = mkdtempSync(join(tmpdir(), "branchkit-context-"));

    try {
      mkdirSync(join(root, "drizzle", "meta"), { recursive: true });
      symlinkSync("nowhere", join(root, "drizzle", "meta", "_journal.json"));
      expect(await detectMigration(root)).toEqual({ migrationsPath: "drizzle", type: "drizzle" });
    } finally {
      rmSync(root, { recursive: true });
    }
  });

  it("finds the folders of Drizzle Kit 1.0, also in one that is called as Prisma's, and none for another database", async () => {
    const root = mkdtempSync(join(tmpdir(), "branchkit-context-"));

    const add = (folder: string, dialect: string): void => {
      mkdirSync(join(root, folder, "20260101000000_init"), { recursive: true });
      writeFileSync(join(root, folder, "20260101000000_init", "migration.sql"), "");
      writeFileSync(join(root, folder, "20260101000000_init", "snapshot.json"), `{ "version": "10", "dialect": "${dialect}" }`);
    };

    try {
      // Not taken for Prisma's either.
      add("cache/migrations", "sqlite");
      expect(await detectMigration(root)).toEqual({ type: "none" });
      add("apps/web/db/migrations", "postgres");
      expect(await detectMigration(root)).toEqual({ migrationsPath: "apps/web/db/migrations", type: "drizzle" });
      add("db/changes", "postgres");
      expect(await detectMigration(root)).toEqual({ migrationsPath: "db/changes", type: "drizzle" });
      expect(await detectMigration(root, "apps/web/db/migrations")).toEqual({ migrationsPath: "apps/web/db/migrations", type: "drizzle" });
      expect(await detectMigration(root, "cache/migrations")).toEqual({ type: "none" });
    } finally {
      rmSync(root, { recursive: true });
    }
  });

  it("finds Alembic by its template, with the command that runs it, unless its config names another database", async () => {
    const root = mkdtempSync(join(tmpdir(), "branchkit-context-"));
    const config = (url: string): void => writeFileSync(join(root, "app", "alembic.ini"), `[alembic]\nsqlalchemy.url = ${url}\n`);

    try {
      mkdirSync(join(root, "app", "alembic", "versions"), { recursive: true });
      expect(await detectMigration(root)).toEqual({ type: "none" });
      writeFileSync(join(root, "app", "alembic", "script.py.mako"), "");
      expect(await detectMigration(root)).toEqual({ type: "none" });
      writeFileSync(join(root, "app", "alembic", "versions", "27594b0185f6_init.py"), "");
      const found = { command: "alembic upgrade head", migrationsPath: "app/alembic", type: "alembic" } as const;

      expect(migrationToolName(found)).toBe("Alembic");

      // Without a config, with one that is new, and with both drivers.
      for (const url of [
        null,
        "driver://user:pass@localhost/dbname",
        "postgresql+asyncpg://localhost/shop",
        "postgresql://localhost/shop",
      ]) {
        if (url !== null) {
          config(url);
        }

        expect(await detectMigration(root)).toEqual(found);
      }

      for (const folder of ["app/alembic", "app/alembic/versions"]) {
        expect(await detectMigration(root, folder)).toEqual(found);
      }

      config("sqlite:///shop.db");
      expect(await detectMigration(root)).toEqual({ type: "none" });

      // Python can name another one, and then this is a placeholder.
      writeFileSync(join(root, "app/alembic/env.py"), 'url = os.environ["DATABASE_URL"]');
      expect(await detectMigration(root)).toEqual(found);
      rmSync(join(root, "app/alembic/env.py"));

      // The same from a config higher up.
      rmSync(join(root, "app", "alembic.ini"));
      writeFileSync(join(root, "alembic.ini"), "sqlalchemy.url = sqlite:///shop.db\n");
      expect(await detectMigration(root)).toEqual({ type: "none" });
    } finally {
      rmSync(root, { recursive: true });
    }
  });

  it("finds Django by its manage.py, at the top or in a folder, and only when nothing else is there", async () => {
    const root = mkdtempSync(join(tmpdir(), "branchkit-context-"));

    try {
      execFileSync("git", ["init", "-q", root]);

      const files = (at: string) => ({
        [`${at}manage.py`]: "import django\n",
        [`${at}shop/migrations/0001_initial.py`]: "class Migration:\n",
      });

      await writeFiles(root, files("api/"));
      const found = { command: "python manage.py migrate", migrationsPath: "api", type: "django" } as const;

      expect(migrationToolName(found)).toBe("Django");
      expect(await detectMigration(root)).toEqual(found);
      expect(await detectMigration(root, "api")).toEqual(found);
      await writeFiles(root, files(""));
      expect(await detectMigration(root)).toEqual({ ...found, migrationsPath: "." });
      expect(await detectMigration(root, ".")).toEqual({ ...found, migrationsPath: "." });
      expect(await detectMigration(root, "api")).toEqual(found);

      await writeFiles(root, { "shopsite/settings.py": "ENGINE = 'django.db.backends.sqlite3'\n" });
      expect(await detectMigration(root, ".")).toEqual({ type: "none" });
      await writeFiles(root, { "api/drizzle/meta/_journal.json": "{}" });
      expect(await detectMigration(root)).toEqual({ migrationsPath: "api/drizzle", type: "drizzle" });
    } finally {
      rmSync(root, { recursive: true });
    }
  });

  it("tells Prisma 7, Prisma 8 and an upgraded project apart", async () => {
    const prisma7 = { migrationsPath: "prisma/migrations", type: "prisma" } as const;
    const prisma8 = { migrationsPath: "migrations/app", type: "prisma", version: 8 } as const;

    expect(await detectIn(PRISMA_7)).toEqual(prisma7);
    expect(await detectIn(PRISMA_8)).toEqual(prisma8);
    expect(await detectIn(PRISMA_7, PRISMA_8)).toEqual({ ...prisma8, prisma7MigrationsPath: "prisma/migrations" });

    expect([prisma7, prisma8, { migrationsPath: "drizzle", type: "drizzle" } as const].map(migrationToolName)).toEqual([
      "Prisma",
      "Prisma 8",
      "Drizzle",
    ]);
  });
});

describe("the local-only guard", () => {
  // A developer's own settings are no part of this.
  beforeEach(() => {
    vi.stubEnv("PGHOST", undefined);
    vi.stubEnv("PGPORT", undefined);
  });

  afterEach(() => vi.unstubAllEnvs());

  it.each([
    "postgres://localhost/app",
    "postgres://user:pw@LOCALHOST:5432/app",
    "postgres://127.0.0.1:5433/app",
    "postgres://[::1]:5432/app",
    "postgres://%2Fvar%2Frun%2Fpostgresql/app",
    "postgres:///app",
  ])("accepts %s", (url) => {
    expect(refusal(url)).toBeNull();
  });

  it.each([
    "postgres://db.example.com/app",
    "postgres://db.example.com,localhost/app",
    "postgres://localhost,db.example.com/app",
    "postgres://localhost/app?hostaddr=10.0.0.9",
  ])("refuses %s", (url) => {
    expect(refusal(url)).toMatch(REMOTE);
    expect(refusal(url, true)).toBeNull();
  });

  it.each(["x`touch y`", "x$(touch y)", 'x";touch y', "my-app"])(
    "suggests a command without the name %s, which a shell could run",
    (name) => {
      const message = refusal(`postgres://me:secret@db:5432/${encodeURIComponent(name)}`);

      expect(message).toContain("`branchkit init --url postgres://user:password@localhost:5432/database`");
      expect(message).not.toContain(name);
    }
  );

  it("says what to do with the name of a container", () => {
    const message = refusal("postgres://me:secret@db:5432/app");

    expect(message).toMatch(/points at "db", which looks like the name of a container.+localhost:5432\/app`\. Pass --allow-remote when/);
    expect(message).not.toContain("secret");
    expect(refusal("postgres://db/app", true)).toBeNull();
  });

  // The driver dials the host/port PARAMETER, the pg tools the URL's own authority.
  it.each([
    ["SQL to the parameter's remote host", "postgres://localhost/app?host=db.example.com"],
    ["dump/restore to the URL's remote host", "postgres://db.example.com/app?host=localhost"],
    ["two local servers on different ports", "postgres://localhost:5432/app?port=6000"],
    ["a socket for SQL but TCP for the tools", "postgres:///app?host=/var/run/postgresql"],
  ])("refuses a string its two consumers read differently: %s", (_case, url) => {
    expect(connectionTargets(url, {})?.sameServer).toBe(false);
    expect(refusal(url)).toMatch(AMBIGUOUS);
    // Nor is --allow-remote a way around it.
    expect(refusal(url, true)).toMatch(AMBIGUOUS);
  });

  it("refuses when $PGHOST or $PGPORT would redirect only the driver", () => {
    vi.stubEnv("PGHOST", "db.example.com");
    expect(refusal("postgres:///app")).toMatch(AMBIGUOUS);
    vi.stubEnv("PGHOST", undefined);
    vi.stubEnv("PGPORT", "6000");
    expect(refusal("postgres://localhost/app")).toMatch(AMBIGUOUS);
    expect(refusal("postgres://localhost:6000/app")).toBeNull();
  });

  it("says what is wrong with a % that is not written as %25", () => {
    expect(refusal("postgres://me:50%off@localhost/app")).toMatch(/can't be read .*%25$/);
    expect(refusal("postgres://me:50%25off@localhost/app")).toBeNull();
  });

  it("does not depend on the encryption settings, and has nothing to warn about", () => {
    const warn = vi.spyOn(process, "emitWarning").mockReturnValue();

    for (const params of ["sslmode=require", "sslmode=verify-ca", "sslmode=require&sslrootcert=/no/such/file"]) {
      expect(refusal(`postgres://localhost/app?${params}`)).toBeNull();
      expect(refusal(`postgres://localhost/app?${params}&host=db.example.com`)).toMatch(AMBIGUOUS);
    }

    expect(warn).not.toHaveBeenCalled();
    warn.mockRestore();
  });

  it("goes by the saved yes for the saved connection string alone", async () => {
    // No such name can exist, so nothing is contacted.
    const url = "postgres://db.invalid/app";
    const root = mkdtempSync(join(tmpdir(), "branchkit-context-"));

    const refused = async (saved: { allowRemote?: boolean; url: string }, asked?: string): Promise<boolean> => {
      writeSettings(join(root, ".git", "branchkit.json"), { ...saved, envKey: "DATABASE_URL" });
      const error = await buildContext({ url: asked, worktree: root }, () => undefined).catch((reason: Error) => reason);

      expect(error).toBeInstanceOf(Error);

      return REMOTE.test((error as Error).message);
    };

    try {
      execFileSync("git", ["init", "-q", root]);
      expect(await refused({ url })).toBe(true);
      expect(await refused({ allowRemote: true, url })).toBe(false);
      expect(await refused({ allowRemote: true, url: "postgres://localhost:1/app" }, url)).toBe(true);
    } finally {
      rmSync(root, { recursive: true });
    }
  });
});

it("serverAddress: the server as people write it, null for what is no postgres URL", () => {
  expect(serverAddress("postgres://me:pw@localhost/app")).toBe("localhost:5432");
  expect(serverAddress("not a url")).toBeNull();
});
