import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { dropOwnToolsForTls, hasOwnTools, ownToolsDir, setOwnTools, toolsCache } from "./own-tools";
import { installedToolMajors, localToolsIssue, pgToolsRoot } from "./pg-tools";

let root: string;

/** A folder with tools that say to be of version `major`. */
function tools(name: string, major: number): string {
  const dir = join(root, name);
  mkdirSync(dir);
  for (const tool of ["pg_dump", "pg_restore"]) {
    writeFileSync(join(dir, tool), `#!/bin/sh\necho "${tool} (PostgreSQL) ${major}.0"\n`);
    chmodSync(join(dir, tool), 0o755);
  }
  return dir;
}

/** As the one-file build does it: from files that can be read, but not started. */
function bring(id: string, major: number): void {
  const dir = tools(`inside-${id}`, major);
  for (const tool of ["pg_dump", "pg_restore"]) {
    chmodSync(join(dir, tool), 0o444);
  }
  setOwnTools({ id, pg_dump: join(dir, "pg_dump"), pg_restore: join(dir, "pg_restore") });
}

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "bk-own-tools-")));
  vi.stubEnv("XDG_CACHE_HOME", join(root, "cache"));
  vi.stubEnv("BRANCHKIT_PG_DIR", undefined);
});

afterEach(() => {
  setOwnTools(null);
  vi.unstubAllEnvs();
});

describe("toolsCache", () => {
  it("is a folder for this process alone where the cache can't be written", () => {
    expect(toolsCache()).toBe(join(root, "cache", "branchkit"));
    expect(readdirSync(toolsCache())).toEqual([]);

    chmodSync(toolsCache(), 0o500);
    try {
      bring("a", 98);
      const other = toolsCache();
      expect(other).not.toContain(root);
      expect(toolsCache()).toBe(other);
      expect(statSync(other).mode & 0o777).toBe(0o700);
      expect(realpathSync(join(pgToolsRoot(), "98", "bin", "pg_dump"))).toBe(realpathSync(join(other, "own-tools", "a", "pg_dump")));
      expect(localToolsIssue(98)).toBeNull();
    } finally {
      chmodSync(join(root, "cache", "branchkit"), 0o700);
    }
  });
});

describe("ownToolsDir", () => {
  it("is null in a build without tools", () => {
    expect(hasOwnTools()).toBe(false);
    expect(ownToolsDir()).toBeNull();
    expect(readdirSync(root)).toEqual([]);
  });

  it("writes them once, where they can be started, and leaves nothing else behind", () => {
    bring("a", 19);
    const dir = ownToolsDir() as string;
    const written = statSync(join(dir, "pg_dump")).ino;

    expect(dir).toBe(join(root, "cache", "branchkit", "own-tools", "a"));
    expect(ownToolsDir()).toBe(dir);
    expect(readdirSync(dir).toSorted()).toEqual(["pg_dump", "pg_restore"]);
    expect(statSync(join(dir, "pg_dump"))).toMatchObject({ ino: written });
    expect(statSync(join(dir, "pg_restore")).mode & 0o777).toBe(0o755);
  });

  it("puts one back that was removed, and keeps those of another version", () => {
    bring("a", 19);
    const old = ownToolsDir() as string;
    rmSync(join(old, "pg_restore"));
    ownToolsDir();
    bring("b", 20);
    const next = ownToolsDir() as string;

    expect(readdirSync(old).toSorted()).toEqual(["pg_dump", "pg_restore"]);
    expect(readFileSync(join(old, "pg_dump"), "utf8")).toContain("19.0");
    expect(readFileSync(join(next, "pg_dump"), "utf8")).toContain("20.0");
  });

  it("is in ~/.cache without XDG_CACHE_HOME", () => {
    vi.stubEnv("XDG_CACHE_HOME", undefined);
    vi.stubEnv("HOME", root);
    bring("a", 19);

    expect(ownToolsDir()).toBe(join(root, ".cache", "branchkit", "own-tools", "a"));
  });
});

// Versions that nobody has installed, so the machine that runs this makes no difference.
describe("the tools a command gets", () => {
  const target = (major: number, extraDir?: string): string => realpathSync(join(pgToolsRoot(extraDir), String(major), "bin", "pg_dump"));

  it("are our own, whatever older ones the machine has", () => {
    vi.stubEnv("PATH", `${tools("machine", 97)}:/usr/bin:/bin`);
    bring("a", 98);

    expect(installedToolMajors()).toEqual([98]);
    expect(target(98)).toBe(join(root, "cache", "branchkit", "own-tools", "a", "pg_dump"));
    expect(localToolsIssue(13)).toBeNull();
    expect(localToolsIssue(98)).toBeNull();
  });

  it("are the machine's for a server that is newer than ours", () => {
    const machine = tools("machine", 99);
    vi.stubEnv("PATH", `${machine}:/usr/bin:/bin`);
    bring("a", 98);

    expect(installedToolMajors()).toEqual([98, 99]);
    expect(target(99)).toBe(join(machine, "pg_dump"));
    expect(localToolsIssue(99)).toBeNull();
    expect(localToolsIssue(100)?.message).toContain("Postgres 100 client tools (pg_dump/pg_restore) missing — only 98, 99 found");
  });

  it("are those of the folder that the user chose, before ours", () => {
    vi.stubEnv("PATH", "/usr/bin:/bin");
    const older = tools("older", 97);
    const same = tools("same", 98);
    bring("a", 98);

    expect(installedToolMajors(older)).toEqual([97, 98]);
    expect(target(97, older)).toBe(join(older, "pg_dump"));
    expect(target(98, same)).toBe(join(same, "pg_dump"));
  });

  it.each([
    ["postgres://me@db/shop?sslmode=require", undefined],
    ["postgres://me@db/shop?sslmode=verify-full", undefined],
    ["postgres://me@db/shop?sslmode=no-verify", undefined],
    ["postgres://me@db/shop?ssl=true", undefined],
    ["postgres://me@db/shop?ssl=true", "prefer"],
    ["postgres://me@db/shop?sslmode=require", "allow"],
    ["postgres://me@db/shop?sslmode=prefer&sslmode=require", undefined],
    ["postgres://me@db/shop", "require"],
  ])("are the machine's when the connection is encrypted, which ours can't do: %s, $PGSSLMODE %s", (url, mode) => {
    const machine = tools("machine", 98);
    vi.stubEnv("PATH", `${machine}:/usr/bin:/bin`);
    vi.stubEnv("PGSSLMODE", mode);
    bring("a", 98);
    const forOthers = pgToolsRoot();
    dropOwnToolsForTls(url);

    expect(hasOwnTools()).toBe(false);
    expect(target(98)).toBe(join(machine, "pg_dump"));
    // Another process at the same time keeps the ones it prepared.
    expect(realpathSync(join(forOthers, "98", "bin", "pg_dump"))).toContain("own-tools");
    expect(localToolsIssue(99)?.message).toContain(
      "missing (the ones inside Branchkit can't encrypt, which this connection asks for) — only"
    );
  });

  it.each([
    ["postgres://me@localhost/shop", undefined],
    ["postgres://me@localhost/shop?sslmode=disable", "require"],
    ["postgres://me@localhost/shop?sslmode=prefer", undefined],
    ["postgres://me@localhost/shop?sslmode=allow", undefined],
    ["postgres://me@localhost/shop", "prefer"],
  ])("are still ours when plain text is fine: %s, $PGSSLMODE %s", (url, mode) => {
    vi.stubEnv("PATH", "/usr/bin:/bin");
    vi.stubEnv("PGSSLMODE", mode);
    bring("a", 98);
    dropOwnToolsForTls(url);

    expect(target(98)).toContain("own-tools");
    expect(localToolsIssue(100)?.message).toContain("missing — only 98 found");
  });

  it("are only those of BRANCHKIT_PG_DIR when it is set", () => {
    bring("a", 98);
    mkdirSync(join(root, "97"));
    tools(join("97", "bin"), 97);
    vi.stubEnv("BRANCHKIT_PG_DIR", root);

    expect(pgToolsRoot()).toBe(root);
    expect(installedToolMajors()).toEqual([97]);
  });
});
