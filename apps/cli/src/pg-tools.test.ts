import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import {
  installedToolMajors,
  localToolsIssue,
  majorOfTool,
  parsePgMajor,
  pgToolsRoot,
  runInstall,
  toolDirsByMajor,
  toolsIssue,
  versionedBinDirs,
} from "./pg-tools";
import { programsIn } from "./testing/on-path";

vi.mock("node:fs", async (original) => {
  const fs = await original<typeof import("node:fs")>();
  return { ...fs, existsSync: vi.fn(fs.existsSync), readdirSync: vi.fn(fs.readdirSync) };
});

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
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.mocked(existsSync).mockReset();
    vi.mocked(readdirSync).mockReset();
  });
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

  it("takes the folder in $BRANCHKIT_PG_DIR as it is, before any other", () => {
    const root = mkdtempSync(join(tmpdir(), "bk-pgtools-"));
    toolDir(root, "9/bin");
    toolDir(root, "10/bin");
    const env = { BRANCHKIT_PG_DIR: root };
    expect(pgToolsRoot(tools(join(root, "other"), 3), env)).toBe(root);
    expect(installedToolMajors(undefined, env)).toEqual([9, 10]);
    // Whoever set it chose: no advice about what is in it.
    vi.stubEnv("BRANCHKIT_PG_DIR", root);
    expect(localToolsIssue(18)).toBeNull();
  });

  it("drops the link of a version that is gone, and keeps to the user's own cache folder", () => {
    const root = mkdtempSync(join(tmpdir(), "bk-pgtools-"));
    vi.stubEnv("HOME", root);
    const cache = join(root, ".cache", "branchkit", "pg-tools");
    mkdirSync(join(cache, "2", "bin"), { recursive: true });
    mkdirSync(join(cache, "notes"));
    expect(pgToolsRoot(tools(root, 3), {})).toBe(cache);
    expect(readdirSync(cache)).toEqual(expect.arrayContaining(["3", "notes"]));
    expect(readdirSync(cache)).not.toContain("2");
  });

  describe("without any on this machine", () => {
    /** Nothing is found outside `root`, whatever this machine has. */
    const only = async (root: string): Promise<void> => {
      const fs = await vi.importActual<typeof import("node:fs")>("node:fs");
      vi.mocked(existsSync).mockImplementation((path) => String(path).startsWith(root) && fs.existsSync(path));
    };

    it("refuses, and says how to get them, for the server's version", async () => {
      const root = mkdtempSync(join(tmpdir(), "bk-pgtools-"));
      await only(root);
      vi.stubEnv("PATH", programsIn(join(root, "bin"), {}));
      vi.stubEnv("BRANCHKIT_PG_DIR", undefined);
      vi.stubEnv("XDG_CACHE_HOME", join(root, "cache"));
      expect(() => pgToolsRoot(undefined, {})).toThrow("pg_dump/pg_restore not found — install the Postgres client tools");
      expect(installedToolMajors(undefined, {})).toEqual([]);
      expect(localToolsIssue(null)).toBeNull();
      expect(localToolsIssue(17)).toMatchObject({ install: null, installed: [], serverMajor: 17 });
      vi.stubEnv("PATH", `${programsIn(join(root, "bin"), { brew: "" })}:/bin`);
      expect(localToolsIssue(17)).toMatchObject({ install: "brew install postgresql@17", installed: [] });
      // The folder that `init` saved.
      expect(localToolsIssue(17, tools(root, 17))).toBeNull();
      expect(localToolsIssue(18, join(root, "bin"))).toMatchObject({ installed: [17], serverMajor: 18 });
    });
  });

  it("knows where Homebrew, Postgres.app, Debian and Red Hat put each version", () => {
    const folders: Record<string, string[]> = {
      "/Applications/Postgres.app/Contents/Versions": ["17", "18", "latest"],
      "/opt/homebrew/opt": ["libpq", "postgresql", "postgresql@16", "postgresql@17"],
      "/usr": ["bin", "pgsql-15", "pgsql-old"],
      "/usr/lib/postgresql": ["13", "common"],
    };
    vi.mocked(readdirSync).mockImplementation(((path: string) => {
      if (folders[path] === undefined) {
        throw new Error("ENOENT");
      }
      return folders[path];
    }) as unknown as typeof readdirSync);
    expect(versionedBinDirs()).toEqual([
      "/opt/homebrew/opt/postgresql@16/bin",
      "/opt/homebrew/opt/postgresql@17/bin",
      "/opt/homebrew/opt/libpq/bin",
      "/usr/local/opt/libpq/bin",
      "/Applications/Postgres.app/Contents/Versions/17/bin",
      "/Applications/Postgres.app/Contents/Versions/18/bin",
      "/usr/lib/postgresql/13/bin",
      "/usr/pgsql-15/bin",
    ]);
  });

  it("passes over a pg_dump that doesn't run or says no version", () => {
    const root = mkdtempSync(join(tmpdir(), "bk-pgtools-"));
    const broken = programsIn(join(root, "broken"), { pg_dump: "exit 1", pg_restore: "" });
    const silent = programsIn(join(root, "silent"), { pg_dump: "", pg_restore: "" });
    expect([broken, silent, join(root, "nope")].map((dir) => majorOfTool(join(dir, "pg_dump")))).toEqual([null, null, null]);
    expect(toolDirsByMajor([broken, silent], majorOfTool)).toEqual(new Map());
  });
});

describe("runInstall", () => {
  const install = async (command: string): Promise<{ failure: string | null; said: string[] }> => {
    const said: string[] = [];
    const failure = await runInstall(command, (event) => said.push(event.data ?? "")).then(
      () => null,
      (error: Error) => error.message
    );
    return { failure, said };
  };

  it("says what the installer says last, from either stream", async () => {
    const long = "x".repeat(100);
    expect(await install("printf 'one\\ntwo\\n\\n'; sleep 0.1; printf '\\n'; sleep 0.1; echo '  three  ' >&2")).toEqual({
      failure: null,
      said: ["two", "three"],
    });
    expect((await install(`echo ${long}`)).said).toEqual([long.slice(0, 80)]);
  });

  it("fails with the command and how it ended, or with why it could not start", async () => {
    expect((await install("exit 3")).failure).toBe("exit 3 exited with code 3");
    vi.stubEnv("PATH", "/nowhere");
    try {
      expect((await install("exit 0")).failure).toBe("spawn sh ENOENT");
    } finally {
      vi.unstubAllEnvs();
    }
  });
});
