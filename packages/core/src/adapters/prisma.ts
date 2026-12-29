import { readFile, stat } from "node:fs/promises";
import { join } from "node:path";

import { isSafeMigrationName } from "../migration-sql";
import type { PgConnector } from "../pg-ports";
import { DEFAULT_PRISMA_MIGRATIONS_PATH, type PrismaMigrateStrategy } from "../project-schema";
import {
  type DirEntry,
  findRepoDir,
  isMissingRelationError,
  type ListDirEntries,
  type MaybePromise,
  type MigrationAdapter,
  readDirEntries,
  type RefTreeReader,
} from "./adapter";
import { hasDrizzleFolders } from "./drizzle";

/** Prisma's migration bookkeeping table. */
export const PRISMA_MIGRATIONS_TABLE = "_prisma_migrations";

/** The table in `schema`, the one that Prisma is told in `?schema=`; without one, where the search_path finds it. */
const migrationsTable = (schema: string | undefined): string =>
  schema ? `"${schema.replaceAll('"', '""')}"."${PRISMA_MIGRATIONS_TABLE}"` : PRISMA_MIGRATIONS_TABLE;

// Prisma migration dirs are `<14-digit timestamp>_<name>`, but the name suffix is
// optional (`prisma migrate dev` accepts an empty name), so a bare timestamp counts too.
const DATED_MIGRATION_DIR_PATTERN = /^\d{14}(_|$)/;

/**
 * Those, and the names that sort before every date: Prisma's guides have people make `0_init` as a
 * baseline and `000000000000_squashed_migrations`.
 */
export const PRISMA_MIGRATION_DIR_PATTERN = /^(\d{14}|0\d*)(_|$)/;

/**
 * A Prisma migrations dir carries a committed `migration_lock.toml`; a dir named
 * `migrations` holding timestamped entries counts too (lock file gitignored). Not one
 * with only `0_init` or `0001_init`: other tools number theirs like that. Nor one of
 * Drizzle Kit 1.0, which dates its folders too.
 */
async function isPrismaMigrationsDir(
  name: string,
  entries: DirEntry[],
  listChild: (rel: string) => MaybePromise<DirEntry[]>
): Promise<boolean> {
  if (entries.some((entry) => !entry.isDirectory && entry.name === "migration_lock.toml")) {
    return true;
  }

  return (
    name === "migrations" &&
    entries.some((entry) => entry.isDirectory && DATED_MIGRATION_DIR_PATTERN.test(entry.name)) &&
    !(await hasDrizzleFolders(entries, listChild))
  );
}

/**
 * Search a repo for its Prisma migrations directory (`prisma/migrations`,
 * `packages/db/prisma/schema/migrations`, …) so project creation can record the real
 * path instead of guessing the default. Breadth-first with hidden dirs and
 * node_modules skipped, so the shallowest match wins; depth/size capped to stay fast
 * on huge trees. Returns the repo-relative path, or null when the repo has none.
 */
export async function findPrismaMigrationsPath(
  repoDir: string,
  list: ListDirEntries = readDirEntries,
  isListed = false
): Promise<string | null> {
  // Probe the conventional location first — app-free installs re-run this on
  // every hook-triggered ensure, and the walk visits up to 2000 directories.
  // The probe applies the exact matcher the walk would.
  const conventional = await list(join(repoDir, DEFAULT_PRISMA_MIGRATIONS_PATH));

  if (await isPrismaMigrationsDir("migrations", conventional, (rel) => list(join(repoDir, DEFAULT_PRISMA_MIGRATIONS_PATH, rel)))) {
    return DEFAULT_PRISMA_MIGRATIONS_PATH;
  }

  return findRepoDir(repoDir, list, isPrismaMigrationsDir, isListed);
}

/**
 * True if the database has a `_prisma_migrations` table (i.e. Prisma manages it).
 * Looked for in `schema`, or else via the connection's search_path, same as the adapter's own queries.
 * Distinct from {@link PrismaMigrationAdapter.listAppliedMigrations}, which returns
 * `[]` for both "table absent" and "table empty". Errors other than a missing
 * relation (unreachable server, bad role, …) are rethrown.
 */
export async function detectPrismaMigrations(connector: PgConnector, dbName: string, schema?: string): Promise<boolean> {
  try {
    await connector.withClient(dbName, (client) => client.query(`SELECT 1 FROM ${migrationsTable(schema)} LIMIT 1;`));

    return true;
  } catch (error) {
    if (isMissingRelationError(error)) {
      return false;
    }

    throw error;
  }
}

const PRISMA_COMMANDS: Record<PrismaMigrateStrategy, string> = {
  "migrate-deploy": "npx prisma migrate deploy",
  "migrate-dev": "npx prisma migrate dev",
  "db-push": "npx prisma db push",
};

/**
 * Migration folders committed in a worktree (each is one Prisma migration).
 * `migrationsRelativePath` is the migrations dir relative to a worktree root (e.g.
 * `"prisma/migrations"`) — the desktop app points this at any repo's migrations dir.
 */
async function listOnDiskMigrations(worktreePath: string, migrationsRelativePath: string): Promise<string[]> {
  return (await readDirEntries(join(worktreePath, migrationsRelativePath)))
    .filter((entry) => entry.isDirectory && PRISMA_MIGRATION_DIR_PATTERN.test(entry.name))
    .map((entry) => entry.name)
    .sort();
}

export class PrismaMigrationAdapter implements MigrationAdapter {
  readonly guardsPromote = true;
  readonly migrateCommand: string;
  readonly migrationsRelativePath: string;
  /** The one that the connection string names, where Prisma then keeps its table. */
  readonly schema: string | undefined;

  constructor(
    migrationsPath: string = DEFAULT_PRISMA_MIGRATIONS_PATH,
    migrateStrategy: PrismaMigrateStrategy = "migrate-deploy",
    schema?: string
  ) {
    this.migrationsRelativePath = migrationsPath;
    this.schema = schema;
    this.migrateCommand = PRISMA_COMMANDS[migrateStrategy];
  }

  listOnDiskMigrations(worktreeDir: string): Promise<string[]> {
    return listOnDiskMigrations(worktreeDir, this.migrationsRelativePath);
  }

  async hasMigrationsSource(worktreeDir: string): Promise<boolean> {
    try {
      return (await stat(join(worktreeDir, this.migrationsRelativePath))).isDirectory();
    } catch {
      return false;
    }
  }

  async listMigrationsOnRef(reader: RefTreeReader, repoDir: string, ref: string): Promise<string[]> {
    const names = await reader.listTreeDirectories(repoDir, ref, this.migrationsRelativePath);

    return names.filter((n) => PRISMA_MIGRATION_DIR_PATTERN.test(n)).sort();
  }

  migrationsDir(worktreeDir: string): string {
    return join(worktreeDir, this.migrationsRelativePath);
  }

  async readMigrationSql(worktreeDir: string, name: string): Promise<string | null> {
    // Two-layer name check: the shared traversal defense plus Prisma's own folder
    // pattern (`<timestamp>_<name>`), so a crafted name can neither escape the dir nor
    // point at a non-migration folder.
    if (!isSafeMigrationName(name) || !PRISMA_MIGRATION_DIR_PATTERN.test(name)) {
      return null;
    }

    try {
      return await readFile(join(this.migrationsDir(worktreeDir), name, "migration.sql"), "utf8");
    } catch {
      return null;
    }
  }

  async listAppliedMigrations(connector: PgConnector, dbName: string): Promise<string[] | null> {
    try {
      return await connector.withClient(dbName, async (client) => {
        const { rows } = await client.query<{ migration_name: string }>(
          `SELECT migration_name FROM ${migrationsTable(this.schema)} WHERE finished_at IS NOT NULL ORDER BY migration_name;`
        );

        return rows.map((row) => row.migration_name);
      });
    } catch (error) {
      // A missing `_prisma_migrations` table (Postgres 42P01) genuinely means "no
      // migrations applied"; anything else is treated as unknown (null).
      if (isMissingRelationError(error)) {
        return [];
      }

      return null;
    }
  }
}
