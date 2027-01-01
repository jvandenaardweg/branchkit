import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { FakePg, fakeConnector } from "../testing/fake-pg";
import { writeFiles } from "../testing/write-files";
import { assessMigrationStatus } from "../worktree-migrations";
import type { ListDirEntries, RefTreeReader } from "./adapter";
import { detectPrismaMigrations, findPrismaMigrationsPath, PrismaMigrationAdapter } from "./prisma";

describe("PrismaMigrationAdapter.listAppliedMigrations", () => {
  it("returns applied migration names", async () => {
    const adapter = new PrismaMigrationAdapter();
    const connector = fakeConnector(() => Promise.resolve({ rows: [{ migration_name: "m1" }, { migration_name: "m2" }] }));

    expect(await adapter.listAppliedMigrations(connector, "db")).toEqual(["m1", "m2"]);
  });

  it("reads the table of the schema that the connection names, quoted, also to detect Prisma", async () => {
    const asked: string[] = [];

    const connector = fakeConnector((text) => {
      asked.push(text);

      return Promise.resolve({ rows: [] });
    });

    await new PrismaMigrationAdapter(undefined, undefined, 'my "app"').listAppliedMigrations(connector, "db");
    await detectPrismaMigrations(connector, "db", "app");

    expect(asked).toEqual([
      expect.stringContaining('FROM "my ""app"""."_prisma_migrations" '),
      expect.stringContaining('FROM "app"."_prisma_migrations" '),
    ]);
  });

  it("finds a migration in its own folder first, and then in those beside it", async () => {
    const root = await mkdtemp(join(tmpdir(), "branchkit-prisma-"));

    await writeFiles(root, {
      "shop/migrations/0_init/migration.sql": "-- shop",
      "users/migrations/0_init/migration.sql": "-- users",
      "users/migrations/20260102030405_users/migration.sql": "-- more",
    });

    const adapter = new PrismaMigrationAdapter("shop/migrations", undefined, undefined, ["users/migrations"]);
    const locate = (name: string) => adapter.locate([join(root, "gone"), root], name);

    expect(await locate("0_init")).toEqual({ folder: "shop/migrations", madeAt: "", sql: "-- shop" });
    expect(await locate("20260102030405_users")).toEqual({ folder: "users/migrations", madeAt: "20260102030405", sql: "-- more" });
    expect(await locate("20260103000000_gone")).toBeNull();
  });

  it("lists what somebody only marked as run", async () => {
    const connector = fakeConnector((text) =>
      Promise.resolve({ rows: text.includes(`"log"."_prisma_migrations"`) ? [{ name: "0_init" }] : [] })
    );

    expect(await new PrismaMigrationAdapter(undefined, undefined, "log").listMarkedMigrations(connector, "db")).toEqual(["0_init"]);
  });

  it("treats a missing _prisma_migrations table (42P01) as no migrations applied", async () => {
    const adapter = new PrismaMigrationAdapter();

    const connector = fakeConnector(() => {
      const err = new Error("no table") as Error & { code: string };

      err.code = "42P01";

      return Promise.reject(err);
    });

    expect(await adapter.listAppliedMigrations(connector, "db")).toEqual([]);
  });

  it("returns null (unknown) on any other error", async () => {
    const adapter = new PrismaMigrationAdapter();
    const connector = fakeConnector(() => Promise.reject(new Error("connection refused")));

    expect(await adapter.listAppliedMigrations(connector, "db")).toBeNull();
  });
});

describe("PrismaMigrationAdapter.listMigrationsOnRef", () => {
  it("filters non-matching names and sorts, without reading any file", async () => {
    const adapter = new PrismaMigrationAdapter("prisma/migrations");
    let readTreeFileCalled = false;

    const reader: RefTreeReader = {
      listTreeFiles: () => Promise.resolve([]),
      listTreeEntries: () => Promise.resolve([]),
      listTreeDirectories: (repoDir, ref, treePath) => {
        expect(repoDir).toBe("/repo");
        expect(ref).toBe("origin/main");
        expect(treePath).toBe("prisma/migrations");

        return Promise.resolve(["20260301000000_c", "not_a_migration", "20260101000000_a", "20260201000000_b"]);
      },
      readTreeFile: () => {
        readTreeFileCalled = true;

        return Promise.resolve(null);
      },
    };

    expect(await adapter.listMigrationsOnRef(reader, "/repo", "origin/main")).toEqual([
      "20260101000000_a",
      "20260201000000_b",
      "20260301000000_c",
    ]);

    expect(readTreeFileCalled).toBe(false);
  });
});

describe("PrismaMigrationAdapter.hasMigrationsSource", () => {
  it("is true only when the migrations directory exists", async () => {
    const root = await mkdtemp(join(tmpdir(), "pg-wt-"));
    const adapter = new PrismaMigrationAdapter();

    expect(await adapter.hasMigrationsSource(root)).toBe(false);
    await mkdir(join(root, "prisma", "migrations"), { recursive: true });
    expect(await adapter.hasMigrationsSource(root)).toBe(true);
  });
});

describe("PrismaMigrationAdapter.listOnDiskMigrations", () => {
  it("lists only timestamped migration folders at the configured path", async () => {
    const root = await mkdtemp(join(tmpdir(), "pg-wt-"));
    const migrationsDir = join(root, "custom/migrations");

    await mkdir(join(migrationsDir, "20260101000000_init"), { recursive: true });
    await mkdir(join(migrationsDir, "20260201000000_add_users"), { recursive: true });
    await mkdir(join(migrationsDir, "20260301000000"), { recursive: true });
    await mkdir(join(migrationsDir, "not_a_migration"), { recursive: true });
    await writeFile(join(migrationsDir, "migration_lock.toml"), "provider = postgres");

    const adapter = new PrismaMigrationAdapter("custom/migrations");

    expect(await adapter.listOnDiskMigrations(root)).toEqual(["20260101000000_init", "20260201000000_add_users", "20260301000000"]);
  });

  it("knows the names that Prisma's guides give a baseline and squashed migrations, on disk and on a ref", async () => {
    const root = await mkdtemp(join(tmpdir(), "pg-wt-"));
    const names = ["000000000000_squashed_migrations", "0_init", "20260101000000_add_users"];

    for (const name of names) {
      await mkdir(join(root, "prisma/migrations", name), { recursive: true });
      await writeFile(join(root, "prisma/migrations", name, "migration.sql"), `-- ${name}`);
    }

    const adapter = new PrismaMigrationAdapter();
    const onDisk = await adapter.listOnDiskMigrations(root);

    expect(onDisk).toEqual(names);
    expect(await adapter.readMigrationSql(root, "0_init")).toBe("-- 0_init");

    const reader: RefTreeReader = {
      listTreeDirectories: async () => [...names, "0x_notes"],
      listTreeFiles: () => Promise.resolve([]),
      listTreeEntries: async () => [],
      readTreeFile: async () => null,
    };

    expect(await adapter.listMigrationsOnRef(reader, "/repo", "origin/main")).toEqual(names);
    // Applied and merged, so a promote has nothing to hold back.
    expect(assessMigrationStatus({ applied: names, mainOnDisk: onDisk, worktreeOnDisk: onDisk }).state).toBe("in_sync");
  });
});

describe("PrismaMigrationAdapter.migrationsDir + readMigrationSql", () => {
  it("reads a migration.sql by name", async () => {
    const root = await mkdtemp(join(tmpdir(), "pg-wt-"));
    const name = "20260101000000_init";

    await mkdir(join(root, "prisma/migrations", name), { recursive: true });
    await writeFile(join(root, "prisma/migrations", name, "migration.sql"), 'DROP TABLE "users";');
    const adapter = new PrismaMigrationAdapter("prisma/migrations");

    expect(await adapter.readMigrationSql(root, name)).toBe('DROP TABLE "users";');
  });

  it("returns null for a missing migration.sql", async () => {
    const root = await mkdtemp(join(tmpdir(), "pg-wt-"));
    const adapter = new PrismaMigrationAdapter("prisma/migrations");

    expect(await adapter.readMigrationSql(root, "20260101000000_init")).toBeNull();
  });

  it("does not read a file that is there under a name that is no migration's", async () => {
    const root = await mkdtemp(join(tmpdir(), "pg-wt-"));
    const adapter = new PrismaMigrationAdapter("prisma/migrations");

    await mkdir(join(root, "prisma/migrations/20260101000000_x"), { recursive: true });

    for (const name of ["draft", "x20260101000000_init", "2026_init", "../20260101000000_secret"]) {
      await mkdir(join(root, "prisma/migrations", name), { recursive: true });
      await writeFile(join(root, "prisma/migrations", name, "migration.sql"), "secret");
      expect(await adapter.readMigrationSql(root, name), name).toBeNull();
    }

    expect(await adapter.readMigrationSql(root, "20260101000000_x/../../20260101000000_secret")).toBeNull();
  });

  it("rejects unsafe or non-Prisma names without reading", async () => {
    const adapter = new PrismaMigrationAdapter("prisma/migrations");

    for (const bad of ["../../etc/passwd", "not_a_migration", "20260101000000/../../x", ""]) {
      expect(await adapter.readMigrationSql("/wt", bad)).toBeNull();
    }
  });
});

describe("findPrismaMigrationsPath", () => {
  it("goes by the lock file, or by dated directories in one that is called migrations", async () => {
    const at = (name: string, entries: Array<[name: string, isDirectory: boolean]>) =>
      findPrismaMigrationsPath("/root", (path) => {
        const inside = entries.map(([entry, isDirectory]) => ({ isDirectory, name: entry }));

        return { "/root": [{ isDirectory: true, name }], [`/root/${name}`]: inside }[path] ?? [];
      });

    const lock = "migration_lock.toml";

    expect(await at("history", [[lock, false]])).toBe("history");
    expect(await at("history", [[lock, true]])).toBeNull();
    expect(await at("history", [["notes.toml", false]])).toBeNull();
    expect(await at("migrations", [["20260101000000_init", true]])).toBe("migrations");
    expect(await at("migrations", [["20260101000000_init", false]])).toBeNull();
    expect(await at("migrations", [["x20260101000000_init", true]])).toBeNull();
    expect(await at("history", [["20260101000000_init", true]])).toBeNull();
    // Only a date tells it from another tool's: `0001_init` is what others number theirs like.
    expect(await at("migrations", [["0001_init", true]])).toBeNull();
  });

  it("finds a nested migrations dir by its migration_lock.toml", async () => {
    const root = await mkdtemp(join(tmpdir(), "pg-wt-"));
    const migrationsDir = join(root, "packages/database/prisma/schema/migrations");

    await mkdir(migrationsDir, { recursive: true });
    await writeFile(join(migrationsDir, "migration_lock.toml"), "provider = postgres");
    expect(await findPrismaMigrationsPath(root)).toBe("packages/database/prisma/schema/migrations");
  });

  it("accepts a migrations dir with timestamped entries but no lock file", async () => {
    const root = await mkdtemp(join(tmpdir(), "pg-wt-"));

    await mkdir(join(root, "prisma/migrations/20260101000000_init"), { recursive: true });
    expect(await findPrismaMigrationsPath(root)).toBe("prisma/migrations");
  });

  it("ignores node_modules and hidden directories", async () => {
    const root = await mkdtemp(join(tmpdir(), "pg-wt-"));

    for (const dir of ["node_modules/some-pkg/prisma/migrations", ".cache/prisma/migrations"]) {
      await mkdir(join(root, dir), { recursive: true });
      await writeFile(join(root, dir, "migration_lock.toml"), "provider = postgres");
    }

    expect(await findPrismaMigrationsPath(root)).toBeNull();
  });

  it("returns null when the repo has no migrations dir", async () => {
    const root = await mkdtemp(join(tmpdir(), "pg-wt-"));

    await mkdir(join(root, "src/lib"), { recursive: true });
    expect(await findPrismaMigrationsPath(root)).toBeNull();
  });

  it("probes the conventional location first, skipping the repo walk entirely", async () => {
    const listed: string[] = [];

    const list: ListDirEntries = (path) => {
      listed.push(path);

      return path === join("/root", "prisma/migrations")
        ? [{ isDirectory: false, name: "migration_lock.toml" }]
        : [{ isDirectory: true, name: "src" }];
    };

    expect(await findPrismaMigrationsPath("/root", list)).toBe("prisma/migrations");
    // One probe readdir — the up-to-2000-dir BFS never started.
    expect(listed).toEqual([join("/root", "prisma/migrations")]);
  });
});

describe("detectPrismaMigrations", () => {
  it("returns true when the _prisma_migrations table exists (even empty)", async () => {
    const fake = new FakePg();

    fake.dbs.add("db");
    fake.applied.set("db", []);
    expect(await detectPrismaMigrations(fake, "db")).toBe(true);
  });

  it("returns false when the table is missing (42P01)", async () => {
    const fake = new FakePg();

    fake.dbs.add("db");
    fake.applied.set("db", "missing");
    expect(await detectPrismaMigrations(fake, "db")).toBe(false);
  });

  it("rethrows any other error", async () => {
    const fake = new FakePg();

    fake.dbs.add("db");
    fake.applied.set("db", "error");
    await expect(detectPrismaMigrations(fake, "db")).rejects.toThrow("connection lost");
  });
});

describe("PrismaMigrationAdapter migrate command + paths", () => {
  it("defaults to `prisma migrate deploy`", () => {
    expect(new PrismaMigrationAdapter().migrateCommand).toBe("npx prisma migrate deploy");
  });

  it("maps each strategy to its shell command", () => {
    expect(new PrismaMigrationAdapter("prisma/migrations", "migrate-deploy").migrateCommand).toBe("npx prisma migrate deploy");
    expect(new PrismaMigrationAdapter("prisma/migrations", "migrate-dev").migrateCommand).toBe("npx prisma migrate dev");
    expect(new PrismaMigrationAdapter("prisma/migrations", "db-push").migrateCommand).toBe("npx prisma db push");
  });
});

describe("findPrismaMigrationsPath beside Drizzle Kit 1.0, which has dated folders too", () => {
  const INIT = "migrations/20260101000000_init";

  const repoWith = async (...files: string[]): Promise<string> =>
    writeFiles(await mkdtemp(join(tmpdir(), "pg-wt-")), Object.fromEntries(files.map((file) => [file, ""])));

  it("does not take those for Prisma's, and goes on to the real ones", async () => {
    const drizzle = [`${INIT}/migration.sql`, `${INIT}/snapshot.json`];

    expect(await findPrismaMigrationsPath(await repoWith(...drizzle))).toBeNull();
    expect(await findPrismaMigrationsPath(await repoWith(...drizzle, `packages/db/${INIT}/migration.sql`))).toBe("packages/db/migrations");
  });

  it("still goes by the lock file", async () => {
    expect(
      await findPrismaMigrationsPath(await repoWith(`${INIT}/snapshot.json`, `${INIT}/migration.sql`, "migrations/migration_lock.toml"))
    ).toBe("migrations");
  });
});

describe("findPrismaMigrationsPath traversal limits", () => {
  it("returns null (never throws) when the repo directory cannot be read", async () => {
    expect(await findPrismaMigrationsPath("/nonexistent/branchkit/xyz-does-not-exist-42")).toBeNull();
  });

  it("stops at the max directory budget without a match", async () => {
    // A fan-out that never matches drives visited past SEARCH_MAX_DIRS.
    const wide: ListDirEntries = () => Array.from({ length: 8 }, (_, i) => ({ isDirectory: true, name: `d${i}` }));

    expect(await findPrismaMigrationsPath("/root", wide)).toBeNull();
  });

  it("stops descending at the max depth", async () => {
    // A never-ending single-child chain reaches SEARCH_MAX_DEPTH and stops descending.
    const chain: ListDirEntries = () => [{ isDirectory: true, name: "sub" }];

    expect(await findPrismaMigrationsPath("/root", chain)).toBeNull();
  });
});
