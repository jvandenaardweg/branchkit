/**
 * The `AdapterFixture` abstraction: one implementation per adapter that produces the
 * exact on-disk artifacts and SQL-seeded ledger the real adapter reads, so a single
 * matrix suite drives both Prisma and Drizzle through identical CLI flows.
 *
 * The artifacts are hand-authored (not toolchain-generated) so they pin the adapters'
 * assumptions about `_prisma_migrations` / `drizzle.__drizzle_migrations` directly;
 * Tier 2 (toolchain.*.integration.test.ts) separately proves the real toolchains
 * write ledgers these adapters read the same way.
 */
import { createHash } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

import type { MigrationSettings } from "@branchkit/core/project-schema";

import type { RunSql } from "./harness";

export interface AdapterFixture {
  name: "prisma" | "drizzle";
  /** The three migration identifiers, in order (prisma: timestamped dirs; drizzle: tags). */
  migrations: readonly [string, string, string];
  /** The `cli-projects.json` migration entry pointing at this adapter's on-disk dir. */
  migrationSettings(): MigrationSettings;
  /** Write the on-disk migration artifacts (+ detection markers) for `names` under `dir`. */
  writeMigrations(dir: string, names: readonly string[]): Promise<void>;
  /** Seed the applied-migration ledger in `db` for `names` (idempotent — safe to re-seed a superset). */
  seedLedger(run: RunSql, db: string, names: readonly string[]): Promise<void>;
  /** Prisma only: an applied row with `finished_at = NULL` (the adapter's `WHERE finished_at IS NOT NULL` blind spot). */
  seedUnfinished?(run: RunSql, db: string, name: string): Promise<void>;
  /** Count applied rows in the ledger (proves rows survived dump/restore + TEMPLATE clone). */
  countApplied(run: RunSql, db: string): Promise<number>;
}

// ---------------------------------------------------------------------------
// Prisma
// ---------------------------------------------------------------------------

const PRISMA_MIGRATIONS: readonly [string, string, string] = ["20240101000000_m1", "20240102000000_m2", "20240103000000_m3"];

/** The canonical `_prisma_migrations` DDL (the 8 columns Prisma creates). */
const PRISMA_LEDGER_DDL = `CREATE TABLE IF NOT EXISTS _prisma_migrations (
  id varchar(36) PRIMARY KEY,
  checksum varchar(64) NOT NULL,
  finished_at timestamptz,
  migration_name varchar(255) NOT NULL,
  logs text,
  rolled_back_at timestamptz,
  started_at timestamptz NOT NULL DEFAULT now(),
  applied_steps_count integer NOT NULL DEFAULT 0
);`;

export const prismaFixture: AdapterFixture = {
  name: "prisma",
  migrations: PRISMA_MIGRATIONS,
  migrationSettings: () => ({ type: "prisma", migrationsPath: "prisma/migrations" }),

  async writeMigrations(dir, names) {
    const migrationsDir = join(dir, "prisma", "migrations");

    await mkdir(migrationsDir, { recursive: true });
    await writeFile(join(migrationsDir, "migration_lock.toml"), 'provider = "postgresql"\n');

    for (const name of names) {
      const dirForName = join(migrationsDir, name);

      await mkdir(dirForName, { recursive: true });
      await writeFile(join(dirForName, "migration.sql"), `-- ${name}\nCREATE TABLE IF NOT EXISTS "${name}_marker" (id integer);\n`);
    }
  },

  async seedLedger(run, db, names) {
    await run(db, PRISMA_LEDGER_DDL);

    for (const name of names) {
      await run(
        db,
        `INSERT INTO _prisma_migrations (id, checksum, finished_at, migration_name, applied_steps_count)
         VALUES ($1, $2, now(), $3, 1) ON CONFLICT (id) DO NOTHING;`,
        [`e2e-${name}`, "0".repeat(64), name]
      );
    }
  },

  async seedUnfinished(run, db, name) {
    await run(db, PRISMA_LEDGER_DDL);

    await run(
      db,
      `INSERT INTO _prisma_migrations (id, checksum, finished_at, migration_name, applied_steps_count)
       VALUES ($1, $2, NULL, $3, 0) ON CONFLICT (id) DO NOTHING;`,
      [`e2e-${name}-unfinished`, "0".repeat(64), name]
    );
  },

  async countApplied(run, db) {
    const rows = await run(db, "SELECT count(*)::int AS c FROM _prisma_migrations WHERE finished_at IS NOT NULL");

    return Number(rows[0].c);
  },
};

// ---------------------------------------------------------------------------
// Drizzle
// ---------------------------------------------------------------------------

const DRIZZLE_MIGRATIONS: readonly [string, string, string] = ["0000_m1", "0001_m2", "0002_m3"];

// A fixed folder-generation base so the journal `when` (which the adapter maps back to
// a tag) is deterministic and matches the ledger's `created_at`.
const DRIZZLE_WHEN_BASE = 1_700_000_000_000;

function drizzleIdx(tag: string): number {
  return DRIZZLE_MIGRATIONS.indexOf(tag as (typeof DRIZZLE_MIGRATIONS)[number]);
}

function drizzleWhen(tag: string): number {
  return DRIZZLE_WHEN_BASE + drizzleIdx(tag);
}

/** Deterministic `.sql` content, so the sha256 hash fallback is stable across writers. */
function drizzleSql(tag: string): string {
  return `-- ${tag}\nCREATE TABLE IF NOT EXISTS "${tag}" (id integer);\n`;
}

function drizzleHash(tag: string): string {
  return createHash("sha256").update(drizzleSql(tag)).digest("hex");
}

export const drizzleFixture: AdapterFixture = {
  name: "drizzle",
  migrations: DRIZZLE_MIGRATIONS,
  migrationSettings: () => ({ type: "drizzle", migrationsPath: "drizzle" }),

  async writeMigrations(dir, names) {
    const drizzleDir = join(dir, "drizzle");
    const metaDir = join(drizzleDir, "meta");

    await mkdir(metaDir, { recursive: true });

    for (const tag of names) {
      await writeFile(join(drizzleDir, `${tag}.sql`), drizzleSql(tag));
    }

    // Rewritten wholesale each call, matching how drizzle-kit regenerates the journal.
    const journal = {
      version: "7",
      dialect: "postgresql",
      entries: names.map((tag) => ({ idx: drizzleIdx(tag), version: "7", when: drizzleWhen(tag), tag, breakpoints: true })),
    };

    await writeFile(join(metaDir, "_journal.json"), `${JSON.stringify(journal, null, 2)}\n`);
  },

  async seedLedger(run, db, names) {
    await run(db, "CREATE SCHEMA IF NOT EXISTS drizzle;");

    await run(
      db,
      'CREATE TABLE IF NOT EXISTS "drizzle"."__drizzle_migrations" (id SERIAL PRIMARY KEY, hash text NOT NULL, created_at bigint);'
    );

    for (const tag of names) {
      // Idempotent by created_at (the primary key the adapter maps via), so re-seeding a
      // superset appends only the new rows.
      await run(
        db,
        `INSERT INTO "drizzle"."__drizzle_migrations" (hash, created_at)
         SELECT $1, $2 WHERE NOT EXISTS (SELECT 1 FROM "drizzle"."__drizzle_migrations" WHERE created_at = $2);`,
        [drizzleHash(tag), drizzleWhen(tag)]
      );
    }
  },

  async countApplied(run, db) {
    const rows = await run(db, 'SELECT count(*)::int AS c FROM "drizzle"."__drizzle_migrations"');

    return Number(rows[0].c);
  },
};
