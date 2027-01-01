import { mkdir, mkdtemp, readFile, rename, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import type { PgConnector, SqlClient } from "../pg-ports";
import { interceptQueries } from "../testing/fake-pg";
import { assessMigrationStatus } from "../worktree-migrations";
import type { DirEntry, RefTreeReader } from "./adapter";
import { findPrisma8Folder, findPrisma8MigrationsPath, Prisma8MigrationAdapter } from "./prisma-8";

const INIT = "20260101T0900_init";
const COUPON = "20260102T0900_coupon";
const INVOICE = "20260103T0900_invoice";
const INVOICE_AGAIN = "20260104T0900_invoice_again";
const OLD = "20250101000000_old";

type Edge = [name: string, from: string | null, to: string];

async function repo(edges: Edge[], prisma7: string[] = []): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "branchkit-p8-"));

  for (const [name, from, to] of edges) {
    const dir = join(root, "migrations/app", name);

    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, "migration.json"), JSON.stringify({ createdAt: name, from, to }));
  }

  for (const name of prisma7) {
    await mkdir(join(root, "prisma/migrations", name), { recursive: true });
  }

  return root;
}

interface Db {
  /** `[migration_name, origin, destination]`, oldest first. */
  ledger?: Array<[string, string | null, string]>;
  /** Names in `_prisma_migrations`; the table is missing when absent. */
  prisma7?: string[];
  signature?: string;
}

const missing = () => Object.assign(new Error("does not exist"), { code: "42P01" });

function connect({ ledger = [], prisma7, signature }: Db): PgConnector {
  const answer = (text: string): Record<string, unknown>[] => {
    if (text.includes("_prisma_migrations")) {
      if (!prisma7) {
        throw missing();
      }

      return prisma7.map((migration_name) => ({ migration_name }));
    }

    if (signature === undefined) {
      throw missing();
    }

    return text.includes("signatures")
      ? [{ core_hash: signature }]
      : ledger.map(([migration_name, origin_core_hash, destination_core_hash]) => ({
          destination_core_hash,
          migration_name,
          origin_core_hash,
        }));
  };

  const client = { query: async (text: string) => ({ rows: answer(text) }) } as unknown as SqlClient;

  return { withClient: (_db, fn) => fn(client) };
}

const adapter = new Prisma8MigrationAdapter();
const upgraded = new Prisma8MigrationAdapter("migrations/app", "prisma/migrations");

describe("findPrisma8MigrationsPath", () => {
  it("finds the application's migrations, also in a monorepo", async () => {
    expect(await findPrisma8MigrationsPath(await repo([[INIT, null, "h1"]]))).toBe("migrations/app");
    const root = await mkdtemp(join(tmpdir(), "branchkit-p8-"));

    await mkdir(join(root, "packages/db/migrations/app", INIT), { recursive: true });
    expect(await findPrisma8MigrationsPath(root)).toBe("packages/db/migrations/app");
  });

  it("ignores Prisma 7, other `app` directories, and an upgrade that has no Prisma 8 migration yet", async () => {
    const root = await repo([], [OLD]);

    await mkdir(join(root, "src/app/page"), { recursive: true });
    await mkdir(join(root, "migrations/app/refs"), { recursive: true });
    expect(await findPrisma8MigrationsPath(root)).toBeNull();
  });

  it("wants a directory `app` with a directory of a migration in it, whatever else is there", async () => {
    const at = (inMigrations: DirEntry[], inApp: DirEntry[]) =>
      findPrisma8MigrationsPath("/root", (path) => {
        const dirs: Record<string, DirEntry[]> = {
          "/root": [{ isDirectory: true, name: "migrations" }],
          "/root/migrations": inMigrations,
          "/root/migrations/app": inApp,
        };

        return dirs[path] ?? [];
      });

    const [app, init] = ["app", INIT].map((name) => ({ isDirectory: true, name }));
    const readme = { isDirectory: false, name: "README.md" };

    expect(await at([readme, app], [readme, init])).toBe("migrations/app");
    expect(await at([{ ...app, isDirectory: false }], [init])).toBeNull();
    expect(await at([{ ...app, name: "other" }], [init])).toBeNull();
    expect(await at([app], [{ ...init, isDirectory: false }])).toBeNull();
    expect(await at([app], [{ ...init, name: `old_${INIT}` }])).toBeNull();
  });
});

describe("listOnDiskMigrations", () => {
  it("lists the readable migrations by name", async () => {
    const root = await repo([
      [COUPON, "h1", "h2"],
      [INIT, null, "h1"],
    ]);

    await mkdir(join(root, "migrations/app/refs"));
    await mkdir(join(root, "migrations/app/20260105T0900_half_written"));
    expect(await adapter.listOnDiskMigrations(root)).toEqual([INIT, COUPON]);
    expect(await adapter.hasMigrationsSource(root)).toBe(true);
    expect(await adapter.hasMigrationsSource(await repo([]))).toBe(false);
  });

  it("leaves out what it can't read as a migration", async () => {
    const root = await repo([[INIT, null, "h1"]]);

    const files: Record<string, unknown> = {
      "20260105T0900_no_target": { from: "h1" },
      "20260106T0900_number": { from: "h1", to: 2 },
      "20260107T0900_no_origin": { to: "h2" },
      "20260108T0900_null": null,
    };

    for (const [name, content] of Object.entries(files)) {
      await mkdir(join(root, "migrations/app", name));
      await writeFile(join(root, "migrations/app", name, "migration.json"), JSON.stringify(content));
    }

    await writeFile(join(root, "migrations/app/20260109T0900_file"), "");
    expect(await adapter.listOnDiskMigrations(root)).toEqual([INIT]);
  });

  it("tells the newest side of a fork by when it was planned, not by its name", async () => {
    const root = await repo([
      [INIT, null, "h1"],
      [COUPON, "h1", "coupon"],
      [INVOICE, "h1", "invoice"],
      [INVOICE_AGAIN, "coupon", "both"],
    ]);

    // Named by hand: it is the oldest one, although its name says that it is the newest.
    const renamed = "20270101T0900_invoice";

    await rename(join(root, "migrations/app", INVOICE), join(root, "migrations/app", renamed));
    expect(await adapter.listOnDiskMigrations(root)).toEqual([INIT, COUPON, INVOICE_AGAIN]);

    // One without a date goes before the others.
    const dir = join(root, "migrations/app", renamed, "migration.json");

    await writeFile(dir, JSON.stringify({ createdAt: 20_270_101, from: "h1", to: "invoice" }));
    expect(await adapter.listOnDiskMigrations(root)).toEqual([INIT, COUPON, INVOICE_AGAIN]);
  });

  it("keeps both sides of a fork until one is planned again, then leaves out the obsolete one", async () => {
    const fork: Edge[] = [
      [INIT, null, "h1"],
      [COUPON, "h1", "coupon"],
      [INVOICE, "h1", "invoice"],
    ];

    expect(await adapter.listOnDiskMigrations(await repo(fork))).toEqual([INIT, COUPON, INVOICE]);

    expect(await adapter.listOnDiskMigrations(await repo([...fork, [INVOICE_AGAIN, "coupon", "both"]]))).toEqual([
      INIT,
      COUPON,
      INVOICE_AGAIN,
    ]);
  });
});

describe("listAppliedMigrations", () => {
  it("names every migration that leads to the database's contract, also a baseline that never ran", async () => {
    const root = await repo([
      [INIT, null, "h1"],
      [COUPON, "h1", "h2"],
      [INVOICE, "h2", "h3"],
    ]);

    expect(await adapter.listAppliedMigrations(connect({ ledger: [[COUPON, "h1", "h2"]], signature: "h2" }), "db", [root])).toEqual([
      INIT,
      COUPON,
    ]);
  });

  it("returns nothing for a database Prisma 8 has not signed, and null when it can't be read", async () => {
    const root = await repo([[INIT, null, "h1"]]);

    expect(await adapter.listAppliedMigrations(connect({}), "db", [root])).toEqual([]);
    const broken: PgConnector = { withClient: () => Promise.reject(new Error("connection refused")) };

    expect(await adapter.listAppliedMigrations(broken, "db", [root])).toBeNull();
  });

  it("takes a database without a row in its signatures for one that is not signed", async () => {
    const root = await repo([[INIT, null, "h1"]]);
    const client = { query: async () => ({ rows: [] }) } as unknown as SqlClient;

    expect(await adapter.listAppliedMigrations({ withClient: (_db, fn) => fn(client) }, "db", [root])).toEqual([]);
  });

  it("knows a contract that a migration starts from, though none on disk leads to it", async () => {
    // Its baseline was squashed away.
    const root = await repo([[COUPON, "h1", "h2"]]);

    expect(await adapter.listAppliedMigrations(connect({ ledger: [[INIT, null, "h1"]], signature: "h1" }), "db", [root])).toEqual([]);
  });

  it("finds a migration in any of the checkouts, which has no SQL", async () => {
    const [main, branch] = [await repo([[INIT, null, "h1"]]), await repo([[COUPON, "h1", "h2"]])];

    expect(await adapter.locate([main, branch], COUPON)).toEqual({ folder: "migrations/app", madeAt: "202601020900", sql: null });
    expect(await adapter.locate([main], COUPON)).toBeNull();
  });

  it("does not call a database that `db update` moved in sync", async () => {
    const root = await repo([[INIT, null, "h1"]]);

    const migrated = connect({
      ledger: [
        [INIT, "empty", "h1"],
        ["", "h1", "elsewhere"],
      ],
      signature: "elsewhere",
    });

    expect(await adapter.listAppliedMigrations(migrated, "db", [root])).toEqual([INIT, "elsewhere"]);
    // Adopted with `db sign`, so the ledger's first row starts at a contract it never recorded reaching.
    const adopted = connect({ ledger: [["", "h1", "elsewhere"]], signature: "elsewhere" });

    expect(await adapter.listAppliedMigrations(adopted, "db", [root])).toEqual([INIT, "elsewhere"]);
  });

  it("names a migration from another branch by the ledger, and compares databases without a checkout", async () => {
    const root = await repo([[INIT, null, "h1"]]);

    const db = connect({
      ledger: [
        [INIT, "empty", "h1"],
        [COUPON, "h1", "h2"],
      ],
      signature: "h2",
    });

    expect(await adapter.listAppliedMigrations(db, "db", [root])).toEqual([INIT, COUPON, "h2"]);
    expect(await adapter.listAppliedMigrations(db, "db")).toEqual([INIT, COUPON, "h2"]);
    // Nothing in the ledger either: only the contract is known.
    expect(await adapter.listAppliedMigrations(connect({ signature: "h9" }), "db", [root])).toEqual(["h9"]);
    // An adopted one starts its ledger at a contract that is nowhere.
    const adopted = connect({ ledger: [[COUPON, null, "h2"]], signature: "h2" });

    expect(await adapter.listAppliedMigrations(adopted, "db", [root])).toEqual([COUPON, "h2"]);
  });

  it("asks a database that ran an obsolete migration to migrate, not to merge", async () => {
    const root = await repo([
      [INIT, null, "h1"],
      [COUPON, "h1", "coupon"],
      [INVOICE, "h1", "invoice"],
      [INVOICE_AGAIN, "coupon", "both"],
    ]);

    const onDisk = await adapter.listOnDiskMigrations(root);
    const applied = await adapter.listAppliedMigrations(connect({ signature: "invoice" }), "db", [root, root]);

    expect(assessMigrationStatus({ applied, mainOnDisk: onDisk, worktreeOnDisk: onDisk })).toMatchObject({
      pending: [COUPON, INVOICE_AGAIN],
      state: "pending",
    });
  });

  it("survives a graph that goes back to an earlier contract", async () => {
    const root = await repo([
      [INIT, null, "h1"],
      [COUPON, "h1", "h2"],
      [INVOICE, "h2", "h1"],
    ]);

    expect(await adapter.listAppliedMigrations(connect({ signature: "h1" }), "db", [root])).toEqual([INIT, COUPON, INVOICE]);
  });
});

describe("a project upgraded from Prisma 7", () => {
  const edges: Edge[] = [
    [INIT, null, "h1"],
    [COUPON, "h1", "h2"],
  ];

  it("reports both histories, so a Prisma 7 migration only one branch has still shows", async () => {
    const main = await repo(edges, [OLD]);
    const applied = await upgraded.listAppliedMigrations(connect({ prisma7: [OLD, "20250202000000_mine"], signature: "h2" }), "db", [main]);
    const mainOnDisk = await upgraded.listOnDiskMigrations(main);

    expect(mainOnDisk).toEqual([OLD, INIT, COUPON]);
    expect(assessMigrationStatus({ applied, mainOnDisk, worktreeOnDisk: mainOnDisk }).ahead).toEqual(["20250202000000_mine"]);
  });

  it("tells the two apart in one directory, also a Prisma 7 baseline", async () => {
    const root = await repo(edges);

    await mkdir(join(root, "migrations/0_init"));
    const both = new Prisma8MigrationAdapter("migrations/app", "migrations");
    const onDisk = await both.listOnDiskMigrations(root);

    expect(onDisk).toEqual(["0_init", INIT, COUPON]);
    const applied = await both.listAppliedMigrations(connect({ prisma7: ["0_init"], signature: "h2" }), "db", [root]);

    expect(assessMigrationStatus({ applied, mainOnDisk: onDisk, worktreeOnDisk: onDisk }).state).toBe("in_sync");
  });

  it("counts the Prisma 7 migrations as applied in a database Prisma 8 built", async () => {
    const main = await repo(edges, [OLD]);

    expect(await upgraded.listAppliedMigrations(connect({ signature: "h2" }), "db", [main])).toEqual([OLD, INIT, COUPON]);
  });

  it("counts Prisma 8's as not applied in a database that was not signed yet", async () => {
    const main = await repo(edges, [OLD]);

    expect(await upgraded.listAppliedMigrations(connect({ prisma7: [OLD] }), "db", [main])).toEqual([OLD]);
    // Neither of them ever ran.
    expect(await upgraded.listAppliedMigrations(connect({}), "db", [main])).toEqual([]);
  });

  it("does not know what is applied when only the Prisma 7 history can't be read", async () => {
    const main = await repo(edges, [OLD]);

    const denied = (when: (sql: string) => boolean, db: Db) =>
      interceptQueries(connect(db), (run, text, values) =>
        when(text) ? Promise.reject(Object.assign(new Error("permission denied"), { code: "42501" })) : run(text, values)
      );

    const isPrisma7 = (sql: string) => sql.includes("_prisma_migrations");

    expect(await upgraded.listAppliedMigrations(denied(isPrisma7, { prisma7: [OLD], signature: "h2" }), "db", [main])).toBeNull();
    expect(await upgraded.listAppliedMigrations(denied(isPrisma7, { prisma7: [OLD] }), "db", [main])).toBeNull();
  });
});

describe("listMigrationsOnRef", () => {
  it("reads only the migrations the checkout lacks from the ref", async () => {
    const local = await repo([[INIT, null, "h1"]]);

    const origin = await repo([
      [INIT, null, "h1"],
      [COUPON, "h1", "h2"],
    ]);

    const read: string[] = [];

    const reader: RefTreeReader = {
      listTreeFiles: () => Promise.resolve([]),
      listTreeEntries: () => Promise.resolve([]),
      listTreeDirectories: async (_repo, _ref, path) => (path === "migrations/app" ? [INIT, COUPON, "refs"] : []),
      readTreeFile: (_repo, _ref, path) => {
        read.push(path);

        return readFile(join(origin, path), "utf8");
      },
    };

    expect(await adapter.listMigrationsOnRef(reader, local, "origin/main")).toEqual([INIT, COUPON]);
    expect(read).toEqual([`migrations/app/${COUPON}/migration.json`]);
  });
});

it("has Prisma 8's own command run, and guards a promote", () => {
  expect(adapter).toMatchObject({ guardsPromote: true, migrateCommand: "npx prisma db migrate", migrationsRelativePath: "migrations/app" });
});

it("offers no SQL to inspect, because Prisma 8 migrations are not .sql files", async () => {
  expect(adapter.migrationsDir()).toBeNull();
  expect(await adapter.readMigrationSql()).toBeNull();
});

describe("the folder that Prisma 8 ran on the databases of a project", () => {
  const FOLDERS = ["migrations/app", "users/app"];

  const find = async (...databases: Db[]): Promise<string | null> => {
    const [root, other] = [await repo([[INIT, null, "h1"]]), await repo([[COUPON, "u0", "u1"]])];

    await rename(join(other, "migrations"), join(root, "users"));

    const connector: PgConnector = { withClient: (name, fn) => connect(databases[Number(name)]).withClient(name, fn) };

    return findPrisma8Folder(connector, [...databases.keys()].map(String), FOLDERS, [join(root, "gone"), root]);
  };

  it("is the one with the contract that one of them has, which a migration leads to or from", async () => {
    const ledger: Db["ledger"] = [[COUPON, null, "u1"]];

    expect(await find({ ledger, signature: "u1" })).toBe("users/app");
    expect(await find({}, { ledger, signature: "u0" })).toBe("users/app");
    expect(await find({ ledger, signature: "h1" }, { signature: "u1" })).toBe("migrations/app");
  });

  it("is the first when nobody has that contract, and none when nothing was run", async () => {
    expect(await find({ ledger: [["", null, "h9"]], signature: "h9" })).toBe("migrations/app");
    // Only signed: that runs nothing.
    expect(await find({ signature: "u1" }, {})).toBeNull();
    expect(await findPrisma8Folder(connect({ ledger: [["", null, "h9"]], signature: "h9" }), ["db"], [], [])).toBeNull();
  });

  it("is the first when that can't be read, so that its adapter says so, and none in a project without Prisma 8", async () => {
    const connector: PgConnector = { withClient: () => Promise.reject(new Error("permission denied for schema prisma")) };

    expect(await findPrisma8Folder(connector, ["db"], ["migrations/app"], [])).toBe("migrations/app");
    expect(await findPrisma8Folder(connector, ["db"], [], [])).toBeNull();
  });
});
