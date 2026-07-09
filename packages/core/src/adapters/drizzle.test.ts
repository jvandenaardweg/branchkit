import { createHash } from "node:crypto";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import type { PgConnector, SqlClient } from "../pg-ports";
import { FakePg } from "../testing/fake-pg";
import { assessMigrationStatus } from "../worktree-migrations";
import type { RefTreeReader } from "./adapter";
import { detectDrizzleMigrations, DRIZZLE_COMMANDS, DrizzleMigrationAdapter, findDrizzleMigrationsPath } from "./drizzle";

/** Connector whose single database returns a fixed query result (or throws). */
function fakeConnector(handler: (text: string) => Promise<{ rows: Record<string, unknown>[] }>): PgConnector {
  return {
    withClient<T>(_database: string, fn: (client: SqlClient) => Promise<T>): Promise<T> {
      const client: SqlClient = {
        query: <R extends Record<string, unknown>>(text: string) => handler(text) as unknown as Promise<{ rows: R[] }>,
      };
      return fn(client);
    },
  };
}

function sha256(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

async function writeJournal(
  dir: string,
  migrationsPath: string,
  entries: Array<{ idx: number; tag: string; when: number }>
): Promise<void> {
  await mkdir(join(dir, migrationsPath, "meta"), { recursive: true });
  await writeFile(join(dir, migrationsPath, "meta", "_journal.json"), JSON.stringify({ dialect: "postgresql", entries, version: "5" }));
}

async function writeSql(dir: string, migrationsPath: string, tag: string, sql: string): Promise<void> {
  await mkdir(join(dir, migrationsPath), { recursive: true });
  await writeFile(join(dir, migrationsPath, `${tag}.sql`), sql);
}

describe("DrizzleMigrationAdapter.listAppliedMigrations applied-mapping", () => {
  it("maps via created_at (the journal's `when`) even when the on-disk .sql was edited after apply", async () => {
    const root = await mkdtemp(join(tmpdir(), "pg-wt-"));
    await writeJournal(root, "drizzle", [{ idx: 0, tag: "0000_init", when: 1_719_400_000_000 }]);
    await writeSql(root, "drizzle", "0000_init", "CREATE TABLE a (id int);");

    const fake = new FakePg();
    fake.dbs.add("db");
    // The hash on record was computed before the file was edited, so it no longer
    // matches the current on-disk content — created_at must still resolve it.
    fake.drizzleApplied.set("db", [{ created_at: "1719400000000", hash: sha256("CREATE TABLE a (id int); -- edited after apply") }]);

    const adapter = new DrizzleMigrationAdapter();
    expect(await adapter.listAppliedMigrations(fake, "db", [root])).toEqual(["0000_init"]);
  });

  it("falls back to hash matching when a row's created_at isn't in any journal", async () => {
    const root = await mkdtemp(join(tmpdir(), "pg-wt-"));
    await writeJournal(root, "drizzle", [{ idx: 0, tag: "0000_init", when: 1_719_400_000_000 }]);
    await writeSql(root, "drizzle", "0000_init", "CREATE TABLE a (id int);");

    const fake = new FakePg();
    fake.dbs.add("db");
    fake.drizzleApplied.set("db", [{ created_at: "999999999999", hash: sha256("CREATE TABLE a (id int);") }]);

    const adapter = new DrizzleMigrationAdapter();
    expect(await adapter.listAppliedMigrations(fake, "db", [root])).toEqual(["0000_init"]);
  });

  it("returns the raw hash for a row matching neither created_at nor hash, and assessMigrationStatus treats it as ahead", async () => {
    const rawHash = sha256("unknown migration content");
    const fake = new FakePg();
    fake.dbs.add("db");
    fake.drizzleApplied.set("db", [{ created_at: "1", hash: rawHash }]);

    const adapter = new DrizzleMigrationAdapter();
    const applied = await adapter.listAppliedMigrations(fake, "db", []);
    expect(applied).toEqual([rawHash]);

    const assessment = assessMigrationStatus({ applied, dbExists: true, mainOnDisk: ["0000_init"], worktreeOnDisk: ["0000_init"] });
    expect(assessment.state).toBe("ahead");
    expect(assessment.promotable).toBe(false);
  });

  it("prefers the earlier journalDir's tag when two dirs map the same created_at differently", async () => {
    const dirA = await mkdtemp(join(tmpdir(), "pg-wt-"));
    const dirB = await mkdtemp(join(tmpdir(), "pg-wt-"));
    await writeJournal(dirA, "drizzle", [{ idx: 0, tag: "0000_from_a", when: 1_719_400_000_000 }]);
    await writeJournal(dirB, "drizzle", [{ idx: 0, tag: "0000_from_b", when: 1_719_400_000_000 }]);

    const fake = new FakePg();
    fake.dbs.add("db");
    fake.drizzleApplied.set("db", [{ created_at: "1719400000000", hash: "irrelevant" }]);

    const adapter = new DrizzleMigrationAdapter();
    expect(await adapter.listAppliedMigrations(fake, "db", [dirA, dirB])).toEqual(["0000_from_a"]);
  });

  it("returns raw hashes when no journalDirs are passed", async () => {
    const fake = new FakePg();
    fake.dbs.add("db");
    fake.drizzleApplied.set("db", [{ created_at: "1", hash: "abc123" }]);
    const adapter = new DrizzleMigrationAdapter();
    expect(await adapter.listAppliedMigrations(fake, "db")).toEqual(["abc123"]);
  });
});

describe("DrizzleMigrationAdapter.listAppliedMigrations error mapping", () => {
  it("treats a missing __drizzle_migrations table (42P01) as no migrations applied", async () => {
    const adapter = new DrizzleMigrationAdapter();
    const connector = fakeConnector(() => {
      const err = new Error("no table") as Error & { code: string };
      err.code = "42P01";
      return Promise.reject(err);
    });
    expect(await adapter.listAppliedMigrations(connector, "db")).toEqual([]);
  });

  it("treats a missing drizzle schema (3F000) as no migrations applied", async () => {
    const adapter = new DrizzleMigrationAdapter();
    const connector = fakeConnector(() => {
      const err = new Error("no schema") as Error & { code: string };
      err.code = "3F000";
      return Promise.reject(err);
    });
    expect(await adapter.listAppliedMigrations(connector, "db")).toEqual([]);
  });

  it("returns null (unknown) on any other error", async () => {
    const adapter = new DrizzleMigrationAdapter();
    const connector = fakeConnector(() => Promise.reject(new Error("connection refused")));
    expect(await adapter.listAppliedMigrations(connector, "db")).toBeNull();
  });
});

describe("DrizzleMigrationAdapter.listOnDiskMigrations", () => {
  it("lists tags in idx order even when journal entries are listed out of order", async () => {
    const root = await mkdtemp(join(tmpdir(), "pg-wt-"));
    await writeJournal(root, "drizzle", [
      { idx: 1, tag: "0001_second", when: 2 },
      { idx: 0, tag: "0000_first", when: 1 },
    ]);
    const adapter = new DrizzleMigrationAdapter();
    expect(await adapter.listOnDiskMigrations(root)).toEqual(["0000_first", "0001_second"]);
  });

  it("returns [] when the journal is missing", async () => {
    const adapter = new DrizzleMigrationAdapter();
    expect(await adapter.listOnDiskMigrations("/no/such/worktree")).toEqual([]);
  });

  it("returns [] for corrupt JSON", async () => {
    const root = await mkdtemp(join(tmpdir(), "pg-wt-"));
    await mkdir(join(root, "drizzle", "meta"), { recursive: true });
    await writeFile(join(root, "drizzle", "meta", "_journal.json"), "{not json");
    const adapter = new DrizzleMigrationAdapter();
    expect(await adapter.listOnDiskMigrations(root)).toEqual([]);
  });

  it("drops journal tags that fail the shared traversal defense", async () => {
    // Parsed tags become file paths (`<tag>.sql` in the applied-mapping hash fallback),
    // so a crafted journal must not be able to point a read outside the migrations dir.
    const root = await mkdtemp(join(tmpdir(), "pg-wt-"));
    await writeJournal(root, "drizzle", [
      { idx: 0, tag: "0000_ok", when: 1 },
      { idx: 1, tag: "../../../etc/passwd", when: 2 },
    ]);
    const adapter = new DrizzleMigrationAdapter();
    expect(await adapter.listOnDiskMigrations(root)).toEqual(["0000_ok"]);
  });
});

describe("DrizzleMigrationAdapter.migrationsDir + readMigrationSql", () => {
  it("resolves the migrations dir under the worktree", () => {
    const adapter = new DrizzleMigrationAdapter("drizzle");
    expect(adapter.migrationsDir("/wt")).toBe(join("/wt", "drizzle"));
  });

  it("reads a <tag>.sql file's content", async () => {
    const root = await mkdtemp(join(tmpdir(), "pg-wt-"));
    await writeSql(root, "drizzle", "0000_init", 'CREATE TABLE "users" (id int);');
    const adapter = new DrizzleMigrationAdapter();
    expect(await adapter.readMigrationSql(root, "0000_init")).toBe('CREATE TABLE "users" (id int);');
  });

  it("returns null for a missing .sql file", async () => {
    const root = await mkdtemp(join(tmpdir(), "pg-wt-"));
    const adapter = new DrizzleMigrationAdapter();
    expect(await adapter.readMigrationSql(root, "0000_init")).toBeNull();
  });

  it("rejects unsafe, non-tag, or raw-hash names without reading", async () => {
    const adapter = new DrizzleMigrationAdapter();
    const rawHash = sha256("some migration content");
    for (const bad of ["../../etc/passwd", "foo", "0000_ok/../../x", "", rawHash]) {
      expect(await adapter.readMigrationSql("/wt", bad)).toBeNull();
    }
  });
});

describe("detectDrizzleMigrations", () => {
  it("returns true when the __drizzle_migrations table exists (even empty)", async () => {
    const fake = new FakePg();
    fake.dbs.add("db");
    fake.drizzleApplied.set("db", []);
    expect(await detectDrizzleMigrations(fake, "db")).toBe(true);
  });

  it("returns false when the table is missing (42P01)", async () => {
    const fake = new FakePg();
    fake.dbs.add("db");
    fake.drizzleApplied.set("db", "missing");
    expect(await detectDrizzleMigrations(fake, "db")).toBe(false);
  });

  it("returns false when the drizzle schema is missing (3F000)", async () => {
    const connector = fakeConnector(() => {
      const err = new Error("no schema") as Error & { code: string };
      err.code = "3F000";
      return Promise.reject(err);
    });
    expect(await detectDrizzleMigrations(connector, "db")).toBe(false);
  });

  it("rethrows any other error", async () => {
    const fake = new FakePg();
    fake.dbs.add("db");
    fake.drizzleApplied.set("db", "error");
    await expect(detectDrizzleMigrations(fake, "db")).rejects.toThrow("connection lost");
  });
});

describe("findDrizzleMigrationsPath", () => {
  it("finds a nested migrations dir by its meta/_journal.json", async () => {
    const root = await mkdtemp(join(tmpdir(), "pg-wt-"));
    await writeJournal(root, "packages/db/drizzle", []);
    expect(findDrizzleMigrationsPath(root)).toBe("packages/db/drizzle");
  });

  it("returns null when the repo has no migrations dir", async () => {
    const root = await mkdtemp(join(tmpdir(), "pg-wt-"));
    await mkdir(join(root, "src/lib"), { recursive: true });
    expect(findDrizzleMigrationsPath(root)).toBeNull();
  });

  it("does not match a meta dir without _journal.json", async () => {
    const root = await mkdtemp(join(tmpdir(), "pg-wt-"));
    await mkdir(join(root, "drizzle", "meta"), { recursive: true });
    expect(findDrizzleMigrationsPath(root)).toBeNull();
  });
});

describe("DRIZZLE_COMMANDS", () => {
  it("maps migrate/push to the two npx commands", () => {
    expect(DRIZZLE_COMMANDS.migrate).toBe("npx drizzle-kit migrate");
    expect(DRIZZLE_COMMANDS.push).toBe("npx drizzle-kit push");
  });
});

describe("DrizzleMigrationAdapter migrate command + paths", () => {
  it("defaults to `drizzle-kit migrate`", () => {
    expect(new DrizzleMigrationAdapter().migrateCommand).toBe("npx drizzle-kit migrate");
  });

  it("maps each strategy to its shell command", () => {
    expect(new DrizzleMigrationAdapter("drizzle", "migrate").migrateCommand).toBe("npx drizzle-kit migrate");
    expect(new DrizzleMigrationAdapter("drizzle", "push").migrateCommand).toBe("npx drizzle-kit push");
  });

  it("mirrors the migrations path as migrationsRelativePath", () => {
    expect(new DrizzleMigrationAdapter("custom/drizzle").migrationsRelativePath).toBe("custom/drizzle");
  });
});

describe("DrizzleMigrationAdapter.listMigrationsOnRef", () => {
  it("parses a journal returned by readTreeFile and never calls listTreeDirectories", async () => {
    const adapter = new DrizzleMigrationAdapter("drizzle");
    let listTreeDirectoriesCalled = false;
    const reader: RefTreeReader = {
      listTreeDirectories: () => {
        listTreeDirectoriesCalled = true;
        return Promise.resolve([]);
      },
      readTreeFile: (repoDir, ref, filePath) => {
        expect(repoDir).toBe("/repo");
        expect(ref).toBe("origin/main");
        expect(filePath).toBe("drizzle/meta/_journal.json");
        return Promise.resolve(
          JSON.stringify({
            entries: [
              { idx: 1, tag: "0001_b", when: 2 },
              { idx: 0, tag: "0000_a", when: 1 },
            ],
          })
        );
      },
    };
    expect(await adapter.listMigrationsOnRef(reader, "/repo", "origin/main")).toEqual(["0000_a", "0001_b"]);
    expect(listTreeDirectoriesCalled).toBe(false);
  });

  it("returns [] when readTreeFile returns null", async () => {
    const adapter = new DrizzleMigrationAdapter("drizzle");
    const reader: RefTreeReader = {
      listTreeDirectories: () => Promise.resolve([]),
      readTreeFile: () => Promise.resolve(null),
    };
    expect(await adapter.listMigrationsOnRef(reader, "/repo", "origin/main")).toEqual([]);
  });
});
