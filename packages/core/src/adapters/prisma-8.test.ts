import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import type { PgConnector, SqlClient } from "../pg-ports";
import { assessMigrationStatus } from "../worktree-migrations";
import type { RefTreeReader } from "./adapter";
import { findPrisma8MigrationsPath, Prisma8MigrationAdapter } from "./prisma-8";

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
    expect(assessMigrationStatus({ applied, dbExists: true, mainOnDisk: onDisk, worktreeOnDisk: onDisk })).toMatchObject({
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
    expect(assessMigrationStatus({ applied, dbExists: true, mainOnDisk, worktreeOnDisk: mainOnDisk }).ahead).toEqual([
      "20250202000000_mine",
    ]);
  });

  it("counts the Prisma 7 migrations as applied in a database Prisma 8 built", async () => {
    const main = await repo(edges, [OLD]);
    expect(await upgraded.listAppliedMigrations(connect({ signature: "h2" }), "db", [main])).toEqual([OLD, INIT, COUPON]);
  });

  it("counts Prisma 8's as not applied in a database that was not signed yet", async () => {
    const main = await repo(edges, [OLD]);
    expect(await upgraded.listAppliedMigrations(connect({ prisma7: [OLD] }), "db", [main])).toEqual([OLD]);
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

it("offers no SQL to inspect, because Prisma 8 migrations are not .sql files", async () => {
  expect(adapter.migrationsDir()).toBeNull();
  expect(await adapter.readMigrationSql()).toBeNull();
});
