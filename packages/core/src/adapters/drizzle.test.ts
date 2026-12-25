import { createHash } from "node:crypto";
import { mkdir, mkdtemp, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { beforeEach, describe, expect, it } from "vitest";

import { FakePg, fakeConnector } from "../testing/fake-pg";
import { assessMigrationStatus } from "../worktree-migrations";
import type { DirEntry, RefTreeReader } from "./adapter";
import {
  clearDrizzleAdapterCaches,
  detectDrizzleMigrations,
  DRIZZLE_COMMANDS,
  DrizzleMigrationAdapter,
  findDrizzleMigrationsPath,
} from "./drizzle";

beforeEach(() => {
  clearDrizzleAdapterCaches();
});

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

    const assessment = assessMigrationStatus({ applied, mainOnDisk: ["0000_init"], worktreeOnDisk: ["0000_init"] });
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

  it("guards a promote", () => {
    expect(new DrizzleMigrationAdapter().guardsPromote).toBe(true);
  });

  it("takes no notice of a checkout without a journal", async () => {
    const root = await mkdtemp(join(tmpdir(), "pg-wt-"));
    await writeJournal(root, "drizzle", [{ idx: 0, tag: "0000_init", when: 1 }]);
    const fake = new FakePg();
    fake.dbs.add("db");
    fake.drizzleApplied.set("db", [{ created_at: "1", hash: "x" }]);
    expect(await new DrizzleMigrationAdapter().listAppliedMigrations(fake, "db", ["/no/such/worktree", root])).toEqual(["0000_init"]);
  });

  it("reads the migrations themselves only when a row is not in a journal", async () => {
    const root = await mkdtemp(join(tmpdir(), "pg-wt-"));
    await writeJournal(root, "drizzle", [
      { idx: 0, tag: "0000_init", when: 1 },
      { idx: 1, tag: "0001_same", when: 2 },
      { idx: 2, tag: "0002_twin", when: 3 },
    ]);
    // Two migrations with one text: the first one gets the row, in the order of the journal.
    for (const tag of ["0001_same", "0002_twin"]) {
      await writeSql(root, "drizzle", tag, "SELECT 1;");
    }
    const fake = new FakePg();
    fake.dbs.add("db");
    fake.drizzleApplied.set("db", [
      { created_at: "1", hash: "edited" },
      { created_at: "9", hash: sha256("SELECT 1;") },
    ]);
    expect(await new DrizzleMigrationAdapter().listAppliedMigrations(fake, "db", [root])).toEqual(["0000_init", "0001_same"]);
  });

  it("names a row that only the journal on a ref has, after those of the checkouts", async () => {
    const root = await mkdtemp(join(tmpdir(), "pg-wt-"));
    await writeJournal(root, "drizzle", [{ idx: 0, tag: "0000_init", when: 1 }]);
    const fake = new FakePg();
    fake.dbs.add("db");
    fake.drizzleApplied.set("db", [
      { created_at: "1", hash: "x" },
      { created_at: "2", hash: "y" },
    ]);
    const entries = [
      { idx: 0, tag: "0000_other", when: 1 },
      { idx: 1, tag: "0001_sale", when: 2 },
    ];
    const reader: RefTreeReader = {
      listTreeDirectories: () => Promise.resolve([]),
      readTreeFile: () => Promise.resolve(JSON.stringify({ entries })),
    };
    expect(await new DrizzleMigrationAdapter().listAppliedMigrations(fake, "db", [root], { reader, ref: "main", repoDir: root })).toEqual([
      "0000_init",
      "0001_sale",
    ]);
  });

  it("returns raw hashes when no journalDirs are passed", async () => {
    const fake = new FakePg();
    fake.dbs.add("db");
    fake.drizzleApplied.set("db", [{ created_at: "1", hash: "abc123" }]);
    const adapter = new DrizzleMigrationAdapter();
    expect(await adapter.listAppliedMigrations(fake, "db")).toEqual(["abc123"]);
  });
});

describe("DrizzleMigrationAdapter.listPassedOver", () => {
  it("lists what is older than the newest migration of a database, with how Drizzle would have noted it", async () => {
    const [root, other] = [await mkdtemp(join(tmpdir(), "pg-wt-")), await mkdtemp(join(tmpdir(), "pg-wt-"))];
    await writeJournal(root, "db/drizzle", [
      { idx: 0, tag: "0000_init", when: 10 },
      { idx: 1, tag: "0001_sale", when: 20 },
      { idx: 2, tag: "0002_gone", when: 25 },
      { idx: 3, tag: "0003_cart", when: 40 },
    ]);
    await writeSql(root, "db/drizzle", "0001_sale", "CREATE TABLE sale ();");
    await writeSql(root, "db/drizzle", "0003_cart", "CREATE TABLE cart ();");
    // Another checkout can have a migration that the first one lacks.
    await writeJournal(other, "db/drizzle", [
      { idx: 0, tag: "0001_sale", when: 21 },
      { idx: 1, tag: "0001_tax", when: 22 },
    ]);
    await writeSql(other, "db/drizzle", "0001_sale", "CREATE TABLE other_sale ();");
    await writeSql(other, "db/drizzle", "0001_tax", "CREATE TABLE tax ();");
    const fake = new FakePg();
    fake.dbs.add("db");
    fake.dbs.add("empty");
    fake.drizzleApplied.set("db", [
      { created_at: "10", hash: "a" },
      { created_at: "30", hash: "b" },
    ]);
    const adapter = new DrizzleMigrationAdapter("db/drizzle");
    const names = ["0001_sale", "0001_tax", "0002_gone", "0003_cart"];
    const record = (sql: string, when: number): string =>
      `INSERT INTO drizzle.__drizzle_migrations (hash, created_at) VALUES ('${sha256(sql)}', ${when})`;
    expect(await adapter.listPassedOver(fake, "db", names, [root, "/no/such/worktree", other])).toEqual([
      { file: "db/drizzle/0001_sale.sql", name: "0001_sale", record: record("CREATE TABLE sale ();", 20) },
      { file: "db/drizzle/0001_tax.sql", name: "0001_tax", record: record("CREATE TABLE tax ();", 22) },
    ]);
    expect(await adapter.listPassedOver(fake, "empty", names, [root])).toEqual([]);
    const missing = fakeConnector(() => {
      throw Object.assign(new Error("relation does not exist"), { code: "42P01" });
    });
    expect(await adapter.listPassedOver(missing, "db", names, [root])).toEqual([]);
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

describe("DrizzleMigrationAdapter.hasMigrationsSource", () => {
  it("is true only when the journal is present and parseable", async () => {
    const root = await mkdtemp(join(tmpdir(), "pg-wt-"));
    const adapter = new DrizzleMigrationAdapter();
    expect(await adapter.hasMigrationsSource(root)).toBe(false);
    await writeJournal(root, "drizzle", []);
    expect(await adapter.hasMigrationsSource(root)).toBe(true);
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

  it("reads what it can of a journal that somebody edited", async () => {
    const root = await mkdtemp(join(tmpdir(), "pg-wt-"));
    const adapter = new DrizzleMigrationAdapter();
    await mkdir(join(root, "drizzle", "meta"), { recursive: true });
    const read = async (journal: unknown): Promise<string[]> => {
      clearDrizzleAdapterCaches();
      await writeFile(join(root, "drizzle", "meta", "_journal.json"), JSON.stringify(journal));
      return adapter.listOnDiskMigrations(root);
    };
    for (const journal of [null, 12, "entries", [], {}, { entries: {} }, { entries: null }]) {
      expect(await read(journal), JSON.stringify(journal)).toEqual([]);
    }
    const good = { idx: 0, tag: "0000_ok", when: 1 };
    const bad = [null, 7, "0001_x", {}, { ...good, tag: 1 }, { ...good, when: "1" }, { ...good, idx: "0" }, { tag: "0002_x" }];
    expect(await read({ entries: [...bad, good, ...bad] })).toEqual(["0000_ok"]);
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

describe("drizzle adapter module caches", () => {
  // Same-stat rewrites (same byte length + mtime forced back to this epoch) are how the
  // tests observe "served from cache without a re-read".
  const EPOCH = new Date(1_700_000_000_000);
  const LATER = new Date(1_700_000_001_000);

  function journalPath(root: string): string {
    return join(root, "drizzle", "meta", "_journal.json");
  }

  it("serves a cached journal parse when the file's stat is unchanged", async () => {
    const root = await mkdtemp(join(tmpdir(), "pg-wt-"));
    await writeJournal(root, "drizzle", [{ idx: 0, tag: "0000_aaa", when: 1 }]);
    await utimes(journalPath(root), EPOCH, EPOCH);
    const adapter = new DrizzleMigrationAdapter();
    expect(await adapter.listOnDiskMigrations(root)).toEqual(["0000_aaa"]);

    await writeJournal(root, "drizzle", [{ idx: 0, tag: "0000_bbb", when: 1 }]);
    await utimes(journalPath(root), EPOCH, EPOCH);
    expect(await adapter.listOnDiskMigrations(root)).toEqual(["0000_aaa"]);
  });

  it("re-parses the journal when its mtime changes", async () => {
    const root = await mkdtemp(join(tmpdir(), "pg-wt-"));
    await writeJournal(root, "drizzle", [{ idx: 0, tag: "0000_aaa", when: 1 }]);
    await utimes(journalPath(root), EPOCH, EPOCH);
    const adapter = new DrizzleMigrationAdapter();
    expect(await adapter.listOnDiskMigrations(root)).toEqual(["0000_aaa"]);

    await writeJournal(root, "drizzle", [{ idx: 0, tag: "0000_bbb", when: 1 }]);
    await utimes(journalPath(root), LATER, LATER);
    expect(await adapter.listOnDiskMigrations(root)).toEqual(["0000_bbb"]);
  });

  it("clearDrizzleAdapterCaches forces a re-read", async () => {
    const root = await mkdtemp(join(tmpdir(), "pg-wt-"));
    await writeJournal(root, "drizzle", [{ idx: 0, tag: "0000_aaa", when: 1 }]);
    await utimes(journalPath(root), EPOCH, EPOCH);
    const adapter = new DrizzleMigrationAdapter();
    expect(await adapter.listOnDiskMigrations(root)).toEqual(["0000_aaa"]);

    await writeJournal(root, "drizzle", [{ idx: 0, tag: "0000_bbb", when: 1 }]);
    await utimes(journalPath(root), EPOCH, EPOCH);
    clearDrizzleAdapterCaches();
    expect(await adapter.listOnDiskMigrations(root)).toEqual(["0000_bbb"]);
  });

  it("listOnDiskMigrations and listAppliedMigrations share the journal cache", async () => {
    const root = await mkdtemp(join(tmpdir(), "pg-wt-"));
    await writeJournal(root, "drizzle", [{ idx: 0, tag: "0000_aaa", when: 1 }]);
    await utimes(journalPath(root), EPOCH, EPOCH);
    const fake = new FakePg();
    fake.dbs.add("db");
    fake.drizzleApplied.set("db", [{ created_at: "1", hash: "irrelevant" }]);
    const adapter = new DrizzleMigrationAdapter();
    expect(await adapter.listAppliedMigrations(fake, "db", [root])).toEqual(["0000_aaa"]);

    // listAppliedMigrations primed the cache for the same absolute journal path, so a
    // same-stat rewrite is invisible to listOnDiskMigrations too.
    await writeJournal(root, "drizzle", [{ idx: 0, tag: "0000_bbb", when: 1 }]);
    await utimes(journalPath(root), EPOCH, EPOCH);
    expect(await adapter.listOnDiskMigrations(root)).toEqual(["0000_aaa"]);
  });

  it("re-parses the journal when only its size changes, and forgets it when it is gone", async () => {
    const root = await mkdtemp(join(tmpdir(), "pg-wt-"));
    const adapter = new DrizzleMigrationAdapter();
    await writeJournal(root, "drizzle", [{ idx: 0, tag: "0000_aaa", when: 1 }]);
    await utimes(journalPath(root), EPOCH, EPOCH);
    expect(await adapter.listOnDiskMigrations(root)).toEqual(["0000_aaa"]);
    await writeJournal(root, "drizzle", [{ idx: 0, tag: "0000_longer", when: 1 }]);
    await utimes(journalPath(root), EPOCH, EPOCH);
    expect(await adapter.listOnDiskMigrations(root)).toEqual(["0000_longer"]);
    await rm(journalPath(root));
    expect(await adapter.hasMigrationsSource(root)).toBe(false);
  });

  it("does not negative-cache a missing journal", async () => {
    const root = await mkdtemp(join(tmpdir(), "pg-wt-"));
    const adapter = new DrizzleMigrationAdapter();
    expect(await adapter.listOnDiskMigrations(root)).toEqual([]);

    await writeJournal(root, "drizzle", [{ idx: 0, tag: "0000_aaa", when: 1 }]);
    expect(await adapter.listOnDiskMigrations(root)).toEqual(["0000_aaa"]);
  });

  it("returns [] when the journal path stats fine but can't be read as a file (a directory)", async () => {
    const root = await mkdtemp(join(tmpdir(), "pg-wt-"));
    await mkdir(journalPath(root), { recursive: true });
    const adapter = new DrizzleMigrationAdapter();
    expect(await adapter.listOnDiskMigrations(root)).toEqual([]);
  });

  it("caches the fallback .sql hash and invalidates it when the file is rewritten", async () => {
    const root = await mkdtemp(join(tmpdir(), "pg-wt-"));
    await writeJournal(root, "drizzle", [{ idx: 0, tag: "0000_init", when: 100 }]);
    const contentA = "CREATE TABLE a (id int);";
    const contentB = "CREATE TABLE b (id int);"; // same length as contentA
    await writeSql(root, "drizzle", "0000_init", contentA);
    const sqlPath = join(root, "drizzle", "0000_init.sql");
    await utimes(sqlPath, EPOCH, EPOCH);

    const fake = new FakePg();
    fake.dbs.add("db");
    // created_at misses the journal, so every call takes the hash fallback.
    fake.drizzleApplied.set("db", [{ created_at: "999", hash: sha256(contentA) }]);
    const adapter = new DrizzleMigrationAdapter();
    expect(await adapter.listAppliedMigrations(fake, "db", [root])).toEqual(["0000_init"]);

    // Same-stat rewrite: the cached hash of contentA still answers.
    await writeSql(root, "drizzle", "0000_init", contentB);
    await utimes(sqlPath, EPOCH, EPOCH);
    expect(await adapter.listAppliedMigrations(fake, "db", [root])).toEqual(["0000_init"]);

    // Bumped mtime: the hash is recomputed from contentB, so the contentA row no
    // longer maps (raw hash, fails closed) and a contentB row does.
    await utimes(sqlPath, LATER, LATER);
    expect(await adapter.listAppliedMigrations(fake, "db", [root])).toEqual([sha256(contentA)]);
    fake.drizzleApplied.set("db", [{ created_at: "999", hash: sha256(contentB) }]);
    expect(await adapter.listAppliedMigrations(fake, "db", [root])).toEqual(["0000_init"]);
  });

  it("fallback skips a journal entry whose .sql is missing but resolves the rest", async () => {
    const root = await mkdtemp(join(tmpdir(), "pg-wt-"));
    await writeJournal(root, "drizzle", [
      { idx: 0, tag: "0000_missing", when: 100 },
      { idx: 1, tag: "0001_present", when: 200 },
    ]);
    await writeSql(root, "drizzle", "0001_present", "CREATE TABLE b (id int);");

    const fake = new FakePg();
    fake.dbs.add("db");
    fake.drizzleApplied.set("db", [
      { created_at: "998", hash: sha256("gone") },
      { created_at: "999", hash: sha256("CREATE TABLE b (id int);") },
    ]);
    const adapter = new DrizzleMigrationAdapter();
    expect(await adapter.listAppliedMigrations(fake, "db", [root])).toEqual([sha256("gone"), "0001_present"]);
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

  it("does not read a file that is there under a name that is no migration's", async () => {
    const root = await mkdtemp(join(tmpdir(), "pg-wt-"));
    const adapter = new DrizzleMigrationAdapter();
    await writeFile(join(root, "0000_secret.sql"), "secret");
    for (const name of ["notes", "x0000_init", "000_init"]) {
      await writeSql(root, "drizzle", name, "secret");
      expect(await adapter.readMigrationSql(root, name), name).toBeNull();
    }
    await mkdir(join(root, "drizzle", "0000_dir"));
    for (const name of ["../0000_secret", "0000_dir/../../0000_secret"]) {
      expect(await adapter.readMigrationSql(root, name), name).toBeNull();
    }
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
    expect(await findDrizzleMigrationsPath(root)).toBe("packages/db/drizzle");
  });

  it("returns null when the repo has no migrations dir", async () => {
    const root = await mkdtemp(join(tmpdir(), "pg-wt-"));
    await mkdir(join(root, "src/lib"), { recursive: true });
    expect(await findDrizzleMigrationsPath(root)).toBeNull();
  });

  it("does not match a meta dir without _journal.json", async () => {
    const root = await mkdtemp(join(tmpdir(), "pg-wt-"));
    await mkdir(join(root, "drizzle", "meta"), { recursive: true });
    expect(await findDrizzleMigrationsPath(root)).toBeNull();
  });

  it("wants a directory `meta` with a file `_journal.json` in it", async () => {
    const at = (meta: DirEntry[], inMeta: DirEntry[]) =>
      findDrizzleMigrationsPath("/root", (path) => {
        const dirs: Record<string, DirEntry[]> = {
          "/root": [{ isDirectory: true, name: "db" }],
          "/root/db": meta,
          "/root/db/meta": inMeta,
        };
        return dirs[path] ?? [];
      });
    const [journal, sql] = ["_journal.json", "0000_init.sql"].map((name) => ({ isDirectory: false, name }));
    const meta = { isDirectory: true, name: "meta" };
    expect(await at([sql, meta], [sql, journal])).toBe("db");
    expect(await at([sql, { ...meta, isDirectory: false }], [journal])).toBeNull();
    expect(await at([{ ...meta, name: "other" }], [journal])).toBeNull();
    expect(await at([meta], [sql])).toBeNull();
    expect(await at([meta], [{ ...journal, isDirectory: true }])).toBeNull();
  });

  it("probes the conventional location first, skipping the repo walk entirely", async () => {
    const listed: string[] = [];
    const list = (path: string) => {
      listed.push(path);
      if (path === join("/root", "drizzle")) {
        return [{ isDirectory: true, name: "meta" }];
      }
      if (path === join("/root", "drizzle", "meta")) {
        return [{ isDirectory: false, name: "_journal.json" }];
      }
      return [{ isDirectory: true, name: "src" }];
    };
    expect(await findDrizzleMigrationsPath("/root", list)).toBe("drizzle");
    // Two probe readdirs (dir + its meta) — the up-to-2000-dir BFS never started.
    expect(listed).toEqual([join("/root", "drizzle"), join("/root", "drizzle", "meta")]);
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
