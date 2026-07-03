import type { DirEntry, ListDirEntries } from "@pg-worktrees/core/migration-adapter";
import { describe, expect, it } from "vitest";
import { inspectRepoDir, type PathExists } from "./repo-inspect";

function fakeExists(paths: string[]): PathExists {
  const set = new Set(paths);
  return (path) => set.has(path);
}

/** Fake directory tree keyed by absolute path; missing paths read as empty. */
function fakeList(tree: Record<string, DirEntry[]>): ListDirEntries {
  return (path) => tree[path] ?? [];
}

const dir = (name: string): DirEntry => ({ isDirectory: true, name });
const file = (name: string): DirEntry => ({ isDirectory: false, name });

describe("inspectRepoDir", () => {
  it("detects a git repo and finds the real migrations path", () => {
    const exists = fakeExists(["/repo/.git"]);
    const list = fakeList({
      "/repo": [dir("packages")],
      "/repo/packages": [dir("database")],
      "/repo/packages/database": [dir("prisma")],
      "/repo/packages/database/prisma": [dir("migrations")],
      "/repo/packages/database/prisma/migrations": [file("migration_lock.toml")],
    });
    expect(inspectRepoDir("/repo", exists, list)).toEqual({
      path: "/repo",
      defaultName: "repo",
      isGitRepo: true,
      prismaMigrationsPath: "packages/database/prisma/migrations",
    });
  });

  it("detects a git repo without prisma migrations", () => {
    const exists = fakeExists(["/repo/.git"]);
    const pick = inspectRepoDir("/repo", exists, fakeList({}));
    expect(pick.isGitRepo).toBe(true);
    expect(pick.prismaMigrationsPath).toBeNull();
  });

  it("flags a plain directory as not a git repo", () => {
    const pick = inspectRepoDir("/plain", fakeExists([]), fakeList({}));
    expect(pick.isGitRepo).toBe(false);
    expect(pick.prismaMigrationsPath).toBeNull();
  });

  it("prefills the default name from the directory basename", () => {
    expect(inspectRepoDir("/Users/x/Projects/my-app", fakeExists([]), fakeList({})).defaultName).toBe("my-app");
  });
});
