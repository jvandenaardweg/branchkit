import { mkdir, mkdtemp, symlink, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import type { CliProjectEntry } from "./config";
import { cliProjectsPath, fallbackEntry, readCliProjects, readEnvLine, resolveConnectionString, resolveProjectEntry } from "./config";

async function tmp(): Promise<string> {
  return mkdtemp(join(tmpdir(), "pgwt-cli-config-"));
}

function entry(repoDir: string): CliProjectEntry {
  return {
    repoDir,
    naming: { baseDbName: "app_dev", snapshotDbName: "app_snap", devDbPrefix: "app_wt_", backupInfix: "_bak_" },
    injection: { mode: "file", targetFile: ".env.local", key: "DATABASE_URL" },
    migration: { type: "none" },
    provisioning: { autoDrop: false, autoEnsure: false, notifyOnSuccess: true, shadowDb: false },
  };
}

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("cliProjectsPath", () => {
  it("honors PG_WORKTREES_CONFIG and otherwise falls back to the app support dir", () => {
    vi.stubEnv("PG_WORKTREES_CONFIG", "/custom/cli-projects.json");
    expect(cliProjectsPath()).toBe("/custom/cli-projects.json");
    vi.stubEnv("PG_WORKTREES_CONFIG", undefined);
    expect(cliProjectsPath()).toBe(join(homedir(), "Library", "Application Support", "pg-worktrees", "cli-projects.json"));
  });
});

describe("readEnvLine", () => {
  it("reads plain and quoted values, first match wins", async () => {
    const dir = await tmp();
    await writeFile(join(dir, ".env"), '# comment\nDATABASE_URL="postgres://u@h/db"\nDATABASE_URL=second\n');
    expect(readEnvLine(join(dir, ".env"), "DATABASE_URL")).toBe("postgres://u@h/db");
  });

  it("returns null for a missing file or key", async () => {
    const dir = await tmp();
    expect(readEnvLine(join(dir, "nope.env"), "DATABASE_URL")).toBeNull();
    await writeFile(join(dir, ".env"), "OTHER=1\n");
    expect(readEnvLine(join(dir, ".env"), "DATABASE_URL")).toBeNull();
  });
});

describe("resolveConnectionString", () => {
  it("prefers the flag, then the env var, then the repo .env", async () => {
    const dir = await tmp();
    await writeFile(join(dir, ".env"), "DATABASE_URL=postgres://u@h/from_file\n");
    vi.stubEnv("DATABASE_URL", "postgres://u@h/from_env");

    expect(resolveConnectionString(dir, "postgres://u@h/from_flag")).toBe("postgres://u@h/from_flag");
    expect(resolveConnectionString(dir)).toBe("postgres://u@h/from_env");
    vi.stubEnv("DATABASE_URL", "");
    expect(resolveConnectionString(dir)).toBe("postgres://u@h/from_file");
  });

  it("throws an actionable error when nothing resolves or the URL has no db name", async () => {
    const dir = await tmp();
    vi.stubEnv("DATABASE_URL", "");
    expect(() => resolveConnectionString(dir)).toThrow(/pass --url, set DATABASE_URL/);
    expect(() => resolveConnectionString(dir, "postgres://u@h/")).toThrow(/includes a database name/);
  });
});

describe("readCliProjects", () => {
  it("reads the app export and tolerates a missing or garbage file", async () => {
    const dir = await tmp();
    const path = join(dir, "cli-projects.json");
    await writeFile(path, JSON.stringify({ version: 1, projects: [entry("/repo")] }));
    expect(readCliProjects(path)).toHaveLength(1);
    expect(readCliProjects(join(dir, "missing.json"))).toEqual([]);
    await writeFile(path, "not json");
    expect(readCliProjects(path)).toEqual([]);
  });
});

describe("resolveProjectEntry", () => {
  it("matches by canonicalized path (symlinks resolve to the same repo)", async () => {
    const dir = await tmp();
    const repo = join(dir, "repo");
    await mkdir(repo);
    const link = join(dir, "repo-link");
    await symlink(repo, link);
    expect(resolveProjectEntry([entry(repo)], link)?.repoDir).toBe(repo);
    expect(resolveProjectEntry([entry(repo)], join(dir, "other"))).toBeNull();
  });
});

describe("fallbackEntry", () => {
  it("derives naming from the URL and finds the prisma migrations path", async () => {
    const dir = await tmp();
    const migrationsDir = join(dir, "packages", "db", "prisma", "migrations");
    await mkdir(migrationsDir, { recursive: true });
    await writeFile(join(migrationsDir, "migration_lock.toml"), "provider = postgres");
    const fallback = fallbackEntry(dir, "postgres://u@h/myapp_development");
    expect(fallback.naming.baseDbName).toBe("myapp_development");
    expect(fallback.naming.snapshotDbName).toBe("myapp_snapshot");
    expect(fallback.migration).toEqual({ type: "prisma", migrationsPath: "packages/db/prisma/migrations" });
    expect(fallback.injection).toEqual({ mode: "file", targetFile: ".env.local", key: "DATABASE_URL", format: "dotenv", autoDetect: true });
    expect(fallback.provisioning.autoDrop).toBe(false);
  });

  it("uses the none adapter when no prisma/migrations dir exists", async () => {
    const dir = await tmp();
    expect(fallbackEntry(dir, "postgres://u@h/myapp_dev").migration).toEqual({ type: "none" });
  });

  it("throws when the connection string carries no database name", () => {
    expect(() => fallbackEntry("/repo", "postgres://u@h/")).toThrow(/no database name/);
  });
});
