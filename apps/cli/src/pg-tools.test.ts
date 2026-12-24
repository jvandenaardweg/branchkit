import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import { installedToolMajors, localToolsIssue, parsePgMajor, pgToolsRoot, toolDirsByMajor, toolsIssue } from "./pg-tools";

function toolDir(root: string, name: string, tools = ["pg_dump", "pg_restore"]): string {
  const dir = join(root, name);
  mkdirSync(dir, { recursive: true });
  for (const tool of tools) {
    writeFileSync(join(dir, tool), "");
    chmodSync(join(dir, tool), 0o755);
  }
  return dir;
}

describe("parsePgMajor", () => {
  it("reads the major from --version output", () => {
    expect(parsePgMajor("pg_dump (PostgreSQL) 18.4 (Homebrew)")).toBe(18);
    expect(parsePgMajor("pg_dump (PostgreSQL) 16.15")).toBe(16);
    expect(parsePgMajor("nonsense")).toBeNull();
  });
});

describe("toolDirsByMajor", () => {
  it("keeps every installed major so an older server still gets its own tools", () => {
    const root = mkdtempSync(join(tmpdir(), "bk-pgtools-"));
    const path18 = toolDir(root, "homebrew-bin");
    const keg16 = toolDir(root, "postgresql@16");
    const keg18 = toolDir(root, "postgresql@18");
    const dumpOnly = toolDir(root, "postgresql@15", ["pg_dump"]);
    const majors: Record<string, number> = { [path18]: 18, [keg16]: 16, [keg18]: 18, [dumpOnly]: 15 };

    const found = toolDirsByMajor([path18, keg16, keg18, dumpOnly, join(root, "missing")], (pgDump) => majors[join(pgDump, "..")] ?? null);

    // PATH wins its major; the keg-only v16 is still offered; a dir without pg_restore is skipped.
    expect([...found.entries()].sort()).toEqual([
      [16, keg16],
      [18, path18],
    ]);
  });
});

describe("toolsIssue", () => {
  it("accepts tools of the server's major, or newer ones from 17 on", () => {
    expect(toolsIssue([16, 18], 16, true)).toBeNull();
    expect(toolsIssue([18, 19], 18, true)).toBeNull();
    expect(toolsIssue([19], 17, true)).toBeNull();
    expect(toolsIssue([18], null, true)).toBeNull();
  });

  it("flags newer-than-16 tools on an older server, and tools older than the server", () => {
    expect(toolsIssue([18, 19], 16, true)).toMatchObject({ install: "brew install postgresql@16", installed: [18, 19], serverMajor: 16 });
    expect(toolsIssue([18, 19], 16, true)?.message).toMatch(/only 18, 19 found, and newer tools can't restore into a Postgres 16 server/);
    expect(toolsIssue([16], 18, false)).toMatchObject({ install: null, serverMajor: 18 });
    expect(toolsIssue([], 16, true)?.message).toMatch(/none found/);
  });

  it("says what to install, with or without Homebrew", () => {
    expect(toolsIssue([], 16, true)?.message).toContain("Install them with `brew install postgresql@16`, or set");
    expect(toolsIssue([], 16, false)?.message).toContain("Install them (on Debian and Ubuntu: `postgresql-client-16`), or set");
  });
});

describe("the tools on PATH", () => {
  afterEach(() => vi.unstubAllEnvs());
  const tools = (dir: string, major: number): string => {
    const made = toolDir(dir, "bin");
    writeFileSync(join(made, "pg_dump"), `#!/bin/sh\necho "pg_dump (PostgreSQL) ${major}.1"\n`);
    return made;
  };

  it("passes over Debian's pg_wrapper, whose version is not that of the tools it runs", () => {
    const root = mkdtempSync(join(tmpdir(), "bk-pgtools-"));
    const real = tools(root, 3);
    writeFileSync(join(root, "pg_wrapper"), '#!/bin/sh\necho "pg_dump (PostgreSQL) 4.1"\n', { mode: 0o755 });
    const wrapped = join(root, "wrapped");
    mkdirSync(wrapped);
    for (const name of ["pg_dump", "pg_restore"]) {
      symlinkSync(join(root, "pg_wrapper"), join(wrapped, name));
    }

    vi.stubEnv("PATH", `${real}:/usr/bin:/bin`);
    expect(installedToolMajors(undefined, {})).toContain(3);
    vi.stubEnv("PATH", `${wrapped}:/usr/bin:/bin`);
    expect(installedToolMajors(undefined, {})).not.toContain(4);
  });

  it("relinks them on every run, leaving nothing else behind", () => {
    const root = mkdtempSync(join(tmpdir(), "bk-pgtools-"));
    const env = { XDG_CACHE_HOME: join(root, "cache") };
    pgToolsRoot(tools(join(root, "old"), 3), env);
    const upgraded = tools(join(root, "new"), 3);
    const bin = join(pgToolsRoot(upgraded, env), "3", "bin");

    expect(readdirSync(bin).toSorted()).toEqual(["pg_dump", "pg_restore"]);
    expect(realpathSync(join(bin, "pg_dump"))).toBe(realpathSync(join(upgraded, "pg_dump")));
  });

  // Root can write anywhere.
  it.skipIf(process.getuid?.() === 0)("links them in a temporary directory when the cache can't be written, as in a sandbox", () => {
    const root = mkdtempSync(join(tmpdir(), "bk-pgtools-"));
    const cache = join(root, "cache");
    mkdirSync(cache, { mode: 0o500 });
    const made = tools(join(root, "installed"), 3);
    const linked = pgToolsRoot(made, { XDG_CACHE_HOME: cache });

    expect(linked.startsWith(join(tmpdir(), "branchkit-pg-tools-"))).toBe(true);
    expect(statSync(linked).mode & 0o777).toBe(0o700);
    expect(realpathSync(join(linked, "3", "bin", "pg_dump"))).toBe(realpathSync(join(made, "pg_dump")));
    // Once per process, and any other problem is reported.
    expect(pgToolsRoot(made, { XDG_CACHE_HOME: cache })).toBe(linked);
    writeFileSync(join(root, "file"), "");
    expect(() => pgToolsRoot(made, { XDG_CACHE_HOME: join(root, "file") })).toThrow("ENOTDIR");
    // Gone with the process.
    process.listeners("exit").at(-1)?.call(process, 0);
    expect(existsSync(linked)).toBe(false);
  });

  it.skipIf(process.getuid?.() === 0)("finds the tools without writing anything", () => {
    const root = mkdtempSync(join(tmpdir(), "bk-pgtools-"));
    const cache = join(root, "cache");
    mkdirSync(cache, { mode: 0o500 });
    vi.stubEnv("XDG_CACHE_HOME", cache);
    vi.stubEnv("BRANCHKIT_PG_DIR", undefined);
    expect(localToolsIssue(3, tools(root, 3))).toBeNull();
    expect(readdirSync(cache)).toEqual([]);
  });
});
