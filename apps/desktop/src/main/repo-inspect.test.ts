import type { DirEntry, ListDirEntries } from "@pg-worktrees/core/adapters/adapter";
import { describe, expect, it } from "vitest";

import { inspectRepoDir, type PathExists, type ReadTextFile } from "./repo-inspect";

function fakeExists(paths: string[]): PathExists {
  const set = new Set(paths);
  return (path) => set.has(path);
}

/** Fake directory tree keyed by absolute path; missing paths read as empty. */
function fakeList(tree: Record<string, DirEntry[]>): ListDirEntries {
  return (path) => tree[path] ?? [];
}

/** Fake env-file reader keyed by absolute path; missing paths read as null. */
function fakeReadText(files: Record<string, string>): ReadTextFile {
  return (path) => files[path] ?? null;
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
    expect(inspectRepoDir("/repo", exists, list, fakeReadText({}))).toEqual({
      path: "/repo",
      defaultName: "repo",
      isGitRepo: true,
      prismaMigrationsPath: "packages/database/prisma/migrations",
      drizzleMigrationsPath: null,
    });
  });

  it("detects a git repo without prisma migrations", () => {
    const exists = fakeExists(["/repo/.git"]);
    const pick = inspectRepoDir("/repo", exists, fakeList({}), fakeReadText({}));
    expect(pick.isGitRepo).toBe(true);
    expect(pick.prismaMigrationsPath).toBeNull();
  });

  it("flags a plain directory as not a git repo", () => {
    const pick = inspectRepoDir("/plain", fakeExists([]), fakeList({}), fakeReadText({}));
    expect(pick.isGitRepo).toBe(false);
    expect(pick.prismaMigrationsPath).toBeNull();
  });

  it("prefills the default name from the directory basename", () => {
    expect(inspectRepoDir("/Users/x/Projects/my-app", fakeExists([]), fakeList({}), fakeReadText({})).defaultName).toBe("my-app");
  });

  it("finds the drizzle migrations path via meta/_journal.json", () => {
    const exists = fakeExists(["/repo/.git"]);
    const list = fakeList({
      "/repo": [dir("drizzle")],
      "/repo/drizzle": [dir("meta"), file("0000_init.sql")],
      "/repo/drizzle/meta": [file("_journal.json")],
    });
    const pick = inspectRepoDir("/repo", exists, list, fakeReadText({}));
    expect(pick.drizzleMigrationsPath).toBe("drizzle");
    expect(pick.prismaMigrationsPath).toBeNull();
  });

  it("reports null drizzleMigrationsPath when none exists", () => {
    const pick = inspectRepoDir("/repo", fakeExists(["/repo/.git"]), fakeList({}), fakeReadText({}));
    expect(pick.drizzleMigrationsPath).toBeNull();
  });
});

describe("inspectRepoDir connection detection", () => {
  const local = "postgres://user:pass@localhost:5432/myapp_development";
  const detect = (files: Record<string, string>) =>
    inspectRepoDir("/repo", fakeExists([]), fakeList({}), fakeReadText(files)).detectedConnection;

  it("prefills a single local DATABASE_URL from .env", () => {
    expect(detect({ "/repo/.env": `DATABASE_URL=${local}\n` })).toBe(local);
  });

  it("treats the same URL across multiple files as one candidate", () => {
    expect(detect({ "/repo/.env": `DATABASE_URL=${local}\n`, "/repo/.env.development": `DATABASE_URL=${local}\n` })).toBe(local);
  });

  it("does not prefill when two different local URLs are found", () => {
    const shadow = "postgres://user:pass@localhost:5432/myapp_shadow";
    expect(detect({ "/repo/.env": `DATABASE_URL=${local}\nSHADOW_DATABASE_URL=${shadow}\n` })).toBeUndefined();
  });

  it("ignores remote URLs and prefills the sole local one", () => {
    const remote = "postgres://user:pass@db.example.com:5432/prod";
    expect(detect({ "/repo/.env": `DATABASE_URL=${local}\nDIRECT_URL=${remote}\n` })).toBe(local);
  });

  it("does not prefill when only remote URLs are present", () => {
    expect(detect({ "/repo/.env": "DATABASE_URL=postgres://user:pass@db.example.com:5432/prod\n" })).toBeUndefined();
  });

  it("counts loopback host variants and the unix-socket form as local", () => {
    for (const url of [
      "postgres://user@127.0.0.1:5432/db",
      "postgres://user@[::1]:5432/db",
      "postgres://user@0.0.0.0:5432/db",
      "postgres:///db",
    ]) {
      expect(detect({ "/repo/.env": `DATABASE_URL=${url}\n` })).toBe(url);
    }
  });

  it("strips surrounding quotes and keeps query params", () => {
    const url = "postgres://user:pass@localhost:5432/db?schema=public";
    expect(detect({ "/repo/.env": `DATABASE_URL="${url}"\n` })).toBe(url);
  });

  it("ignores commented-out URLs", () => {
    expect(detect({ "/repo/.env": "# DATABASE_URL=postgres://user@localhost/old\n" })).toBeUndefined();
  });

  it("detects the postgresql:// scheme", () => {
    const url = "postgresql://user:pass@localhost:5432/db";
    expect(detect({ "/repo/.env.local": `DATABASE_URL=${url}\n` })).toBe(url);
  });

  it("prefills nothing when no env files exist", () => {
    expect(detect({})).toBeUndefined();
  });

  it("finds a monorepo's nested per-package .env files (same URL across packages)", () => {
    const tree = fakeList({
      "/repo": [dir("apps"), dir("packages"), dir("node_modules")],
      "/repo/apps": [dir("api"), dir("worker")],
      "/repo/packages": [dir("db")],
    });
    const files = fakeReadText({
      "/repo/apps/api/.env": `DATABASE_URL=${local}\n`,
      "/repo/apps/worker/.env": `DATABASE_URL=${local}\n`,
      "/repo/packages/db/.env": `DATABASE_URL=${local}\n`,
    });
    expect(inspectRepoDir("/repo", fakeExists([]), tree, files).detectedConnection).toBe(local);
  });

  it("does not descend into node_modules", () => {
    const tree = fakeList({ "/repo": [dir("node_modules")], "/repo/node_modules": [dir("pkg")] });
    const files = fakeReadText({ "/repo/node_modules/pkg/.env": `DATABASE_URL=${local}\n` });
    expect(inspectRepoDir("/repo", fakeExists([]), tree, files).detectedConnection).toBeUndefined();
  });
});
