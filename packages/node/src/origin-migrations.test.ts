import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { DjangoMigrationAdapter } from "@branchkit/core/adapters/django";
import { DrizzleMigrationAdapter } from "@branchkit/core/adapters/drizzle";
import { NoneAdapter } from "@branchkit/core/adapters/none";
import { PrismaMigrationAdapter } from "@branchkit/core/adapters/prisma";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { promoteRequest, resolveOriginMigrations } from "./origin-migrations";
import { recordBranchDb } from "./worktree-link";

const prisma = new PrismaMigrationAdapter();
const ON_ORIGIN = ["20260101000000_init", "20260102000000_año"];
let dir: string;
let main: string;

const git = (cwd: string, ...args: string[]): string =>
  execFileSync("git", ["-C", cwd, "-c", "user.email=t@t", "-c", "user.name=t", ...args], { encoding: "utf8" });

/** Commit a Prisma migration called `name` in `repo`. */
function migrate(repo: string, name: string): void {
  mkdirSync(join(repo, "prisma/migrations", name), { recursive: true });
  writeFileSync(join(repo, "prisma/migrations", name, "migration.sql"), "SELECT 1;");
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", name);
}

beforeEach(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), "bk-origin-")));
  const origin = join(dir, "origin");

  main = join(dir, "main");
  execFileSync("git", ["init", "-q", "-b", "trunk", origin]);
  migrate(origin, "20260101000000_init");
  git(dir, "clone", "-q", origin, main);
  migrate(origin, "20260102000000_año");
  git(main, "fetch", "-q");
});

afterEach(() => {
  rmSync(dir, { force: true, recursive: true });
});

describe("resolveOriginMigrations", () => {
  it("reads the migrations of origin's default branch as last fetched, not those of the files here", async () => {
    migrate(main, "20260103000000_local");

    expect(await resolveOriginMigrations(prisma, main)).toEqual({
      defaultBranch: "origin/trunk",
      lastFetchedAt: expect.any(Number),
      mainBranch: undefined,
      migrations: ON_ORIGIN,
    });
  });

  it("reads the main branch too while the primary checkout is on a branch with a database of its own", async () => {
    git(main, "switch", "-q", "-c", "feature");
    migrate(main, "20260103000000_feature");
    // On a branch without one, its files are still what the base goes by.
    expect((await resolveOriginMigrations(prisma, main)).mainBranch).toBeUndefined();
    await recordBranchDb(main, "feature", [], "app_dev_feature");

    expect(await resolveOriginMigrations(prisma, main)).toMatchObject({
      mainBranch: { migrations: ["20260101000000_init"], name: "trunk" },
      migrations: ON_ORIGIN,
    });
  });

  it("tells apart two migrations of Django with one name, by the main branch and not by the branch that is checked out", async () => {
    const django = new DjangoMigrationAdapter(".");
    const file = join(main, "shop/migrations/0002_sale.py");

    const write = (body: string): void => {
      writeFileSync(file, `class Migration:\n    ${body}\n`);
      git(main, "add", "-A");
      git(main, "commit", "-q", "-m", body);
    };

    mkdirSync(join(main, "shop/migrations"), { recursive: true });
    writeFileSync(join(main, "manage.py"), "import django\n");
    write("first = 1");
    git(join(dir, "origin"), "switch", "-q", "--detach");
    git(main, "push", "-q", "--force", "origin", "trunk");
    write("second = 2");

    expect(await resolveOriginMigrations(django, main)).toMatchObject({
      migrations: [expect.stringContaining("0002_sale (not the same file")],
    });

    git(main, "switch", "-q", "-c", "feature", "HEAD~2");
    await recordBranchDb(main, "feature", [], "app_dev_feature");
    const { mainBranch, migrations } = await resolveOriginMigrations(django, main);

    expect(mainBranch).toMatchObject({ contents: { "shop.0002_sale": expect.any(String) }, migrations: ["shop.0002_sale"] });
    expect(migrations).toEqual([expect.stringContaining("0002_sale (not the same file")]);
  });

  it("knows that the main branch is not on Drizzle Kit 1.0 yet, while the primary checkout is", async () => {
    const drizzle = new DrizzleMigrationAdapter();
    const [journal, folder] = [join(main, "drizzle/meta"), join(main, "drizzle/20260101120000_init")];
    const entries = [{ idx: 0, tag: "0000_init", when: Date.UTC(2026, 0, 1, 12, 0, 0, 5) }];

    mkdirSync(journal, { recursive: true });
    writeFileSync(join(journal, "_journal.json"), JSON.stringify({ entries }));
    git(main, "add", "-A");
    git(main, "commit", "-q", "-m", "init");
    git(main, "switch", "-q", "-c", "upgrade");
    rmSync(journal, { recursive: true });
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, "migration.sql"), "SELECT 1;");
    git(main, "add", "-A");
    git(main, "commit", "-q", "-m", "upgrade");
    await recordBranchDb(main, "upgrade", [], "app_dev_upgrade");
    const mainBranch = async () => (await resolveOriginMigrations(drizzle, main)).mainBranch;

    expect(await mainBranch()).toEqual({ lacksUpgrade: true, migrations: ["20260101120000_init"], name: "trunk" });
    git(main, "branch", "-f", "trunk", "upgrade");
    expect(await mainBranch()).toEqual({ lacksUpgrade: false, migrations: ["20260101120000_init"], name: "trunk" });
  });

  it("counts nothing as merged when the main branch is not known, or its migrations can't be read", async () => {
    const lonely = join(dir, "lonely");

    execFileSync("git", ["init", "-q", "-b", "feature", lonely]);
    migrate(lonely, "20260101000000_init");
    await recordBranchDb(lonely, "feature", [], "app_dev_feature");

    expect(await resolveOriginMigrations(prisma, lonely)).toEqual({
      defaultBranch: null,
      lastFetchedAt: null,
      mainBranch: { migrations: [], name: "main" },
      migrations: null,
    });

    git(main, "switch", "-q", "-c", "feature");
    await recordBranchDb(main, "feature", [], "app_dev_feature");
    const failing = Object.assign(new PrismaMigrationAdapter(), { listMigrationsOnRef: () => Promise.reject(new Error("git exploded")) });

    expect(await resolveOriginMigrations(failing, main)).toEqual({
      defaultBranch: null,
      lastFetchedAt: null,
      mainBranch: { migrations: [], name: "trunk" },
      migrations: null,
    });
  });

  it("does not ask git anything for an adapter that does not guard promote", async () => {
    expect(await resolveOriginMigrations(new NoneAdapter(), main)).toEqual({ defaultBranch: null, lastFetchedAt: null, migrations: null });
  });

  it("keeps the time of the last fetch when origin has no default branch", async () => {
    git(main, "remote", "set-head", "origin", "--delete");

    expect(await resolveOriginMigrations(prisma, main)).toEqual({
      defaultBranch: null,
      lastFetchedAt: expect.any(Number),
      mainBranch: undefined,
      migrations: null,
    });
  });

  it("knows nothing outside a repository, and does not throw", async () => {
    expect(await resolveOriginMigrations(prisma, dir)).toEqual({
      defaultBranch: null,
      lastFetchedAt: null,
      mainBranch: undefined,
      migrations: null,
    });
  });
});

it("promoteRequest gives the promote guard all there is to judge by", async () => {
  git(main, "switch", "-q", "-c", "feature");
  await recordBranchDb(main, "feature", [], "app_dev_feature");

  expect(await promoteRequest(prisma, main, { source: "app_dev_a", worktreePath: "/wt" })).toEqual({
    defaultBranch: "origin/trunk",
    mainBranch: { migrations: ["20260101000000_init"], name: "trunk" },
    mainWorktreePath: main,
    originMigrations: ON_ORIGIN,
    source: "app_dev_a",
    worktreePath: "/wt",
  });
});
