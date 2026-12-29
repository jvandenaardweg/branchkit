/** Drizzle Kit 1.0, which has a folder for each migration and no journal, also beside a checkout of before `drizzle-kit up`. */
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { beforeEach, describe, expect, it } from "vitest";

import { FakePg } from "../testing/fake-pg";
import { type MigrationReference, readMigrationStatus } from "../worktree-migrations";
import { defaultNamingForBase } from "../worktree-naming";
import type { RefTreeReader } from "./adapter";
import { clearDrizzleAdapterCaches, DrizzleMigrationAdapter, findDrizzleMigrationsPath } from "./drizzle";

const INIT = "20260101120000_init";
const SALE = "20260102120000_add_sale";
const TAX = "20260103120000_fix_tax";

/** The same migrations in the journal of an older version: their time has milliseconds there. */
const OLD = {
  [INIT]: { tag: "0000_init", when: Date.UTC(2026, 0, 1, 12, 0, 0, 123) },
  [SALE]: { tag: "0001_add_sale", when: Date.UTC(2026, 0, 2, 12, 0, 0, 456) },
  [TAX]: { tag: "0002_fix_tax", when: Date.UTC(2026, 0, 3, 12, 0, 0, 789) },
};

type Name = keyof typeof OLD;

const sqlOf = (name: string): string => `SELECT '${name.slice(15)}';`;
const sha256 = (text: string): string => createHash("sha256").update(text).digest("hex");
const adapter = new DrizzleMigrationAdapter();
const naming = defaultNamingForBase("base");

async function write(root: string, files: Record<string, string>): Promise<string> {
  for (const [file, text] of Object.entries(files)) {
    await mkdir(join(root, file, ".."), { recursive: true });
    await writeFile(join(root, file), text);
  }

  return root;
}

const empty = (): Promise<string> => mkdtemp(join(tmpdir(), "branchkit-drizzle-"));

/** A checkout on 1.0. */
const upgraded = async (...names: string[]): Promise<string> =>
  write(
    await empty(),
    Object.fromEntries(
      names.flatMap((name) => [
        [`drizzle/${name}/migration.sql`, sqlOf(name)],
        [`drizzle/${name}/snapshot.json`, '{ "dialect": "postgres" }'],
      ])
    )
  );

const journalOf = (names: Name[]): string => JSON.stringify({ entries: names.map((name, idx) => ({ ...OLD[name], idx })) });

/** A checkout on an older version. */
const older = async (...names: Name[]): Promise<string> =>
  write(await empty(), {
    "drizzle/meta/_journal.json": journalOf(names),
    ...Object.fromEntries(names.map((name) => [`drizzle/${OLD[name].tag}.sql`, sqlOf(name)])),
  });

interface Row {
  created_at: string;
  hash: string;
  name?: string | null;
}

/** What 1.0 writes down. The time of a folder has no milliseconds. */
const row = (name: string): Row => ({
  created_at: String(Date.parse(name.replace(/^(\d{4})(\d\d)(\d\d)(\d\d)(\d\d)(\d\d).*/, "$1-$2-$3T$4:$5:$6Z"))),
  hash: sha256(sqlOf(name)),
  name,
});

/** What an older version writes down. */
const oldRow = (name: Name): Row => ({ created_at: String(OLD[name].when), hash: sha256(sqlOf(name)) });

function databaseWith(...rows: Row[]): FakePg {
  const pg = new FakePg();

  pg.dbs.add("db");
  pg.drizzleApplied.set("db", rows);

  return pg;
}

/** A git ref with these migrations. */
const refOf = (names: Name[], isUpgraded: boolean): RefTreeReader => {
  const folders = isUpgraded ? [...names, "relations"] : ["meta"];
  const files: Record<string, string> = isUpgraded ? {} : { "drizzle/meta/_journal.json": journalOf(names) };

  return {
    listTreeDirectories: (_repo, _ref, path) => Promise.resolve(path === "drizzle" ? folders : []),
    readTreeFile: (_repo, _ref, path) => Promise.resolve(files[path] ?? null),
  };
};

beforeEach(() => {
  clearDrizzleAdapterCaches();
});

describe("a folder of Drizzle Kit 1.0", () => {
  it("is found by the migration and the snapshot in a dated folder", async () => {
    expect(await findDrizzleMigrationsPath(await upgraded(INIT))).toBe("drizzle");
    const file = `${INIT}/migration.sql`;

    for (const path of ["db/changes", "migrations"]) {
      expect(
        await findDrizzleMigrationsPath(await write(await empty(), { [`${path}/${file}`]: "", [`${path}/${INIT}/snapshot.json`]: "" }))
      ).toBe(path);
    }

    // Prisma has no snapshot, and another folder with both files is no migration.
    expect(await findDrizzleMigrationsPath(await write(await empty(), { [`migrations/${file}`]: "" }))).toBeNull();
    expect(await findDrizzleMigrationsPath(await write(await empty(), { [`db/${INIT}/snapshot.json`]: "" }))).toBeNull();
    expect(await findDrizzleMigrationsPath(await write(await empty(), { "db/a/migration.sql": "", "db/a/snapshot.json": "" }))).toBeNull();
  });

  it("is told by its first migration, without a look at the others", async () => {
    const listed: string[] = [];

    const found = await findDrizzleMigrationsPath("/root", (path) => {
      listed.push(path);

      return path.endsWith("drizzle")
        ? [INIT, SALE].map((name) => ({ isDirectory: true, name }))
        : ["migration.sql", "snapshot.json"].map((name) => ({ isDirectory: false, name }));
    });

    expect(found).toBe("drizzle");
    expect(listed).toEqual([join("/root", "drizzle"), join("/root", "drizzle", INIT)]);
  });

  it("has the migrations that Drizzle would run, in its order", async () => {
    const root = await upgraded(SALE, INIT);

    // What git leaves of a migration that another branch has.
    await write(root, { [`drizzle/${TAX}/.DS_Store`]: "", "drizzle/relations.ts": "" });
    // One made by hand: it only needs a time.
    await write(root, { "drizzle/20260104120000-by-hand/migration.sql": "" });
    expect(await adapter.listOnDiskMigrations(root)).toEqual([INIT, SALE, "20260104120000-by-hand"]);
    expect(await adapter.hasMigrationsSource(root)).toBe(true);
    expect(await adapter.readMigrationSql(root, SALE)).toBe(sqlOf(SALE));
    expect(await adapter.readMigrationSql(root, TAX)).toBeNull();
    expect(await adapter.readMigrationSql(root, `${INIT}/../${SALE}`)).toBeNull();
  });

  it("is no source of migrations while it has none", async () => {
    const root = await write(await empty(), { [`drizzle/${TAX}/.DS_Store`]: "" });

    expect(await adapter.listOnDiskMigrations(root)).toEqual([]);
    expect(await adapter.hasMigrationsSource(root)).toBe(false);
  });

  it("is read from a git ref too", async () => {
    expect(await adapter.listMigrationsOnRef(refOf([SALE, INIT], true), await upgraded(INIT), "origin/main")).toEqual([INIT, SALE]);
    expect(await adapter.listMigrationsOnRef(refOf([], true), "/no/such/repo", "origin/main")).toEqual([]);
  });
});

describe("a folder with a journal and folders of 1.0", () => {
  it("has the migrations of both, on disk and on a git ref", async () => {
    // What is left when a branch of before the upgrade is merged into one of after it, and its journal is kept.
    const root = await older(INIT, SALE);

    await write(root, { [`drizzle/${SALE}/migration.sql`]: sqlOf(SALE), [`drizzle/${TAX}/migration.sql`]: sqlOf(TAX) });
    expect(await adapter.listOnDiskMigrations(root)).toEqual(["0000_init", "0001_add_sale", TAX]);
    expect(await adapter.readMigrationSql(root, TAX)).toBe(sqlOf(TAX));
    expect(await adapter.lacksUpgrade(root)).toBe(true);

    const both: RefTreeReader = { ...refOf([INIT, SALE], false), listTreeDirectories: () => Promise.resolve(["meta", SALE, TAX]) };

    expect(await adapter.listMigrationsOnRef(both, root, "origin/main")).toEqual(["0000_init", "0001_add_sale", TAX]);
  });
});

describe("two migrations of an older version with the same words, made in the same second", () => {
  it("stay two", async () => {
    for (const [one, other] of [
      ["0001_seed", "0002_seed"],
      ["0001", "0002"],
    ]) {
      const when = OLD[SALE].when;
      const entries = [one, other].map((tag, idx) => ({ idx, tag, when: when + idx }));
      const root = await write(await empty(), { "drizzle/meta/_journal.json": JSON.stringify({ entries }) });
      const rows = entries.map((entry) => ({ created_at: String(entry.when), hash: "" }));

      clearDrizzleAdapterCaches();
      expect(await adapter.listOnDiskMigrations(root)).toEqual([one, other]);
      expect(await adapter.listAppliedMigrations(databaseWith(...rows), "db", [root])).toEqual([one, other]);
      expect(await adapter.listAppliedMigrations(databaseWith(rows[0]), "db", [root])).toEqual([one]);
    }
  });
});

describe("a migration of an older version that somebody gave another name on main", () => {
  it("is still the same one on a branch that has the old name", async () => {
    const [renamed, before] = await Promise.all(
      ["0001_add_sku", "0001_brave_hulk"].map(async (tag) =>
        write(await empty(), { "drizzle/meta/_journal.json": JSON.stringify({ entries: [{ idx: 0, tag, when: OLD[SALE].when }] }) })
      )
    );

    expect(
      await readMigrationStatus({ connector: databaseWith(oldRow(SALE)), migrations: adapter, naming }, "db", before, {
        mainWorktreePath: renamed,
      })
    ).toMatchObject({ state: "in_sync" });
  });
});

describe("what 1.0 ran on a database", () => {
  it("is known by its name, also when no checkout has it", async () => {
    const pg = databaseWith(row(INIT), { ...row(SALE), hash: "edited since" }, row(TAX));

    expect(await adapter.listAppliedMigrations(pg, "db", [await upgraded(INIT, SALE)])).toEqual([INIT, SALE, TAX]);
    expect(await adapter.listAppliedMigrations(pg, "db")).toEqual([INIT, SALE, TAX]);
  });

  it("is known by its name when another has the same time, which is all that they share", async () => {
    const twin = SALE.replace("add_sale", "fix_tax");
    const root = await upgraded(SALE);

    expect(await adapter.listAppliedMigrations(databaseWith(row(twin)), "db", [root])).toEqual([twin]);

    expect(
      await readMigrationStatus({ connector: databaseWith(row(twin)), migrations: adapter, naming }, "db", root, { mainWorktreePath: root })
    ).toMatchObject({
      ahead: [twin],
      pending: [SALE],
      promotable: false,
    });
  });

  it("is never passed over", async () => {
    const pg = databaseWith(row(INIT), row(TAX));

    expect(await adapter.listPassedOver(pg, "db", [SALE], [await upgraded(INIT, SALE, TAX)])).toEqual([]);

    // A merge of these two is on 1.0, which runs whatever is missing.
    expect(
      await adapter.listPassedOver(databaseWith(oldRow(TAX)), "db", ["0001_add_sale"], [await older(SALE), await upgraded(TAX)])
    ).toEqual([]);
  });

  it("is passed over while the code is on an older version, as after a try of 1.0", async () => {
    expect(
      await adapter.listPassedOver(databaseWith(row(INIT), row(TAX)), "db", ["0001_add_sale"], [await older(INIT, SALE, TAX)])
    ).toMatchObject([{ name: "0001_add_sale" }]);
  });
});

describe("what an older version ran, before 1.0 notes the names", () => {
  it("is known by the second in which it was made, as Drizzle does it", async () => {
    const pg = databaseWith(oldRow(INIT), { ...oldRow(SALE), hash: "edited since", name: null });

    expect(await adapter.listAppliedMigrations(pg, "db", [await upgraded(INIT, SALE, TAX)])).toEqual([INIT, SALE]);
  });

  it("goes by what is in it when several were made in that second, or none", async () => {
    const twin = SALE.replace("add_sale", "fix_tax");
    const root = await upgraded(INIT, SALE, twin);
    const at = oldRow(SALE).created_at;
    const unknown = { created_at: at, hash: "edited since" };

    const pg = databaseWith({ created_at: at, hash: sha256(sqlOf(twin)) }, { created_at: "1", hash: sha256(sqlOf(INIT)) }, unknown);

    expect(await adapter.listAppliedMigrations(pg, "db", [root])).toEqual([twin, INIT, "edited since"]);
  });

  it("does not fail on a time that is none", async () => {
    const pg = databaseWith({ created_at: "99999999999999999999", hash: "x" }, { created_at: null as never, hash: "y" });

    expect(await adapter.listAppliedMigrations(pg, "db", [await upgraded(INIT)])).toEqual(["x", "y"]);

    const root = await write(await empty(), {
      "drizzle/meta/_journal.json": '{ "entries": [{ "idx": 0, "tag": "0000_init", "when": 1e20 }] }',
    });

    expect(await adapter.listOnDiskMigrations(root)).toEqual(["0000_init"]);
  });
});

describe("a project on its way to 1.0", () => {
  const status = (pg: FakePg, worktree: string, main: string, rest: Partial<MigrationReference> = {}) =>
    readMigrationStatus({ connector: pg, migrations: adapter, naming }, "db", worktree, { mainWorktreePath: main, ...rest });

  it("has the same migrations on both sides of the upgrade, under two names", async () => {
    const [before, after] = [await older(INIT, SALE), await upgraded(INIT, SALE)];

    for (const pg of [databaseWith(oldRow(INIT), oldRow(SALE)), databaseWith(row(INIT), { ...oldRow(SALE), name: SALE })]) {
      expect(await status(pg, before, after)).toMatchObject({ state: "in_sync" });
    }

    expect(await status(databaseWith(oldRow(INIT), oldRow(SALE)), after, before)).toMatchObject({ state: "in_sync" });
  });

  it("tells what only one side has, by the name that the main checkout has for it, or else its own", async () => {
    const both = databaseWith(oldRow(INIT), oldRow(SALE));

    // The branch was upgraded, and has one more.
    expect(await status(both, await upgraded(INIT, SALE), await older(INIT))).toMatchObject({
      ahead: [SALE],
      behind: [],
      pending: [],
      state: "ahead",
    });

    expect(await status(databaseWith(oldRow(INIT)), await upgraded(INIT, SALE), await older(INIT))).toMatchObject({
      pending: [SALE],
      state: "pending",
    });

    expect(await status(databaseWith(oldRow(INIT)), await upgraded(INIT, SALE), await older(INIT, SALE))).toMatchObject({
      behind: [],
      pending: ["0001_add_sale"],
    });

    // Main was upgraded, and the branch has one more.
    expect(await status(both, await older(INIT, SALE), await upgraded(INIT))).toMatchObject({
      ahead: ["0001_add_sale"],
      behind: [],
      state: "ahead",
    });

    // Main was upgraded, and has one more.
    expect(await status(databaseWith(oldRow(INIT)), await older(INIT), await upgraded(INIT, TAX))).toMatchObject({
      ahead: [],
      behind: [TAX],
    });

    expect(await status(databaseWith(), await older(INIT), await upgraded(INIT))).toMatchObject({ pending: [INIT], state: "pending" });
  });

  it("knows them on origin too, while the upgrade is only on one of the two", async () => {
    const [before, after] = [await older(INIT, SALE), await upgraded(INIT, SALE)];
    const pg = databaseWith(oldRow(INIT), oldRow(SALE));

    for (const [main, isUpgraded] of [
      [before, true],
      [after, false],
    ] as const) {
      const originMigrations = await adapter.listMigrationsOnRef(refOf([INIT, SALE, TAX], isUpgraded), main, "origin/main");

      expect(await status(pg, main, main, { originMigrations })).toMatchObject({
        behindOrigin: [isUpgraded ? TAX : "0002_fix_tax"],
        state: "behind_origin",
      });
    }
  });

  it("gives two databases the same names, whichever of them has the upgrade", async () => {
    const [before, after] = [await older(INIT, SALE), await upgraded(INIT, SALE)];
    const databases = [databaseWith(oldRow(INIT), oldRow(SALE)), databaseWith(row(INIT), { ...oldRow(SALE), name: SALE })];

    for (const dirs of [
      [before, after],
      [after, before],
    ]) {
      const [one, other] = await Promise.all(databases.map((pg) => adapter.listAppliedMigrations(pg, "db", dirs)));

      expect(one).toEqual(other);
      expect(one).toEqual(dirs[0] === before ? ["0000_init", "0001_add_sale"] : [INIT, SALE]);
    }
  });

  it("tells which checkouts and refs lack the upgrade", async () => {
    const [before, after] = [await older(INIT), await upgraded(INIT)];

    expect(await Promise.all([before, after, await empty()].map((dir) => adapter.lacksUpgrade(dir)))).toEqual([true, false, false]);

    // Whatever the checkout itself is on.
    for (const dir of [before, after]) {
      expect(await adapter.lacksUpgrade(dir, { reader: refOf([INIT], false), ref: "main" })).toBe(true);
      expect(await adapter.lacksUpgrade(dir, { reader: refOf([INIT], true), ref: "main" })).toBe(false);
    }
  });

  it("can't be promoted to a main branch that lacks the upgrade, in its checkout or elsewhere", async () => {
    const [before, after] = [await older(INIT), await upgraded(INIT)];
    const lacking = { ahead: ["the upgrade to Drizzle Kit 1.0"], pending: [], promotable: false, state: "ahead" };
    const elsewhere = (lacksUpgrade: boolean) => ({ mainBranch: { lacksUpgrade, migrations: [INIT], name: "main" } });

    expect(await status(databaseWith(row(INIT)), after, before)).toMatchObject(lacking);
    expect(await status(databaseWith(row(INIT)), after, after, elsewhere(true))).toMatchObject(lacking);
    expect(await status(databaseWith(row(INIT)), after, after, elsewhere(false))).toMatchObject({ state: "in_sync" });
    expect(await status(databaseWith(oldRow(INIT)), after, before)).toMatchObject({ state: "in_sync" });
  });

  it("can be promoted to a main branch that lacks the upgrade when the base had it already", async () => {
    // Somebody tried 1.0 on the base. All that is copied from it has the names, and there is nothing to keep from it.
    const before = await older(INIT, SALE);
    const pg = databaseWith(row(INIT), oldRow(SALE));

    pg.dbs.add("base");
    pg.drizzleApplied.set("base", [row(INIT)]);
    expect(await status(pg, before, before)).toMatchObject({ state: "in_sync" });
    pg.drizzleApplied.set("base", "error");
    expect(await status(pg, before, before)).toMatchObject({ ahead: ["the upgrade to Drizzle Kit 1.0"] });
  });

  it("has not run what an older version ran after 1.0, which 1.0 runs again", async () => {
    // As on a branch of before the upgrade, with a copy of a base that has it.
    const pg = databaseWith(row(INIT), oldRow(SALE));
    const [before, after] = [await older(INIT, SALE), await upgraded(INIT, SALE)];

    for (const worktree of [before, after]) {
      expect(await status(pg, worktree, after)).toMatchObject({ ahead: [], pending: [SALE], promotable: false });
    }

    // Its worktree went on to something else.
    expect(await status(pg, await upgraded(INIT), after)).toMatchObject({ behind: [SALE], promotable: false });
    // First its code has to be on main.
    expect(await status(pg, before, await upgraded(INIT))).toMatchObject({ ahead: ["0001_add_sale"], pending: [] });
    // A merge goes by what was run.
    expect(await adapter.listAppliedMigrations(pg, "db", [after])).toEqual([INIT, SALE]);
  });

  it("knows a migration again that was noted by its older name", () => {
    expect(adapter.isRenamed("0001_add_sale", SALE)).toBe(true);
    // The other way round too, in a folder where the main branch is checked out again before that has the upgrade.
    expect(adapter.isRenamed(SALE, "0001_add_sale")).toBe(true);
    expect(adapter.isRenamed("0001_add_sale", TAX)).toBe(false);
    expect(adapter.isRenamed("0001_add_sale", "0002_add_sale")).toBe(false);
    expect(adapter.isRenamed(SALE, "20260109120000_add_sale")).toBe(false);
  });
});
