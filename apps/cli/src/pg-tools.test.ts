import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import { installedToolMajors, localToolsIssue, parsePgMajor, pgToolsRoot, toolDirsByMajor, toolsIssue } from "./pg-tools";
import { fakeTools } from "./testing/fake-tools";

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
  it("accepts tools of the server's major, or newer ones", () => {
    expect(toolsIssue([16, 18], 16, true)).toBeNull();
    expect(toolsIssue([18, 19], 16, true)).toBeNull();
    expect(toolsIssue([19], 17, true)).toBeNull();
    expect(toolsIssue([18], null, true)).toBeNull();
  });

  it("flags tools older than the server", () => {
    expect(toolsIssue([14, 16], 18, true)).toMatchObject({
      found: "only 14, 16 found",
      install: "brew install postgresql@18",
      serverMajor: 18,
    });
    expect(toolsIssue([14, 16], 18, true)?.message).toContain("only 14, 16 found. A copy needs that version or a newer one");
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
  const tools = (dir: string, major: number): string => fakeTools(join(dir, "bin"), major);
  /** For a server whose version is not known. */
  const using = (dir?: string) => ({ dir, serverMajor: null, url: null });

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
    expect(installedToolMajors(using(), {})).toContain(3);
    vi.stubEnv("PATH", `${wrapped}:/usr/bin:/bin`);
    expect(installedToolMajors(using(), {})).not.toContain(4);
  });

  it("links them in a folder for each set, leaving nothing else behind", () => {
    const root = mkdtempSync(join(tmpdir(), "bk-pgtools-"));
    const env = { XDG_CACHE_HOME: join(root, "cache") };
    const linked = (dir: string): string => realpathSync(join(pgToolsRoot(using(dir), env), "3", "bin", "pg_dump"));
    const old = tools(join(root, "old"), 3);
    const other = tools(join(root, "new"), 3);

    const before = pgToolsRoot(using(old), env);
    expect(linked(other)).toBe(realpathSync(join(other, "pg_dump")));
    // A Branchkit that still runs with the first set keeps it.
    expect(pgToolsRoot(using(old), env)).toBe(before);
    expect(linked(old)).toBe(realpathSync(join(old, "pg_dump")));
    expect(readdirSync(join(before, "3", "bin")).toSorted()).toEqual(["pg_dump", "pg_restore"]);

    rmSync(join(before, "3", "bin", "pg_dump"));
    expect(linked(old)).toBe(realpathSync(join(old, "pg_dump")));
  });

  it.skipIf(process.getuid?.() === 0)("uses what is in a cache that can only be read, down to every folder in it", () => {
    const root = mkdtempSync(join(tmpdir(), "bk-pgtools-"));
    const env = { XDG_CACHE_HOME: join(root, "cache") };
    const made = tools(join(root, "installed"), 3);
    const linked = pgToolsRoot(using(made), env);
    const bin = join(linked, "3", "bin");

    chmodSync(bin, 0o500);
    try {
      expect(pgToolsRoot(using(made), env)).toBe(linked);
      chmodSync(bin, 0o700);
      rmSync(join(bin, "pg_dump"));
      chmodSync(bin, 0o500);
      const elsewhere = pgToolsRoot(using(made), env);
      expect(elsewhere).not.toContain(root);
      expect(realpathSync(join(elsewhere, "3", "bin", "pg_dump"))).toBe(realpathSync(join(made, "pg_dump")));
    } finally {
      chmodSync(bin, 0o700);
    }
  });

  // Root can write anywhere.
  it.skipIf(process.getuid?.() === 0)("links them in a temporary directory when the cache can't be written, as in a sandbox", () => {
    const root = mkdtempSync(join(tmpdir(), "bk-pgtools-"));
    const cache = join(root, "cache");
    mkdirSync(cache, { mode: 0o500 });
    const made = tools(join(root, "installed"), 3);
    const linked = pgToolsRoot(using(made), { XDG_CACHE_HOME: cache });

    expect(linked.startsWith(join(tmpdir(), "branchkit-"))).toBe(true);
    expect(statSync(dirname(linked)).mode & 0o777).toBe(0o700);
    expect(realpathSync(join(linked, "3", "bin", "pg_dump"))).toBe(realpathSync(join(made, "pg_dump")));
    // Once per process, and any other problem is reported.
    expect(pgToolsRoot(using(made), { XDG_CACHE_HOME: cache })).toBe(linked);
    writeFileSync(join(root, "file"), "");
    expect(() => pgToolsRoot(using(made), { XDG_CACHE_HOME: join(root, "file") })).toThrow("ENOTDIR");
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
    expect(localToolsIssue({ ...using(tools(root, 3)), serverMajor: 3 })).toBeNull();
    expect(readdirSync(cache)).toEqual([]);
  });
});
