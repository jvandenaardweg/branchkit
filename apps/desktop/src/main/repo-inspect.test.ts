import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { DirEntry, ListDirEntries } from "@branchkit/core/adapters/adapter";
import { afterEach, describe, expect, it, vi } from "vitest";

import { inspectRepoDir, isLocalConnectionString, type PathExists, type ReadTextFile } from "./repo-inspect";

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
  it("detects a git repo and finds the real migrations path", async () => {
    const exists = fakeExists(["/repo/.git"]);
    const list = fakeList({
      "/repo": [dir("packages")],
      "/repo/packages": [dir("database")],
      "/repo/packages/database": [dir("prisma")],
      "/repo/packages/database/prisma": [dir("migrations")],
      "/repo/packages/database/prisma/migrations": [file("migration_lock.toml")],
    });
    expect(await inspectRepoDir("/repo", exists, list, fakeReadText({}))).toEqual({
      path: "/repo",
      defaultName: "repo",
      isGitRepo: true,
      prismaMigrationsPath: "packages/database/prisma/migrations",
      drizzleMigrationsPath: null,
    });
  });

  it("detects a git repo without prisma migrations", async () => {
    const exists = fakeExists(["/repo/.git"]);
    const pick = await inspectRepoDir("/repo", exists, fakeList({}), fakeReadText({}));
    expect(pick.isGitRepo).toBe(true);
    expect(pick.prismaMigrationsPath).toBeNull();
  });

  it("flags a plain directory as not a git repo", async () => {
    const pick = await inspectRepoDir("/plain", fakeExists([]), fakeList({}), fakeReadText({}));
    expect(pick.isGitRepo).toBe(false);
    expect(pick.prismaMigrationsPath).toBeNull();
  });

  it("prefills the default name from the directory basename", async () => {
    expect((await inspectRepoDir("/Users/x/Projects/my-app", fakeExists([]), fakeList({}), fakeReadText({}))).defaultName).toBe("my-app");
  });

  it("finds the drizzle migrations path via meta/_journal.json", async () => {
    const exists = fakeExists(["/repo/.git"]);
    const list = fakeList({
      "/repo": [dir("drizzle")],
      "/repo/drizzle": [dir("meta"), file("0000_init.sql")],
      "/repo/drizzle/meta": [file("_journal.json")],
    });
    const pick = await inspectRepoDir("/repo", exists, list, fakeReadText({}));
    expect(pick.drizzleMigrationsPath).toBe("drizzle");
    expect(pick.prismaMigrationsPath).toBeNull();
  });

  it("reports null drizzleMigrationsPath when none exists", async () => {
    const pick = await inspectRepoDir("/repo", fakeExists(["/repo/.git"]), fakeList({}), fakeReadText({}));
    expect(pick.drizzleMigrationsPath).toBeNull();
  });

  it("lists each directory at most once across the env probe and both adapter walks", async () => {
    const tree: Record<string, DirEntry[]> = {
      "/repo": [dir("apps"), dir("drizzle")],
      "/repo/apps": [dir("api")],
      "/repo/apps/api": [],
      "/repo/drizzle": [dir("meta")],
      "/repo/drizzle/meta": [file("_journal.json")],
    };
    const list = vi.fn<(path: string) => DirEntry[]>((path) => tree[path] ?? []);

    const pick = await inspectRepoDir("/repo", fakeExists([]), list, fakeReadText({}));

    expect(pick.drizzleMigrationsPath).toBe("drizzle");
    const listedPaths = list.mock.calls.map(([path]) => path);
    expect(new Set(listedPaths).size).toBe(listedPaths.length);
  });
});

describe("inspectRepoDir connection detection", () => {
  const local = "postgres://user:pass@localhost:5432/myapp_development";
  const detect = async (files: Record<string, string>) =>
    (await inspectRepoDir("/repo", fakeExists([]), fakeList({}), fakeReadText(files))).detectedConnection;

  it("prefills a single local DATABASE_URL from .env", async () => {
    expect(await detect({ "/repo/.env": `DATABASE_URL=${local}\n` })).toBe(local);
  });

  it("treats the same URL across multiple files as one candidate", async () => {
    expect(await detect({ "/repo/.env": `DATABASE_URL=${local}\n`, "/repo/.env.development": `DATABASE_URL=${local}\n` })).toBe(local);
  });

  it("does not prefill when two different local URLs are found", async () => {
    const shadow = "postgres://user:pass@localhost:5432/myapp_shadow";
    expect(await detect({ "/repo/.env": `DATABASE_URL=${local}\nSHADOW_DATABASE_URL=${shadow}\n` })).toBeUndefined();
  });

  it("ignores remote URLs and prefills the sole local one", async () => {
    const remote = "postgres://user:pass@db.example.com:5432/prod";
    expect(await detect({ "/repo/.env": `DATABASE_URL=${local}\nDIRECT_URL=${remote}\n` })).toBe(local);
  });

  it("does not prefill when only remote URLs are present", async () => {
    expect(await detect({ "/repo/.env": "DATABASE_URL=postgres://user:pass@db.example.com:5432/prod\n" })).toBeUndefined();
  });

  it("counts loopback host variants and the unix-socket form as local", async () => {
    for (const url of [
      "postgres://user@127.0.0.1:5432/db",
      "postgres://user@[::1]:5432/db",
      "postgres://user@0.0.0.0:5432/db",
      "postgres:///db",
    ]) {
      expect(await detect({ "/repo/.env": `DATABASE_URL=${url}\n` })).toBe(url);
    }
  });

  it("strips surrounding quotes and keeps query params", async () => {
    const url = "postgres://user:pass@localhost:5432/db?schema=public";
    expect(await detect({ "/repo/.env": `DATABASE_URL="${url}"\n` })).toBe(url);
  });

  it("ignores commented-out URLs", async () => {
    expect(await detect({ "/repo/.env": "# DATABASE_URL=postgres://user@localhost/old\n" })).toBeUndefined();
  });

  it("detects the postgresql:// scheme", async () => {
    const url = "postgresql://user:pass@localhost:5432/db";
    expect(await detect({ "/repo/.env.local": `DATABASE_URL=${url}\n` })).toBe(url);
  });

  it("prefills nothing when no env files exist", async () => {
    expect(await detect({})).toBeUndefined();
  });

  it("finds a monorepo's nested per-package .env files (same URL across packages)", async () => {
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
    expect((await inspectRepoDir("/repo", fakeExists([]), tree, files)).detectedConnection).toBe(local);
  });

  it("does not descend into node_modules", async () => {
    const tree = fakeList({ "/repo": [dir("node_modules")], "/repo/node_modules": [dir("pkg")] });
    const files = fakeReadText({ "/repo/node_modules/pkg/.env": `DATABASE_URL=${local}\n` });
    expect((await inspectRepoDir("/repo", fakeExists([]), tree, files)).detectedConnection).toBeUndefined();
  });

  it("skips lines that don't contain a postgres URL before finding the real one", async () => {
    expect(await detect({ "/repo/.env": `NODE_ENV=production\nDATABASE_URL=${local}\n` })).toBe(local);
  });

  it("stops walking once the directory visit cap is hit", async () => {
    const bigList: ListDirEntries = (path) => (path === "/repo" ? Array.from({ length: 2005 }, (_, i) => dir(`d${i}`)) : []);
    // Only collectEnvContents calls readText (once per env candidate, per visited dir), so its
    // call count directly reflects how many directories the walk actually visited.
    const readText = vi.fn<ReadTextFile>(() => null);

    await inspectRepoDir("/repo", fakeExists([]), bigList, readText);
    // 4 env candidates per dir; root + up to the 2000-dir cap, not all 2005 children.
    expect(readText.mock.calls.length).toBeLessThanOrEqual(4 * 2001);
    expect(readText.mock.calls.length).toBeGreaterThan(4 * 1999);
  });
});

describe("isLocalConnectionString", () => {
  it("returns false for a string that fails to parse as a URL", () => {
    expect(isLocalConnectionString("postgres://[invalid")).toBe(false);
  });
});

describe("inspectRepoDir with the real filesystem (no injected fakes)", () => {
  let repoDir: string;

  afterEach(() => {
    if (repoDir) {
      rmSync(repoDir, { recursive: true, force: true });
    }
  });

  it("inspects a real repo directory using the default fs-backed readers", async () => {
    repoDir = mkdtempSync(join(tmpdir(), "branchkit-repo-inspect-"));
    mkdirSync(join(repoDir, ".git"));
    mkdirSync(join(repoDir, "prisma", "migrations"), { recursive: true });
    mkdirSync(join(repoDir, "drizzle", "meta"), { recursive: true });
    const local = "postgres://user:pass@localhost:5432/myapp_development";
    writeFileSync(join(repoDir, ".env"), `DATABASE_URL=${local}\n`);
    writeFileSync(join(repoDir, "prisma", "migrations", "migration_lock.toml"), "");
    writeFileSync(join(repoDir, "drizzle", "meta", "_journal.json"), "{}");

    const pick = await inspectRepoDir(repoDir);

    expect(pick.isGitRepo).toBe(true);
    expect(pick.prismaMigrationsPath).toBe("prisma/migrations");
    expect(pick.drizzleMigrationsPath).toBe("drizzle");
    expect(pick.detectedConnection).toBe(local);
  });

  it("returns safe defaults when the repo directory itself doesn't exist", async () => {
    repoDir = join(tmpdir(), `branchkit-repo-inspect-missing-${Math.random().toString(36).slice(2)}`);

    const pick = await inspectRepoDir(repoDir);

    expect(pick).toEqual({
      path: repoDir,
      defaultName: pick.defaultName,
      isGitRepo: false,
      prismaMigrationsPath: null,
      drizzleMigrationsPath: null,
      detectedConnection: undefined,
    });
  });
});
