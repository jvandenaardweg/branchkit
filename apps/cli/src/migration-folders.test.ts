import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { fakeConnector } from "@branchkit/core/testing/fake-pg";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { type CliContext, detectMigration } from "./context";
import { migrationFolders } from "./migration-folders";

const PRISMA = "migrations/20260101000000_init/migration.sql";

describe("migrationFolders", () => {
  let repo = "";
  const git = (...args: string[]): string => execFileSync("git", ["-C", repo, ...args], { encoding: "utf8" });

  const add = (...files: string[]): void => {
    for (const file of files) {
      mkdirSync(dirname(join(repo, file)), { recursive: true });
      writeFileSync(join(repo, file), "");
    }
  };

  /** With databases that say this when they are asked for Alembic's tables. */
  let answer: () => Promise<Record<string, unknown>[]> = () => Promise.reject(new Error("no connection"));

  const folders = async (worktree = repo, named?: string) => {
    const connector = fakeConnector(async (sql) => ({ rows: sql.startsWith("SELECT version_num") ? [] : await answer() }));
    const ctx = { connector } as unknown as CliContext["ctx"];

    return migrationFolders({ ctx, mainWorktreeRoot: repo, migration: await detectMigration(repo, named) }, worktree, ["shop"]);
  };

  beforeEach(() => {
    repo = realpathSync(mkdtempSync(join(tmpdir(), "branchkit-folders-")));
    git("init", "-q");
  });

  afterEach(() => {
    rmSync(repo, { force: true, recursive: true });
  });

  it("names every folder that is not checked, whichever tool it is of, committed or not", async () => {
    add(`prisma/${PRISMA}`, "packages/shop/prisma/migrations/migration_lock.toml");
    git("add", "-A");
    add(`packages/auth/prisma/${PRISMA}`, "drizzle/meta/_journal.json", "db/meta/_journal.json");

    expect(await folders()).toEqual({
      checked: "prisma/migrations",
      unchecked: ["db", "drizzle", "packages/auth/prisma/migrations", "packages/shop/prisma/migrations"],
    });
  });

  it("has none of a repo with a single one, or with none, nor of a project on its way to Prisma 8", async () => {
    expect(await folders()).toBeNull();
    add(`prisma/${PRISMA}`);
    expect(await folders()).toEqual({ checked: "prisma/migrations", unchecked: [] });
    add("migrations/app/20260102T0900_init/migration.json");
    expect(await folders()).toEqual({ checked: "migrations/app", unchecked: [] });
  });

  it("names the other places that Alembic's settings have for migrations", async () => {
    add("api/alembic/script.py.mako", "api/alembic/versions/27594b0185f6_init.py", "api/alembic/versions/2026/680e6c078514_sale.py");
    add("api/alembic/versions/__pycache__/x.pyc");
    const config = (text: string): void => writeFileSync(join(repo, "api/alembic.ini"), text);

    config("# version_locations = %(here)s/more\nversion_locations = %(here)s/alembic/versions\n");
    expect((await folders())?.unchecked).toEqual([]);
    config("version_locations =\n  %(here)s/alembic/versions\n  %(here)s/more\nrecursive_version_locations = true\n");
    expect((await folders())?.unchecked).toEqual(["api/alembic/versions/2026", "api/more"]);

    rmSync(join(repo, "api/alembic.ini"));
    writeFileSync(join(repo, "api/pyproject.toml"), '[tool.alembic]\nversion_locations = [\n  "%(here)s/alembic/versions",\n  "more"\n]\n');
    expect((await folders())?.unchecked).toEqual(["api/more"]);
    writeFileSync(join(repo, "api/alembic/alembic.ini"), "version_locations = versions:extra\n");
    expect((await folders())?.unchecked).toEqual(["api/alembic/extra"]);
  });

  it("names those of Alembic too", async () => {
    add("api/app/alembic/script.py.mako", "api/app/alembic/env.py", "api/app/alembic/versions/27594b0185f6_init.py");
    expect(await folders()).toEqual({ checked: "api/app/alembic", unchecked: [] });
    add("jobs/alembic/script.py.mako", "jobs/alembic/versions/680e6c078514_init.py", `prisma/${PRISMA}`);
    expect(await folders()).toEqual({ checked: "prisma/migrations", unchecked: ["api/app/alembic", "jobs/alembic"] });

    answer = () => Promise.resolve([{ isDefault: true, name: "alembic_version", schema: "public", table: "alembic_version" }]);
    expect((await folders())?.unchecked).toEqual(["api/app/alembic", "jobs/alembic"]);
    // Then they are for the database of another program.
    answer = () => Promise.resolve([]);
    expect((await folders())?.unchecked).toEqual([]);
  });

  it("names every project of Django, and leaves them out beside another tool when Django never ran", async () => {
    for (const at of [".", "admin"]) {
      add(`${at}/manage.py`, `${at}/shop/migrations/0001_initial.py`);
      writeFileSync(join(repo, at, "manage.py"), "import django\n");
      writeFileSync(join(repo, at, "shop/migrations/0001_initial.py"), "class Migration:\n");
    }

    add("flask/manage.py");
    answer = () => Promise.reject(new Error("no connection"));
    expect(await folders()).toEqual({ checked: ".", unchecked: ["admin"] });
    add(`prisma/${PRISMA}`);
    expect(await folders()).toEqual({ checked: "prisma/migrations", unchecked: [".", "admin"] });
    answer = () => Promise.resolve([]);
    expect(await folders()).toEqual({ checked: "prisma/migrations", unchecked: [] });
  });

  it("knows a folder with a dot by its name alone", async () => {
    add(".db/drizzle/meta/_journal.json");
    expect(await folders()).toBeNull();
    expect(await folders(repo, ".db/drizzle")).toEqual({ checked: ".db/drizzle", unchecked: [] });
  });

  it("does not count one that is for another database than Postgres", async () => {
    const lock = (provider: string): string => `# Please do not edit this file manually\nprovider = "${provider}"\n`;
    const journal = (dialect: string): string => JSON.stringify({ dialect, entries: [], version: "7" });

    // The first one there is: it is not the one to check either.
    add("a/prisma/migrations/migration_lock.toml", `a/prisma/${PRISMA}`, "b/drizzle/meta/_journal.json");
    writeFileSync(join(repo, "a/prisma/migrations/migration_lock.toml"), lock("sqlite"));
    writeFileSync(join(repo, "b/drizzle/meta/_journal.json"), journal("mysql"));
    expect(await folders()).toBeNull();

    add(`shop/prisma/db/${PRISMA}`, "shop/prisma/db/migrations/migration_lock.toml");
    writeFileSync(join(repo, "shop/prisma/db/migrations/migration_lock.toml"), lock("postgresql"));
    expect(await folders()).toEqual({ checked: "shop/prisma/db/migrations", unchecked: [] });

    writeFileSync(join(repo, "b/drizzle/meta/_journal.json"), journal("postgresql"));
    expect(await folders()).toEqual({ checked: "shop/prisma/db/migrations", unchecked: ["b/drizzle"] });
  });

  describe("with Drizzle Kit 1.0", () => {
    const drizzle1 = (folder: string, dialect = "postgres"): void => {
      add(`${folder}/20260102000000_init/migration.sql`, `${folder}/20260102000000_init/snapshot.json`);
      writeFileSync(join(repo, folder, "20260102000000_init/snapshot.json"), JSON.stringify({ dialect }));
    };

    it.each(["drizzle", "migrations", "changes"])(
      "names the folder %s beside every other tool, and beside another one of it",
      async (name) => {
        drizzle1(`packages/b/${name}`);
        drizzle1("packages/log/cache", "sqlite");
        expect(await folders()).toEqual({ checked: `packages/b/${name}`, unchecked: [] });
        drizzle1("packages/c/db");
        expect(await folders(repo, `packages/b/${name}`)).toEqual({ checked: `packages/b/${name}`, unchecked: ["packages/c/db"] });
        expect(await folders(repo, "packages/c/db")).toEqual({ checked: "packages/c/db", unchecked: [`packages/b/${name}`] });
        rmSync(join(repo, "packages/c"), { recursive: true });

        for (const [file, checked] of [
          ["packages/a/drizzle/meta/_journal.json", "packages/a/drizzle"],
          [`packages/a/prisma/${PRISMA}`, "packages/a/prisma/migrations"],
          ["packages/a/migrations/app/20260102T0900_init/migration.json", "packages/a/migrations/app"],
        ]) {
          add(file);
          expect(await folders(repo, checked), checked).toEqual({ checked, unchecked: [`packages/b/${name}`] });
          rmSync(join(repo, "packages/a"), { recursive: true });
        }
      }
    );
  });

  it("leaves out installed packages, what git ignores, what was deleted, and other worktrees", async () => {
    add(`prisma/${PRISMA}`, `old/prisma/${PRISMA}`, `node_modules/tool/prisma/${PRISMA}`);
    writeFileSync(join(repo, ".gitignore"), "dist\nexamples/\n");
    git("add", "-f", "-A");
    git("-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-q", "-m", "init");
    git("worktree", "add", "-q", "-b", "other", join(repo, "trees", "other"));
    rmSync(join(repo, "old"), { recursive: true });
    add(`dist/prisma/${PRISMA}`, "examples/drizzle/meta/_journal.json");
    expect(await folders()).toEqual({ checked: "prisma/migrations", unchecked: [] });
  });

  it("checks the one that the project names, and still says which others there are", async () => {
    const deep = `apps/a/b/c/d/e/f/prisma/${PRISMA}`;

    add(`prisma/${PRISMA}`, `packages/auth/prisma/${PRISMA}`, "packages/log/drizzle/meta/_journal.json", deep);
    const others = (...left: string[]) => left.toSorted();
    const [auth, first, log] = ["packages/auth/prisma/migrations", "prisma/migrations", "packages/log/drizzle"];

    // The folder itself, or one that it is in.
    for (const named of [auth, "packages/auth"]) {
      expect((await folders(repo, named))?.checked).toBe(auth);
    }

    expect((await folders(repo, auth))?.unchecked).toEqual(others(dirname(dirname(deep)), first, log));
    expect((await folders(repo, log))?.checked).toBe(log);
    expect((await folders(repo, "apps/a/b/c/d/e/f/prisma/migrations"))?.checked).toBe("apps/a/b/c/d/e/f/prisma/migrations");
    expect(await folders(repo, "packages/au")).toBeNull();
    expect(await folders(repo, "nowhere/migrations")).toBeNull();

    // Prisma 8, with the Prisma 7 folder that the project comes from wherever that is.
    add("migrations/app/20260102T0900_init/migration.json");
    const prisma8 = { migrationsPath: "migrations/app", prisma7MigrationsPath: first, type: "prisma", version: 8 };

    expect(await detectMigration(repo, "migrations")).toEqual(prisma8);
    expect(await detectMigration(repo, "migrations/app")).toEqual(prisma8);
    expect(await detectMigration(repo, first)).toEqual({ migrationsPath: first, type: "prisma" });
  });

  it("goes by the one that it found where git can't say what else there is", async () => {
    add(`prisma/${PRISMA}`, "drizzle/meta/_journal.json");
    rmSync(join(repo, ".git"), { recursive: true });
    expect(await folders()).toEqual({ checked: "prisma/migrations", unchecked: [] });
  });

  it("looks in the worktree too, for one that only its branch has", async () => {
    add(`prisma/${PRISMA}`);
    git("add", "-A");
    git("-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-q", "-m", "init");
    git("worktree", "add", "-q", "-b", "other", join(repo, "trees", "other"));
    add(`trees/other/billing/${PRISMA}`);
    expect((await folders())?.unchecked).toEqual([]);
    expect((await folders(join(repo, "trees", "other")))?.unchecked).toEqual(["billing/migrations"]);
  });
});
