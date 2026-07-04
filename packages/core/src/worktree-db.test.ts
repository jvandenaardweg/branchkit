import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The module shells out to git/docker via child_process and reads TTY input via
// readline; both are replaced with in-memory doubles so the real orchestration
// runs deterministically without Docker.
vi.mock("node:child_process", () => ({
  execFileSync: vi.fn(),
  spawn: vi.fn(),
}));
vi.mock("node:readline/promises", () => ({
  createInterface: vi.fn(),
}));
// Partial mock: keep the real set-math (assessMigrationStatus / migrationsBehind)
// but stub the fs-reading listOnDiskMigrations so promote-safety is controllable.
vi.mock("./worktree-migrations", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./worktree-migrations")>();
  return { ...actual, listOnDiskMigrations: vi.fn() };
});

import { execFileSync, spawn } from "node:child_process";
import { createInterface } from "node:readline/promises";
import { fileURLToPath } from "node:url";
import { FakeShell } from "./testing/fake-shell";
import {
  assertNotProtected,
  assertPromoteSafe,
  assertSafeIdentifier,
  assertValidWorktreePath,
  backupBase,
  cloneViaDump,
  cloneViaTemplate,
  computeOrphans,
  confirmDestructive,
  createWorktreeDb,
  databaseExists,
  dockerExecArgs,
  dropBackupDb,
  dropDatabase,
  ensureHelperContainer,
  ensureWorktreeDb,
  getBranchForPath,
  getConnection,
  getMainWorktreeRoot,
  getWorktreeRoot,
  isMainModule,
  listAppliedMigrations,
  listOrphanDbs,
  listWorktreeBranches,
  listWorktreeDbs,
  main,
  parseArgs,
  parseDatabaseUrl,
  patchEnvDatabaseUrl,
  patchWorktreeEnv,
  promoteWorktreeDb,
  queryWorktreeDbNames,
  readDbMetaCli,
  readEnvLine,
  refreshSnapshot,
  replaceBaseAndSnapshot,
  resolveConnection,
  resolveName,
  restoreBackup,
  runSql,
  runSqlBatch,
  setDbComment,
  stopHelperContainer,
  streamDumpRestore,
  sweepOrphanDbs,
  syncSnapshotBeforeClone,
  timestamp,
} from "./worktree-db";
import { listOnDiskMigrations } from "./worktree-migrations";

const conn = { host: "localhost", password: "s3cr3t", port: "5432", user: "postgres" };

let shell: FakeShell;
let logSpy: ReturnType<typeof vi.spyOn>;
let warnSpy: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  vi.clearAllMocks();
  stopHelperContainer(); // clear any cached helper-container id from a prior test
  shell = new FakeShell();
  vi.mocked(execFileSync).mockImplementation(((file: string, args: string[]) => shell.execFileSync(file, args)) as never);
  vi.mocked(spawn).mockImplementation(((file: string, args: string[]) => shell.spawn(file, args)) as never);
  logSpy = vi.spyOn(console, "log").mockImplementation(() => undefined);
  warnSpy = vi.spyOn(console, "warn").mockImplementation(() => undefined);
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  vi.mocked(listOnDiskMigrations).mockResolvedValue([]);
});

afterEach(() => {
  stopHelperContainer();
  vi.restoreAllMocks();
});

/** Temp dir helper for the fs-touching functions (synchronous body). */
function withTmpDir(fn: (dir: string) => void): void {
  const dir = mkdtempSync(join(tmpdir(), "wt-db-test-"));
  try {
    fn(dir);
  } finally {
    rmSync(dir, { force: true, recursive: true });
  }
}

/** Async variant: the temp dir survives until the (awaited) body settles. */
async function withTmpDirAsync(fn: (dir: string) => Promise<void>): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "wt-db-test-"));
  try {
    await fn(dir);
  } finally {
    rmSync(dir, { force: true, recursive: true });
  }
}

describe("assertSafeIdentifier", () => {
  it("accepts plain identifiers", () => {
    expect(() => assertSafeIdentifier("db", "acme_dev_foo")).not.toThrow();
  });
  it.each([
    ["with space", "foo bar"],
    ["with dash", "foo-bar"],
    ["with quote", 'foo"bar'],
    ["with semicolon", "foo;drop"],
  ])("rejects %s", (_label, value) => {
    expect(() => assertSafeIdentifier("db", value)).toThrow(/invalid db/);
  });
  it("rejects an over-length identifier", () => {
    expect(() => assertSafeIdentifier("db", "a".repeat(64))).toThrow(/invalid db/);
  });
});

describe("parseDatabaseUrl", () => {
  it("extracts connection parts and defaults the port", () => {
    const { connection } = parseDatabaseUrl("postgres://alice:pw@db.example:5433/mydb");
    expect(connection).toEqual({ host: "db.example", password: "pw", port: "5433", user: "alice" });
  });
  it("defaults port to 5432 and user to postgres, and URL-decodes credentials", () => {
    const { connection } = parseDatabaseUrl("postgres://us%40er:p%40ss@localhost/db");
    expect(connection.port).toBe("5432");
    expect(connection.user).toBe("us@er");
    expect(connection.password).toBe("p@ss");
  });
  it("strips surrounding quotes", () => {
    const { connection } = parseDatabaseUrl('"postgres://u:p@localhost:5432/db"');
    expect(connection.host).toBe("localhost");
  });
});

describe(".env reading", () => {
  it("readEnvLine finds the DATABASE_URL line", () => {
    withTmpDir((dir) => {
      const envPath = join(dir, ".env");
      writeFileSync(envPath, "FOO=1\nDATABASE_URL=postgres://u:p@localhost:5432/db\nBAR=2\n");
      expect(readEnvLine(envPath).line).toContain("DATABASE_URL=");
    });
  });
  it("readEnvLine throws when DATABASE_URL is absent", () => {
    withTmpDir((dir) => {
      const envPath = join(dir, ".env");
      writeFileSync(envPath, "FOO=1\n");
      expect(() => readEnvLine(envPath)).toThrow(/DATABASE_URL not found/);
    });
  });
  it("getConnection parses the value from the file", () => {
    withTmpDir((dir) => {
      const envPath = join(dir, ".env");
      writeFileSync(envPath, "DATABASE_URL=postgres://u:pw@localhost:5432/db\n");
      expect(getConnection(envPath)).toMatchObject({ host: "localhost", user: "u" });
    });
  });
  it("resolveConnection prefers DATABASE_URL from the environment", () => {
    const prev = process.env.DATABASE_URL;
    process.env.DATABASE_URL = "postgres://envuser:pw@envhost:5432/db";
    try {
      expect(resolveConnection("/nonexistent").host).toBe("envhost");
    } finally {
      if (prev === undefined) {
        delete process.env.DATABASE_URL;
      } else {
        process.env.DATABASE_URL = prev;
      }
    }
  });
  it("resolveConnection falls back to the repo .env when the env var is empty", () => {
    const prev = process.env.DATABASE_URL;
    delete process.env.DATABASE_URL;
    withTmpDir((dir) => {
      writeFileSync(join(dir, ".env"), "DATABASE_URL=postgres://fileuser:pw@filehost:5432/db\n");
      expect(resolveConnection(dir).host).toBe("filehost");
    });
    if (prev !== undefined) {
      process.env.DATABASE_URL = prev;
    }
  });
});

describe("patchEnvDatabaseUrl", () => {
  it("rewrites the database name in place", () => {
    withTmpDir((dir) => {
      const envPath = join(dir, ".env");
      writeFileSync(envPath, "DATABASE_URL=postgres://u:p@localhost:5432/olddb\n");
      patchEnvDatabaseUrl(envPath, "acme_dev_x");
      expect(readFileSync(envPath, "utf8")).toContain("/acme_dev_x");
    });
  });
  it("preserves surrounding quotes and trailing content", () => {
    withTmpDir((dir) => {
      const envPath = join(dir, ".env");
      writeFileSync(envPath, 'DATABASE_URL="postgres://u:p@localhost:5432/olddb" # note\n');
      patchEnvDatabaseUrl(envPath, "newdb");
      const out = readFileSync(envPath, "utf8");
      expect(out).toContain('"postgres://u:p@localhost:5432/newdb"');
      expect(out).toContain("# note");
    });
  });
  it("preserves a CRLF line ending", () => {
    withTmpDir((dir) => {
      const envPath = join(dir, ".env");
      writeFileSync(envPath, "DATABASE_URL=postgres://u:p@localhost:5432/olddb\r\nOTHER=1\n");
      patchEnvDatabaseUrl(envPath, "newdb");
      const out = readFileSync(envPath, "utf8");
      expect(out).toMatch(/newdb"?\r\n/);
    });
  });
  it("does not interpret $ sequences in the value as replacement patterns", () => {
    withTmpDir((dir) => {
      const envPath = join(dir, ".env");
      writeFileSync(envPath, "DATABASE_URL=postgres://u:pa%24%24word@localhost:5432/olddb\n");
      patchEnvDatabaseUrl(envPath, "newdb");
      const out = readFileSync(envPath, "utf8");
      expect(out).toContain("pa%24%24word");
      expect(out).toContain("/newdb");
    });
  });
  it("throws when DATABASE_URL is missing", () => {
    withTmpDir((dir) => {
      const envPath = join(dir, ".env");
      writeFileSync(envPath, "FOO=1\n");
      expect(() => patchEnvDatabaseUrl(envPath, "newdb")).toThrow(/DATABASE_URL not found/);
    });
  });
});

describe("patchWorktreeEnv", () => {
  it("patches an existing .env", () => {
    withTmpDir((dir) => {
      writeFileSync(join(dir, ".env"), "DATABASE_URL=postgres://u:p@localhost:5432/olddb\n");
      patchWorktreeEnv(dir, "acme_dev_y");
      expect(readFileSync(join(dir, ".env"), "utf8")).toContain("acme_dev_y");
    });
  });
  it("logs guidance when no .env exists", () => {
    withTmpDir((dir) => {
      patchWorktreeEnv(dir, "acme_dev_z");
      expect(logSpy).toHaveBeenCalledWith(expect.stringContaining("no .env"));
    });
  });
});

describe("resolveName", () => {
  it("uses an explicit name argument", () => {
    expect(resolveName("mybranch", "/repo/main")).toBe("acme_dev_mybranch");
  });
  it("derives the name from the worktree branch", () => {
    shell.branchByPath.set("/repo/wt", "feature/login");
    expect(resolveName(undefined, "/repo/wt")).toBe("acme_dev_feature_login");
  });
  it("throws on detached HEAD with no explicit name", () => {
    shell.branchByPath.set("/repo/wt", "HEAD");
    expect(() => resolveName(undefined, "/repo/wt")).toThrow(/detached HEAD/);
  });
  it("warns but proceeds on the main branch", () => {
    shell.branchByPath.set("/repo/main", "main");
    resolveName(undefined, "/repo/main");
    expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('branch is "main"'));
  });
});

describe("parseArgs", () => {
  it("parses flags and the positional name", () => {
    expect(parseArgs(["myname", "--worktree", "/some/path", "--yes"])).toEqual({
      nameArg: "myname",
      repo: undefined,
      skipConfirm: true,
      worktree: "/some/path",
    });
  });
  it("parses --repo and leaves skipConfirm false by default", () => {
    const prev = process.env.PROMOTE_YES;
    delete process.env.PROMOTE_YES;
    expect(parseArgs(["--repo", "/r"])).toEqual({ nameArg: undefined, repo: "/r", skipConfirm: false, worktree: undefined });
    if (prev !== undefined) {
      process.env.PROMOTE_YES = prev;
    }
  });
  it("honors PROMOTE_YES=1 as skipConfirm", () => {
    const prev = process.env.PROMOTE_YES;
    process.env.PROMOTE_YES = "1";
    expect(parseArgs([]).skipConfirm).toBe(true);
    if (prev === undefined) {
      delete process.env.PROMOTE_YES;
    } else {
      process.env.PROMOTE_YES = prev;
    }
  });
});

describe("timestamp", () => {
  it("is 14 digits", () => {
    expect(timestamp()).toMatch(/^\d{14}$/);
  });
});

describe("helper container + dockerExecArgs", () => {
  it("starts the helper container once and caches it", () => {
    const id1 = ensureHelperContainer(conn);
    const id2 = ensureHelperContainer(conn);
    expect(id1).toBe("fake-helper-container");
    expect(id2).toBe(id1);
    expect(shell.execCalls.filter((c) => c.file === "docker" && c.args[0] === "run")).toHaveLength(1);
  });
  it("maps localhost to host.docker.internal and appends the db", () => {
    const args = dockerExecArgs(conn, "psql", ["-c", "SELECT 1"], "mydb");
    expect(args).toContain("host.docker.internal");
    expect(args[args.length - 1]).toBe("mydb");
  });
  it("maps 127.0.0.1 to host.docker.internal", () => {
    expect(dockerExecArgs({ ...conn, host: "127.0.0.1" }, "psql", [], "db")).toContain("host.docker.internal");
  });
  it("passes a non-local host through unchanged and can add -i", () => {
    const args = dockerExecArgs({ ...conn, host: "db.internal" }, "pg_restore", [], "", true);
    expect(args).toContain("db.internal");
    expect(args).toContain("-i");
    expect(args[args.length - 1]).not.toBe("");
  });
  it("stopHelperContainer removes the container and is safe to repeat", () => {
    ensureHelperContainer(conn);
    stopHelperContainer();
    stopHelperContainer();
    expect(shell.execCalls.filter((c) => c.file === "docker" && c.args[0] === "rm")).toHaveLength(1);
  });
});

describe("low-level SQL helpers", () => {
  it("runSql returns the query output", () => {
    shell.seed(["acme_development"]);
    expect(runSql(conn, "SELECT 1 FROM pg_database WHERE datname = 'acme_development';")).toBe("1");
  });
  it("runSqlBatch runs multiple statements in one session", () => {
    runSqlBatch(conn, [`CREATE DATABASE "a";`, `CREATE DATABASE "b";`]);
    expect(shell.dbs.has("a")).toBe(true);
    expect(shell.dbs.has("b")).toBe(true);
  });
  it("databaseExists reflects presence", () => {
    shell.seed(["exists_db"]);
    expect(databaseExists(conn, "exists_db")).toBe(true);
    expect(databaseExists(conn, "missing_db")).toBe(false);
  });
  it("listAppliedMigrations returns the applied list", () => {
    shell.setApplied("db1", ["20240101_a", "20240102_b"]);
    expect(listAppliedMigrations(conn, "db1")).toEqual(["20240101_a", "20240102_b"]);
  });
  it("listAppliedMigrations throws when the table is missing", () => {
    shell.seed(["db_no_table"]);
    shell.applied.set("db_no_table", "missing");
    expect(() => listAppliedMigrations(conn, "db_no_table")).toThrow();
  });
  it("dropDatabase refuses an unsafe name", () => {
    expect(() => dropDatabase(conn, "bad name")).toThrow(/invalid database name/);
  });
  it("dropDatabase drops an existing db", () => {
    shell.seed(["to_drop"]);
    dropDatabase(conn, "to_drop");
    expect(shell.dbs.has("to_drop")).toBe(false);
  });
  it("setDbComment escapes single quotes in the JSON", () => {
    shell.seed(["cdb"]);
    setDbComment(conn, "cdb", { note: "it's fine" });
    expect(readDbMetaCli(conn, "cdb")).toEqual({ note: "it's fine" });
  });
  it("readDbMetaCli returns {} for a db without a comment", () => {
    shell.seed(["nocomment"]);
    expect(readDbMetaCli(conn, "nocomment")).toEqual({});
  });
});

describe("assertNotProtected", () => {
  it("throws when the db is pinned", () => {
    shell.setComment("pinned", { protectedAt: "2026-01-01T00:00:00.000Z" });
    expect(() => assertNotProtected(conn, "pinned")).toThrow(/protected/);
  });
  it("passes when the db is not pinned", () => {
    shell.setComment("free", { clonedFrom: "snap" });
    expect(() => assertNotProtected(conn, "free")).not.toThrow();
  });
});

describe("cloneViaTemplate / cloneViaDump", () => {
  it("cloneViaTemplate drops the target then creates it from the template", () => {
    shell.setApplied("acme_snapshot", ["m1"]);
    shell.seed(["target"]);
    cloneViaTemplate(conn, "acme_snapshot", "target");
    expect(shell.dbs.has("target")).toBe(true);
    expect(shell.applied.get("target")).toEqual(["m1"]);
  });
  it("cloneViaTemplate rejects unsafe source/target names", () => {
    expect(() => cloneViaTemplate(conn, "bad src", "ok")).toThrow(/invalid source database/);
    expect(() => cloneViaTemplate(conn, "ok", "bad dst")).toThrow(/invalid target database/);
  });
  it("cloneViaDump recreates the target and streams the dump", async () => {
    shell.setApplied("acme_development", ["m1", "m2"]);
    await cloneViaDump(conn, "acme_development", "acme_snapshot");
    expect(shell.dbs.has("acme_snapshot")).toBe(true);
    expect(shell.spawnCalls.some((c) => c.args.includes("pg_dump"))).toBe(true);
  });
});

describe("streamDumpRestore", () => {
  it("resolves when both processes exit 0", async () => {
    shell.setApplied("src", ["m"]);
    await expect(streamDumpRestore(conn, "src", "dst")).resolves.toBeUndefined();
  });
  it("rejects when pg_dump exits non-zero", async () => {
    shell.dumpExit = 2;
    await expect(streamDumpRestore(conn, "src", "dst")).rejects.toThrow(/pg_dump exited/);
  });
  it("rejects when pg_restore exits non-zero", async () => {
    shell.restoreExit = 3;
    await expect(streamDumpRestore(conn, "src", "dst")).rejects.toThrow(/pg_restore exited/);
  });
  it("rejects when pg_dump errors", async () => {
    shell.dumpError = new Error("spawn dump ENOENT");
    await expect(streamDumpRestore(conn, "src", "dst")).rejects.toThrow(/ENOENT/);
  });
  it("rejects when pg_restore errors", async () => {
    shell.restoreError = new Error("spawn restore ENOENT");
    await expect(streamDumpRestore(conn, "src", "dst")).rejects.toThrow(/ENOENT/);
  });
});

describe("refreshSnapshot / backupBase", () => {
  it("refreshSnapshot rebuilds the snapshot and stamps it", async () => {
    shell.setApplied("acme_development", ["m1"]);
    await refreshSnapshot(conn);
    expect(shell.dbs.has("acme_snapshot")).toBe(true);
    expect(readDbMetaCli(conn, "acme_snapshot")).toHaveProperty("snapshotAt");
  });
  it("refreshSnapshot throws when base is missing", async () => {
    await expect(refreshSnapshot(conn)).rejects.toThrow(/does not exist/);
  });
  it("backupBase returns the timestamped backup name", async () => {
    shell.setApplied("acme_development", ["m1"]);
    const name = await backupBase(conn);
    expect(name).toMatch(/^acme_development_bak_\d{14}$/);
    expect(shell.dbs.has(name)).toBe(true);
  });
  it("backupBase throws when base is missing", async () => {
    await expect(backupBase(conn)).rejects.toThrow(/nothing to back up/);
  });
});

describe("dropBackupDb", () => {
  it("refuses a non-backup name", () => {
    expect(() => dropBackupDb(conn, "acme_dev_foo")).toThrow(/not a backup database/);
  });
  it("refuses base and snapshot", () => {
    expect(() => dropBackupDb(conn, "acme_development")).toThrow(/not a backup database/);
  });
  it("drops a real backup", () => {
    const name = "acme_development_bak_20260101000000";
    shell.seed([name]);
    dropBackupDb(conn, name);
    expect(shell.dbs.has(name)).toBe(false);
  });
});

describe("assertPromoteSafe", () => {
  const mainPath = "/repo/main";
  const wtPath = "/repo/wt";

  it("throws when applied migrations cannot be read", async () => {
    shell.seed(["src"]);
    shell.applied.set("src", "error");
    await expect(assertPromoteSafe(conn, "src", wtPath, mainPath)).rejects.toThrow(/could not read _prisma_migrations/);
  });
  it("passes when in sync", async () => {
    shell.setApplied("src", ["20240101_a"]);
    const spy = vi.spyOn(await import("./worktree-migrations"), "listOnDiskMigrations").mockResolvedValue(["20240101_a"]);
    await expect(assertPromoteSafe(conn, "src", wtPath, mainPath)).resolves.toBeUndefined();
    spy.mockRestore();
  });
  it("refuses when the source is ahead of main", async () => {
    shell.setApplied("src", ["20240101_a", "20240102_b"]);
    const spy = vi.spyOn(await import("./worktree-migrations"), "listOnDiskMigrations").mockResolvedValue(["20240101_a"]);
    await expect(assertPromoteSafe(conn, "src", wtPath, mainPath)).rejects.toThrow(/refusing to promote.*not on main/s);
    spy.mockRestore();
  });
  it("refuses when the source is behind main", async () => {
    shell.setApplied("src", ["20240101_a"]);
    const mod = await import("./worktree-migrations");
    const spy = vi
      .spyOn(mod, "listOnDiskMigrations")
      .mockImplementation(async (p: string) => (p === mainPath ? ["20240101_a", "20240102_b"] : ["20240101_a"]));
    await expect(assertPromoteSafe(conn, "src", wtPath, mainPath)).rejects.toThrow(/missing from/);
    spy.mockRestore();
  });
  it("refuses when there are pending on-disk migrations", async () => {
    shell.setApplied("src", ["20240101_a"]);
    const mod = await import("./worktree-migrations");
    const spy = vi
      .spyOn(mod, "listOnDiskMigrations")
      .mockImplementation(async (p: string) => (p === wtPath ? ["20240101_a", "20240103_c"] : ["20240101_a"]));
    await expect(assertPromoteSafe(conn, "src", wtPath, mainPath)).rejects.toThrow(/pending migration/);
    spy.mockRestore();
  });
});

describe("replaceBaseAndSnapshot", () => {
  it("throws when the preservation backup collides with the source timestamp", async () => {
    // A backup whose name equals the current timestamp-derived preservation name.
    const stamp = timestamp();
    const src = `acme_development_bak_${stamp}`;
    shell.setApplied("acme_development", ["m1"]);
    shell.seed([src]);
    await expect(
      replaceBaseAndSnapshot(conn, src, { baseMeta: { restoredFrom: src }, cloneBase: "template", opLabel: "restore" })
    ).rejects.toThrow(/shares the current timestamp/);
  });
  it("creates base directly when base does not exist (no preservation backup)", async () => {
    shell.setApplied("some_source", ["m1"]);
    await replaceBaseAndSnapshot(conn, "some_source", {
      baseMeta: { promotedFrom: "some_source" },
      cloneBase: "template",
      opLabel: "promote",
    });
    expect(shell.dbs.has("acme_development")).toBe(true);
    expect(shell.dbs.has("acme_snapshot")).toBe(true);
    expect(logSpy).toHaveBeenCalledWith(expect.stringContaining("does not exist"));
  });
});

describe("promoteWorktreeDb", () => {
  const mainPath = "/repo/main";
  const wtPath = "/repo/wt";

  it("throws when the source does not exist", async () => {
    await expect(
      promoteWorktreeDb({
        connection: conn,
        mainWorktreePath: mainPath,
        skipConfirm: true,
        source: "acme_dev_x",
        worktreePath: wtPath,
      })
    ).rejects.toThrow(/nothing to promote/);
  });
  it("refuses to promote base or snapshot onto itself", async () => {
    shell.seed(["acme_snapshot"]);
    await expect(
      promoteWorktreeDb({
        connection: conn,
        mainWorktreePath: mainPath,
        skipConfirm: true,
        source: "acme_snapshot",
        worktreePath: wtPath,
      })
    ).rejects.toThrow(/onto itself/);
  });
  it("promotes a safe source and stamps lastPromotedAt", async () => {
    shell.setApplied("acme_development", ["20240101_a"]);
    shell.setApplied("acme_dev_feature", ["20240101_a"]);
    shell.setComment("acme_dev_feature", { clonedFrom: "acme_snapshot" });
    shell.setApplied("acme_dev_feature", ["20240101_a"]);
    const spy = vi.spyOn(await import("./worktree-migrations"), "listOnDiskMigrations").mockResolvedValue(["20240101_a"]);
    await promoteWorktreeDb({
      connection: conn,
      mainWorktreePath: mainPath,
      skipConfirm: true,
      source: "acme_dev_feature",
      worktreePath: wtPath,
    });
    expect(readDbMetaCli(conn, "acme_dev_feature")).toHaveProperty("lastPromotedAt");
    expect(readDbMetaCli(conn, "acme_development")).toHaveProperty("promotedFrom", "acme_dev_feature");
    spy.mockRestore();
  });
});

describe("syncSnapshotBeforeClone", () => {
  it("builds the snapshot when it is missing", async () => {
    shell.setApplied("acme_development", ["m1"]);
    await syncSnapshotBeforeClone(conn);
    expect(shell.dbs.has("acme_snapshot")).toBe(true);
  });
  it("returns early when base is missing but snapshot exists", async () => {
    shell.seed(["acme_snapshot"]);
    await syncSnapshotBeforeClone(conn);
    // no refresh should have run (base missing) — snapshot untouched, no dump
    expect(shell.spawnCalls).toHaveLength(0);
  });
  it("refreshes when the snapshot drifted from base", async () => {
    shell.setApplied("acme_development", ["m1", "m2"]);
    shell.setApplied("acme_snapshot", ["m1"]);
    await syncSnapshotBeforeClone(conn);
    expect(shell.spawnCalls.some((c) => c.args.includes("pg_dump"))).toBe(true);
  });
  it("leaves the snapshot as-is when in sync", async () => {
    shell.setApplied("acme_development", ["m1"]);
    shell.setApplied("acme_snapshot", ["m1"]);
    await syncSnapshotBeforeClone(conn);
    expect(shell.spawnCalls).toHaveLength(0);
  });
  it("warns and proceeds when migrations cannot be compared", async () => {
    shell.setApplied("acme_development", ["m1"]);
    shell.seed(["acme_snapshot"]);
    shell.applied.set("acme_snapshot", "error");
    await syncSnapshotBeforeClone(conn);
    expect(warnSpy.mock.calls.flat().join(" ")).toContain("could not compare");
  });
});

describe("createWorktreeDb / ensureWorktreeDb", () => {
  beforeEach(() => {
    shell.setApplied("acme_development", ["m1"]);
    shell.setApplied("acme_snapshot", ["m1"]);
  });
  it("createWorktreeDb clones and stamps provenance", async () => {
    await withTmpDirAsync(async (dir) => {
      writeFileSync(join(dir, ".env"), "DATABASE_URL=postgres://u:p@localhost:5432/olddb\n");
      await createWorktreeDb(conn, dir, "acme_dev_new");
      expect(shell.dbs.has("acme_dev_new")).toBe(true);
      expect(readDbMetaCli(conn, "acme_dev_new")).toHaveProperty("clonedFrom", "acme_snapshot");
    });
  });
  it("ensureWorktreeDb skips cloning when the db already exists", async () => {
    shell.setComment("acme_dev_keep", { clonedFrom: "acme_snapshot" });
    await withTmpDirAsync(async (dir) => {
      await ensureWorktreeDb(conn, dir, "acme_dev_keep");
      expect(logSpy).toHaveBeenCalledWith(expect.stringContaining("already exists"));
    });
  });
  it("ensureWorktreeDb clones when the db is missing", async () => {
    await withTmpDirAsync(async (dir) => {
      await ensureWorktreeDb(conn, dir, "acme_dev_fresh");
      expect(shell.dbs.has("acme_dev_fresh")).toBe(true);
    });
  });
});

describe("list / orphans / sweep", () => {
  it("queryWorktreeDbNames returns dev-prefixed names only", () => {
    shell.seed(["acme_dev_a", "acme_dev_b", "acme_development", "unrelated"]);
    expect(queryWorktreeDbNames(conn)).toEqual(["acme_dev_a", "acme_dev_b"]);
  });
  it("listWorktreeDbs logs a friendly message when empty", () => {
    listWorktreeDbs(conn);
    expect(logSpy).toHaveBeenCalledWith(expect.stringContaining("no per-worktree databases"));
  });
  it("computeOrphans finds dev dbs with no matching branch", () => {
    shell.seed(["acme_dev_gone", "acme_dev_main"]);
    shell.porcelain = "worktree /repo/main\nbranch refs/heads/main\n";
    expect(computeOrphans(conn)).toEqual(["acme_dev_gone"]);
  });
  it("listOrphanDbs marks protected orphans", () => {
    shell.seed(["acme_dev_gone"]);
    shell.setComment("acme_dev_gone", { protectedAt: "2026-01-01T00:00:00.000Z" });
    shell.porcelain = "worktree /repo/main\nbranch refs/heads/main\n";
    listOrphanDbs(conn);
    expect(logSpy).toHaveBeenCalledWith(expect.stringContaining("(protected)"));
  });
  it("listOrphanDbs reports when there are none", () => {
    shell.porcelain = "worktree /repo/main\nbranch refs/heads/main\n";
    listOrphanDbs(conn);
    expect(logSpy).toHaveBeenCalledWith(expect.stringContaining("no orphaned databases"));
  });
  it("sweepOrphanDbs drops unprotected orphans and skips protected ones", async () => {
    shell.seed(["acme_dev_gone", "acme_dev_pinned"]);
    shell.setComment("acme_dev_pinned", { protectedAt: "2026-01-01T00:00:00.000Z" });
    shell.porcelain = "worktree /repo/main\nbranch refs/heads/main\n";
    await sweepOrphanDbs(conn, true);
    expect(shell.dbs.has("acme_dev_gone")).toBe(false);
    expect(shell.dbs.has("acme_dev_pinned")).toBe(true);
  });
  it("sweepOrphanDbs reports when there are none", async () => {
    shell.porcelain = "worktree /repo/main\nbranch refs/heads/main\n";
    await sweepOrphanDbs(conn, true);
    expect(logSpy).toHaveBeenCalledWith(expect.stringContaining("no orphaned databases"));
  });
});

describe("git helpers", () => {
  it("getWorktreeRoot returns the toplevel", () => {
    expect(getWorktreeRoot()).toBe("/repo/main");
  });
  it("getMainWorktreeRoot returns the first worktree entry", () => {
    shell.porcelain = "worktree /repo/primary\nbranch refs/heads/main\n\nworktree /repo/wt\nbranch refs/heads/f\n";
    expect(getMainWorktreeRoot()).toBe("/repo/primary");
  });
  it("listWorktreeBranches strips refs/heads and skips detached worktrees", () => {
    shell.porcelain =
      "worktree /repo/main\nbranch refs/heads/main\n\nworktree /repo/detached\n\nworktree /repo/wt\nbranch refs/heads/feature/x\n";
    expect(listWorktreeBranches()).toEqual(["main", "feature/x"]);
  });
  it("getBranchForPath returns the branch", () => {
    shell.branchByPath.set("/repo/wt", "feature/y");
    expect(getBranchForPath("/repo/wt")).toBe("feature/y");
  });
  it("assertValidWorktreePath throws for a missing path", () => {
    expect(() => assertValidWorktreePath("/definitely/not/here/xyz")).toThrow(/does not exist/);
  });
  it("assertValidWorktreePath throws when the path is not a git worktree", () => {
    withTmpDir((dir) => {
      shell.insideByPath.set(dir, "false");
      expect(() => assertValidWorktreePath(dir)).toThrow(/not a git worktree/);
    });
  });
  it("assertValidWorktreePath passes for a valid worktree", () => {
    withTmpDir((dir) => {
      shell.insideByPath.set(dir, "true");
      expect(() => assertValidWorktreePath(dir)).not.toThrow();
    });
  });
});

describe("confirmDestructive", () => {
  const origTTY = process.stdin.isTTY;
  afterEach(() => {
    Object.defineProperty(process.stdin, "isTTY", { configurable: true, value: origTTY });
  });
  it("throws in a non-interactive shell", async () => {
    Object.defineProperty(process.stdin, "isTTY", { configurable: true, value: false });
    await expect(confirmDestructive("promote", "danger")).rejects.toThrow(/non-interactive/);
  });
  it("accepts a yes answer", async () => {
    Object.defineProperty(process.stdin, "isTTY", { configurable: true, value: true });
    vi.mocked(createInterface).mockReturnValue({ close: vi.fn(), question: vi.fn().mockResolvedValue("y") } as never);
    await expect(confirmDestructive("promote", "danger")).resolves.toBe(true);
  });
  it("rejects a no answer", async () => {
    Object.defineProperty(process.stdin, "isTTY", { configurable: true, value: true });
    vi.mocked(createInterface).mockReturnValue({ close: vi.fn(), question: vi.fn().mockResolvedValue("n") } as never);
    await expect(confirmDestructive("promote", "danger")).resolves.toBe(false);
  });
});

describe("restoreBackup", () => {
  const mainPath = "/repo/main";
  it("refuses a non-backup name", async () => {
    await expect(restoreBackup(conn, "acme_dev_x", mainPath, true)).rejects.toThrow(/not a backup database/);
  });
  it("throws when the backup does not exist", async () => {
    await expect(restoreBackup(conn, "acme_development_bak_20260101000000", mainPath, true)).rejects.toThrow(/nothing to restore/);
  });
  it("restores a backup over base and snapshot", async () => {
    const backup = "acme_development_bak_20260101000000";
    shell.setApplied(backup, ["m1"]);
    shell.setApplied("acme_development", ["m1"]);
    const spy = vi.spyOn(await import("./worktree-migrations"), "listOnDiskMigrations").mockResolvedValue(["m1"]);
    await restoreBackup(conn, backup, mainPath, true);
    expect(readDbMetaCli(conn, "acme_development")).toHaveProperty("restoredFrom", backup);
    spy.mockRestore();
  });
  it("aborts when the user declines the confirmation", async () => {
    const backup = "acme_development_bak_20260101000000";
    shell.setApplied(backup, ["m1"]);
    Object.defineProperty(process.stdin, "isTTY", { configurable: true, value: true });
    vi.mocked(createInterface).mockReturnValue({ close: vi.fn(), question: vi.fn().mockResolvedValue("n") } as never);
    await restoreBackup(conn, backup, mainPath, false);
    expect(logSpy).toHaveBeenCalledWith(expect.stringContaining("aborted"));
  });
});

describe("main dispatch", () => {
  let exitSpy: ReturnType<typeof vi.spyOn>;
  const origArgv = process.argv;
  const origUrl = process.env.DATABASE_URL;

  beforeEach(() => {
    process.env.DATABASE_URL = "postgres://postgres:pw@localhost:5432/acme_development";
    exitSpy = vi.spyOn(process, "exit").mockImplementation(() => undefined as never);
  });
  afterEach(() => {
    process.argv = origArgv;
    if (origUrl === undefined) {
      delete process.env.DATABASE_URL;
    } else {
      process.env.DATABASE_URL = origUrl;
    }
  });

  function runMain(...args: string[]): Promise<void> {
    process.argv = ["node", "/repo/main/packages/core/src/worktree-db.ts", ...args];
    return main();
  }

  it("prints usage and exits 0 with no command", async () => {
    await runMain();
    expect(logSpy).toHaveBeenCalledWith(expect.stringContaining("usage: worktree-db"));
    expect(exitSpy).toHaveBeenCalledWith(0);
  });
  it("prints usage and exits 1 on an unknown command", async () => {
    await runMain("bogus");
    expect(exitSpy).toHaveBeenCalledWith(1);
  });
  it("lists worktree dbs", async () => {
    shell.seed(["acme_dev_a"]);
    await runMain("list");
    expect(logSpy).toHaveBeenCalledWith(expect.stringContaining("acme_dev_a"));
  });
  it("routes refresh", async () => {
    shell.setApplied("acme_development", ["m1"]);
    await runMain("refresh");
    expect(shell.dbs.has("acme_snapshot")).toBe(true);
  });
  it("requires a name for drop-backup", async () => {
    await expect(runMain("drop-backup")).rejects.toThrow(/name required/);
  });
  it("requires a name for restore-backup", async () => {
    await expect(runMain("restore-backup")).rejects.toThrow(/name required/);
  });
  it("routes create with an explicit name", async () => {
    shell.setApplied("acme_development", ["m1"]);
    shell.setApplied("acme_snapshot", ["m1"]);
    await runMain("create", "mybranch");
    expect(shell.dbs.has("acme_dev_mybranch")).toBe(true);
  });
  it("routes drop with an explicit name", async () => {
    shell.seed(["acme_dev_gone"]);
    await runMain("drop", "gone");
    expect(shell.dbs.has("acme_dev_gone")).toBe(false);
  });
  it("stops the helper container in the finally block", async () => {
    shell.setApplied("acme_development", ["m1"]);
    await runMain("refresh");
    expect(shell.execCalls.some((c) => c.file === "docker" && c.args[0] === "rm")).toBe(true);
  });
  it("validates an explicit --worktree path", async () => {
    await expect(runMain("list", "--worktree", "/no/such/worktree/path")).rejects.toThrow(/does not exist/);
  });
  it("routes backup", async () => {
    shell.setApplied("acme_development", ["m1"]);
    await runMain("backup");
    expect([...shell.dbs].some((d) => /acme_development_bak_\d{14}/.test(d))).toBe(true);
  });
  it("routes drop-backup with a name", async () => {
    const backup = "acme_development_bak_20260101000000";
    shell.seed([backup]);
    await runMain("drop-backup", backup);
    expect(shell.dbs.has(backup)).toBe(false);
  });
  it("routes restore-backup with a name", async () => {
    const backup = "acme_development_bak_20260101000000";
    shell.setApplied(backup, ["m1"]);
    shell.setApplied("acme_development", ["m1"]);
    await runMain("restore-backup", backup, "--yes");
    expect(readDbMetaCli(conn, "acme_development")).toHaveProperty("restoredFrom", backup);
  });
  it("routes ensure", async () => {
    shell.setApplied("acme_development", ["m1"]);
    shell.setApplied("acme_snapshot", ["m1"]);
    await runMain("ensure", "ensured");
    expect(shell.dbs.has("acme_dev_ensured")).toBe(true);
  });
  it("routes promote", async () => {
    shell.setApplied("acme_development", ["m1"]);
    shell.setApplied("acme_dev_feat", ["m1"]);
    vi.mocked(listOnDiskMigrations).mockResolvedValue(["m1"]);
    await runMain("promote", "feat", "--yes");
    expect(readDbMetaCli(conn, "acme_development")).toHaveProperty("promotedFrom", "acme_dev_feat");
  });
  it("routes orphans", async () => {
    shell.seed(["acme_dev_gone"]);
    shell.porcelain = "worktree /repo/main\nbranch refs/heads/main\n";
    await runMain("orphans");
    expect(logSpy).toHaveBeenCalledWith(expect.stringContaining("acme_dev_gone"));
  });
  it("routes sweep", async () => {
    shell.seed(["acme_dev_gone"]);
    shell.porcelain = "worktree /repo/main\nbranch refs/heads/main\n";
    await runMain("sweep", "--yes");
    expect(shell.dbs.has("acme_dev_gone")).toBe(false);
  });
});

describe("additional branch coverage", () => {
  const origTTY = process.stdin.isTTY;
  afterEach(() => {
    Object.defineProperty(process.stdin, "isTTY", { configurable: true, value: origTTY });
  });
  function setTTY(value: boolean): void {
    Object.defineProperty(process.stdin, "isTTY", { configurable: true, value });
  }

  it("getConnection throws when the DATABASE_URL value is empty", () => {
    withTmpDir((dir) => {
      const envPath = join(dir, ".env");
      writeFileSync(envPath, "DATABASE_URL=\n");
      expect(() => getConnection(envPath)).toThrow(/could not parse/);
    });
  });
  it("patchEnvDatabaseUrl throws when the value is unparseable", () => {
    withTmpDir((dir) => {
      const envPath = join(dir, ".env");
      writeFileSync(envPath, "DATABASE_URL=\n");
      expect(() => patchEnvDatabaseUrl(envPath, "newdb")).toThrow(/could not parse/);
    });
  });
  it("patchEnvDatabaseUrl preserves single quotes", () => {
    withTmpDir((dir) => {
      const envPath = join(dir, ".env");
      writeFileSync(envPath, "DATABASE_URL='postgres://u:p@localhost:5432/olddb'\n");
      patchEnvDatabaseUrl(envPath, "newdb");
      expect(readFileSync(envPath, "utf8")).toContain("'postgres://u:p@localhost:5432/newdb'");
    });
  });
  it("getWorktreeRoot passes -C when a repo dir is given", () => {
    expect(getWorktreeRoot("/some/repo")).toBe("/repo/main");
    const call = shell.execCalls.find((c) => c.file === "git" && c.args.includes("--show-toplevel"));
    expect(call?.args.slice(0, 2)).toEqual(["-C", "/some/repo"]);
  });
  it("getMainWorktreeRoot falls back to the toplevel when there is no worktree line", () => {
    shell.porcelain = "";
    expect(getMainWorktreeRoot()).toBe("/repo/main");
  });
  it("resolveName throws when the branch slugifies to empty", () => {
    expect(() => resolveName("---", "/repo/main")).toThrow(/could not derive/);
  });
  it("listOrphanDbs prints a bare name for an unprotected orphan", () => {
    shell.seed(["acme_dev_free"]);
    shell.porcelain = "worktree /repo/main\nbranch refs/heads/main\n";
    listOrphanDbs(conn);
    expect(logSpy).toHaveBeenCalledWith("acme_dev_free");
  });
  it("restoreBackup warns when the backup is behind main", async () => {
    const backup = "acme_development_bak_20260101000000";
    shell.setApplied(backup, ["m1"]);
    shell.setApplied("acme_development", ["m1"]);
    vi.mocked(listOnDiskMigrations).mockResolvedValue(["m1", "m2"]);
    await restoreBackup(conn, backup, "/repo/main", true);
    expect(warnSpy.mock.calls.flat().join(" ")).toContain("behind the main checkout");
  });
  it("promoteWorktreeDb aborts when the confirmation is declined", async () => {
    shell.setApplied("acme_development", ["m1"]);
    shell.setApplied("acme_dev_x", ["m1"]);
    vi.mocked(listOnDiskMigrations).mockResolvedValue(["m1"]);
    setTTY(true);
    vi.mocked(createInterface).mockReturnValue({ close: vi.fn(), question: vi.fn().mockResolvedValue("n") } as never);
    await promoteWorktreeDb({
      connection: conn,
      mainWorktreePath: "/repo/main",
      skipConfirm: false,
      source: "acme_dev_x",
      worktreePath: "/repo/wt",
    });
    expect(logSpy).toHaveBeenCalledWith(expect.stringContaining("aborted"));
    // base untouched (no promote happened)
    expect(readDbMetaCli(conn, "acme_development")).not.toHaveProperty("promotedFrom");
  });
  it("sweepOrphanDbs aborts when the confirmation is declined", async () => {
    shell.seed(["acme_dev_gone"]);
    shell.porcelain = "worktree /repo/main\nbranch refs/heads/main\n";
    setTTY(true);
    vi.mocked(createInterface).mockReturnValue({ close: vi.fn(), question: vi.fn().mockResolvedValue("no") } as never);
    await sweepOrphanDbs(conn, false);
    expect(shell.dbs.has("acme_dev_gone")).toBe(true);
    expect(logSpy).toHaveBeenCalledWith(expect.stringContaining("aborted"));
  });
  it("replaceBaseAndSnapshot reports a preserved backup when the replace fails", async () => {
    shell.setApplied("acme_development", ["m1"]); // base exists -> preservation backup is made
    // source "ghost" does not exist, so cloneViaTemplate(ghost -> base) fails
    await expect(
      replaceBaseAndSnapshot(conn, "ghost", { baseMeta: { restoredFrom: "ghost" }, cloneBase: "template", opLabel: "restore" })
    ).rejects.toThrow();
    const errors = vi.mocked(console.error).mock.calls.flat().join(" ");
    expect(errors).toContain("restore failed after preserving");
  });
  it("parseDatabaseUrl defaults the user to postgres when absent", () => {
    expect(parseDatabaseUrl("postgres://:pw@localhost:5432/db").connection.user).toBe("postgres");
  });
  it("parseArgs ignores an unrecognized flag", () => {
    expect(parseArgs(["--unknown", "myname"]).nameArg).toBe("myname");
  });
  it("restoreBackup proceeds silently when the backup migration history is unreadable", async () => {
    const backup = "acme_development_bak_20260101000000";
    shell.seed([backup]);
    shell.applied.set(backup, "error"); // listAppliedMigrations throws -> caught, restore proceeds
    shell.setApplied("acme_development", ["m1"]);
    vi.mocked(listOnDiskMigrations).mockResolvedValue(["m1"]);
    await restoreBackup(conn, backup, "/repo/main", true);
    expect(readDbMetaCli(conn, "acme_development")).toHaveProperty("restoredFrom", backup);
  });
  it("promoteWorktreeDb proceeds when the confirmation is accepted", async () => {
    shell.setApplied("acme_development", ["m1"]);
    shell.setApplied("acme_dev_ok", ["m1"]);
    vi.mocked(listOnDiskMigrations).mockResolvedValue(["m1"]);
    setTTY(true);
    vi.mocked(createInterface).mockReturnValue({ close: vi.fn(), question: vi.fn().mockResolvedValue("yes") } as never);
    await promoteWorktreeDb({
      connection: conn,
      mainWorktreePath: "/repo/main",
      skipConfirm: false,
      source: "acme_dev_ok",
      worktreePath: "/repo/wt",
    });
    expect(readDbMetaCli(conn, "acme_development")).toHaveProperty("promotedFrom", "acme_dev_ok");
  });
  it("promoteWorktreeDb warns but succeeds when stamping lastPromotedAt fails", async () => {
    shell.setApplied("acme_development", ["m1"]);
    shell.setApplied("acme_dev_stamp", ["m1"]);
    shell.failCommentDbs.add("acme_dev_stamp"); // only the source's stamp comment fails
    vi.mocked(listOnDiskMigrations).mockResolvedValue(["m1"]);
    await promoteWorktreeDb({
      connection: conn,
      mainWorktreePath: "/repo/main",
      skipConfirm: true,
      source: "acme_dev_stamp",
      worktreePath: "/repo/wt",
    });
    expect(warnSpy.mock.calls.flat().join(" ")).toContain("could not stamp lastPromotedAt");
    expect(readDbMetaCli(conn, "acme_development")).toHaveProperty("promotedFrom", "acme_dev_stamp");
  });
  it("sweepOrphanDbs proceeds when the confirmation is accepted", async () => {
    shell.seed(["acme_dev_gone"]);
    shell.porcelain = "worktree /repo/main\nbranch refs/heads/main\n";
    setTTY(true);
    vi.mocked(createInterface).mockReturnValue({ close: vi.fn(), question: vi.fn().mockResolvedValue("y") } as never);
    await sweepOrphanDbs(conn, false);
    expect(shell.dbs.has("acme_dev_gone")).toBe(false);
  });
  it("isMainModule is false when imported and true when it is the entry file", () => {
    const origArgv = process.argv;
    try {
      process.argv = ["node", "/some/other/file.ts"];
      expect(isMainModule()).toBe(false);
      process.argv = ["node"]; // no argv[1]
      expect(isMainModule()).toBe(false);
      process.argv = ["node", "/definitely/not/here/xyz.ts"]; // realpath throws -> caught -> false
      expect(isMainModule()).toBe(false);
      process.argv = ["node", fileURLToPath(new URL("./worktree-db.ts", import.meta.url))];
      expect(isMainModule()).toBe(true);
    } finally {
      process.argv = origArgv;
    }
  });
});
