import { mkdir, mkdtemp, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import { withPlatform } from "../testing/with-platform";
import type { CliProjectEntry } from "./config";
import {
  appDataRoot,
  cliProjectsPath,
  fallbackEntry,
  readCliProjects,
  readEnvLine,
  resolveConnectionString,
  resolveProjectEntry,
} from "./config";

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

describe("appDataRoot", () => {
  it("is ~/Library/Application Support on darwin (XDG ignored)", () => {
    expect(appDataRoot("darwin", { XDG_CONFIG_HOME: "/xdg" }, "/home/u")).toBe("/home/u/Library/Application Support");
  });

  it("honors XDG_CONFIG_HOME on linux and defaults to ~/.config without it", () => {
    expect(appDataRoot("linux", { XDG_CONFIG_HOME: "/xdg" }, "/home/u")).toBe("/xdg");
    expect(appDataRoot("linux", {}, "/home/u")).toBe("/home/u/.config");
    expect(appDataRoot("linux", { XDG_CONFIG_HOME: "" }, "/home/u")).toBe("/home/u/.config");
  });
});

describe("cliProjectsPath", () => {
  // os.homedir() reads $HOME per call on POSIX, so a stubbed HOME redirects the
  // appData candidates into a temp dir. XDG_CONFIG_HOME is cleared so linux
  // resolves under the stubbed HOME too.
  async function fakeHome(platform: "darwin" | "linux"): Promise<{ packaged: string; dev: string }> {
    const home = await tmp();
    vi.stubEnv("HOME", home);
    vi.stubEnv("XDG_CONFIG_HOME", "");
    const appData = platform === "darwin" ? join(home, "Library", "Application Support") : join(home, ".config");
    return {
      packaged: join(appData, "pg-worktrees", "cli-projects.json"),
      dev: join(appData, "@pg-worktrees", "desktop", "cli-projects.json"),
    };
  }

  it("honors an existing PG_WORKTREES_CONFIG and yields null when the override is missing", async () => {
    const dir = await tmp();
    const override = join(dir, "cli-projects.json");
    vi.stubEnv("PG_WORKTREES_CONFIG", override);
    expect(cliProjectsPath()).toBeNull(); // set but absent: no export anywhere
    await writeFile(override, "{}");
    expect(cliProjectsPath()).toBe(override);
  });

  // Platform-pinned (not host-derived) so both appData shapes stay asserted on any host.
  it.each(["darwin", "linux"] as const)(
    "prefers the packaged app's export over the dev app's on %s, and yields null when neither exists",
    async (platform) => {
      const { packaged, dev } = await fakeHome(platform);
      withPlatform(platform, () => expect(cliProjectsPath()).toBeNull());

      await mkdir(join(dev, ".."), { recursive: true });
      await writeFile(dev, "{}");
      withPlatform(platform, () => expect(cliProjectsPath()).toBe(dev));

      await mkdir(join(packaged, ".."), { recursive: true });
      await writeFile(packaged, "{}");
      withPlatform(platform, () => expect(cliProjectsPath()).toBe(packaged));
    }
  );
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

  it("returns [] when passed no export path (no app-installed export anywhere)", () => {
    expect(readCliProjects(null)).toEqual([]);
  });

  it("returns [] when the parsed file has no projects array", async () => {
    const dir = await tmp();
    const path = join(dir, "cli-projects.json");
    await writeFile(path, JSON.stringify({ version: 1 }));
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
    const fallback = await fallbackEntry(dir, "postgres://u@h/myapp_development");
    expect(fallback.naming.baseDbName).toBe("myapp_development");
    expect(fallback.naming.snapshotDbName).toBe("myapp_snapshot");
    expect(fallback.migration).toEqual({ type: "prisma", migrationsPath: "packages/db/prisma/migrations" });
    expect(fallback.injection).toEqual({ mode: "file", targetFile: ".env.local", key: "DATABASE_URL", format: "dotenv", autoDetect: true });
    expect(fallback.provisioning.autoDrop).toBe(false);
  });

  it("uses the none adapter when no prisma/migrations dir exists", async () => {
    const dir = await tmp();
    expect((await fallbackEntry(dir, "postgres://u@h/myapp_dev")).migration).toEqual({ type: "none" });
  });

  it("uses the drizzle adapter when no prisma dir exists but a drizzle one does", async () => {
    const dir = await tmp();
    const migrationsDir = join(dir, "drizzle");
    await mkdir(join(migrationsDir, "meta"), { recursive: true });
    await writeFile(join(migrationsDir, "meta", "_journal.json"), "{}");
    expect((await fallbackEntry(dir, "postgres://u@h/myapp_dev")).migration).toEqual({ type: "drizzle", migrationsPath: "drizzle" });
  });

  it("prefers prisma over drizzle when both migrations dirs exist", async () => {
    const dir = await tmp();
    await mkdir(join(dir, "prisma", "migrations"), { recursive: true });
    await writeFile(join(dir, "prisma", "migrations", "migration_lock.toml"), "provider = postgres");
    await mkdir(join(dir, "drizzle", "meta"), { recursive: true });
    await writeFile(join(dir, "drizzle", "meta", "_journal.json"), "{}");
    expect((await fallbackEntry(dir, "postgres://u@h/myapp_dev")).migration).toEqual({
      type: "prisma",
      migrationsPath: "prisma/migrations",
    });
  });

  it("throws when the connection string carries no database name", async () => {
    await expect(fallbackEntry("/repo", "postgres://u@h/")).rejects.toThrow(/no database name/);
  });
});
