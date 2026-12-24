import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { CliContext } from "./context";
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
  const folders = (worktree = repo) => migrationFolders({ mainWorktreeRoot: repo } as CliContext, worktree);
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
