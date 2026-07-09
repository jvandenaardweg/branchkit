/**
 * Pluggable migration adapter: lets the tool understand a project's migration
 * history (on-disk migration folders + applied migrations in a DB) without
 * hard-coding a single ORM. Ships a Prisma adapter and a "none" adapter.
 *
 * The `none` adapter deliberately reports no drift and applies no promote guard —
 * the app then allows promote with an explicit "cannot verify schema safety"
 * warning. Whenever a real adapter is present, the ahead/behind/pending promote
 * semantics from {@link ./worktree-migrations} are enforced.
 */
import { readdirSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";

import { isSafeMigrationName } from "./migration-sql";
import type { PgConnector } from "./pg-ports";
import type { PrismaMigrateStrategy } from "./project-schema";
import { listOnDiskMigrations, MIGRATION_DIR_PATTERN } from "./worktree-migrations";

export interface MigrationAdapter {
  /**
   * Whether this adapter enforces the promote guard + snapshot drift checks.
   * `false` for {@link NoneAdapter}, which disables both.
   */
  readonly guardsPromote: boolean;
  /**
   * Migration names applied in `dbName`.
   *  - `string[]` (possibly empty) when the history table exists.
   *  - `null` when the state is unknowable (DB unreachable, or no adapter).
   *
   * The names returned here must live in the same name space as
   * {@link listOnDiskMigrations} and {@link readMigrationSql}, because
   * {@link ./worktree-migrations.assessMigrationStatus} correlates them by exact string.
   * Prisma stores migration *names*, so this is a direct query; a hash-based tracker
   * (e.g. Drizzle's `__drizzle_migrations`, which records content hashes) would instead
   * need a `worktreeDir` hint here to map hashes back to names via its on-disk journal —
   * deliberately not added until such an adapter lands.
   */
  listAppliedMigrations(connector: PgConnector, dbName: string): Promise<string[] | null>;
  /** Migration folder names committed on disk in a worktree (sorted). */
  listOnDiskMigrations(worktreeDir: string): Promise<string[]>;
  /** The shell command to apply pending migrations, or `null` when unavailable. */
  readonly migrateCommand: string | null;
  /**
   * Absolute path of this worktree's migrations directory — the stable identity a scan
   * cache keys on (migration folders are immutable once written). `null` means this
   * adapter cannot supply SQL for inspection (the documented convention for
   * {@link NoneAdapter} and any future adapter whose migrations are not `.sql` files);
   * SQL inspection is then disabled while migration listing keeps working.
   */
  migrationsDir(worktreeDir: string): string | null;
  /** The migrations directory relative to a worktree root (e.g. `"prisma/migrations"`), or `null`. */
  readonly migrationsRelativePath: string | null;
  /**
   * The raw SQL text of migration `name` under `worktreeDir`, or `null` when it cannot
   * be read (missing file, or a name that fails the adapter's safety/naming checks).
   */
  readMigrationSql(worktreeDir: string, name: string): Promise<string | null>;
}

const PRISMA_APPLIED_QUERY = "SELECT migration_name FROM _prisma_migrations WHERE finished_at IS NOT NULL ORDER BY migration_name;";

/** Postgres "relation does not exist" — the `_prisma_migrations` table is absent. */
function isMissingRelationError(error: unknown): boolean {
  return Boolean(error && typeof error === "object" && "code" in error && (error as { code?: string }).code === "42P01");
}

/** Default Prisma migrations location relative to a worktree root. */
export const DEFAULT_PRISMA_MIGRATIONS_PATH = "prisma/migrations";

/** Directory entry as seen by {@link findPrismaMigrationsPath}; injectable so tests never touch the real fs. */
export interface DirEntry {
  isDirectory: boolean;
  name: string;
}
export type ListDirEntries = (path: string) => DirEntry[];

function readDirEntries(path: string): DirEntry[] {
  try {
    return readdirSync(path, { withFileTypes: true }).map((entry) => ({ isDirectory: entry.isDirectory(), name: entry.name }));
  } catch {
    return [];
  }
}

const SEARCH_SKIP_DIRS = new Set(["node_modules"]);
const SEARCH_MAX_DEPTH = 6;
const SEARCH_MAX_DIRS = 2000;

/**
 * A Prisma migrations dir carries a committed `migration_lock.toml`; a dir named
 * `migrations` holding timestamped entries counts too (lock file gitignored).
 */
function isPrismaMigrationsDir(name: string, entries: DirEntry[]): boolean {
  if (entries.some((entry) => !entry.isDirectory && entry.name === "migration_lock.toml")) {
    return true;
  }
  return name === "migrations" && entries.some((entry) => entry.isDirectory && MIGRATION_DIR_PATTERN.test(entry.name));
}

/**
 * Search a repo for its Prisma migrations directory (`prisma/migrations`,
 * `packages/db/prisma/schema/migrations`, …) so project creation can record the real
 * path instead of guessing the default. Breadth-first with hidden dirs and
 * node_modules skipped, so the shallowest match wins; depth/size capped to stay fast
 * on huge trees. Returns the repo-relative path, or null when the repo has none.
 */
export function findPrismaMigrationsPath(repoDir: string, list: ListDirEntries = readDirEntries): string | null {
  const queue: Array<{ depth: number; name: string; rel: string }> = [{ depth: 0, name: "", rel: "" }];
  let visited = 0;
  while (queue.length > 0) {
    const dir = queue.shift();
    visited += 1;
    if (!dir || visited > SEARCH_MAX_DIRS) {
      break;
    }
    const entries = list(dir.rel ? join(repoDir, dir.rel) : repoDir);
    if (dir.rel && isPrismaMigrationsDir(dir.name, entries)) {
      return dir.rel;
    }
    if (dir.depth >= SEARCH_MAX_DEPTH) {
      continue;
    }
    for (const entry of entries) {
      if (entry.isDirectory && !entry.name.startsWith(".") && !SEARCH_SKIP_DIRS.has(entry.name)) {
        queue.push({ depth: dir.depth + 1, name: entry.name, rel: dir.rel ? `${dir.rel}/${entry.name}` : entry.name });
      }
    }
  }
  return null;
}

/**
 * True if the database has a `_prisma_migrations` table (i.e. Prisma manages it).
 * Resolved via the connection's search_path, same as the adapter's own queries.
 * Distinct from {@link PrismaMigrationAdapter.listAppliedMigrations}, which returns
 * `[]` for both "table absent" and "table empty". Errors other than a missing
 * relation (unreachable server, bad role, …) are rethrown.
 */
export async function detectPrismaMigrations(connector: PgConnector, dbName: string): Promise<boolean> {
  try {
    await connector.withClient(dbName, (client) => client.query("SELECT 1 FROM _prisma_migrations LIMIT 1;"));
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

export class PrismaMigrationAdapter implements MigrationAdapter {
  readonly guardsPromote = true;
  readonly migrateCommand: string;
  readonly migrationsRelativePath: string;
  private readonly migrationsPath: string;

  constructor(migrationsPath: string = DEFAULT_PRISMA_MIGRATIONS_PATH, migrateStrategy: PrismaMigrateStrategy = "migrate-deploy") {
    this.migrationsPath = migrationsPath;
    this.migrationsRelativePath = migrationsPath;
    this.migrateCommand = PRISMA_COMMANDS[migrateStrategy];
  }

  listOnDiskMigrations(worktreeDir: string): Promise<string[]> {
    return listOnDiskMigrations(worktreeDir, this.migrationsPath);
  }

  migrationsDir(worktreeDir: string): string {
    return join(worktreeDir, this.migrationsPath);
  }

  async readMigrationSql(worktreeDir: string, name: string): Promise<string | null> {
    // Two-layer name check: the shared traversal defense plus Prisma's own folder
    // pattern (`<timestamp>_<name>`), so a crafted name can neither escape the dir nor
    // point at a non-migration folder.
    if (!isSafeMigrationName(name) || !MIGRATION_DIR_PATTERN.test(name)) {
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
        const { rows } = await client.query<{ migration_name: string }>(PRISMA_APPLIED_QUERY);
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

/** For projects with no migration framework: disables drift + promote guard. */
export class NoneAdapter implements MigrationAdapter {
  readonly guardsPromote = false;
  readonly migrateCommand = null;
  readonly migrationsRelativePath = null;

  listOnDiskMigrations(_worktreeDir?: string): Promise<string[]> {
    return Promise.resolve([]);
  }

  migrationsDir(_worktreeDir?: string): string | null {
    return null;
  }

  readMigrationSql(_worktreeDir?: string, _name?: string): Promise<string | null> {
    return Promise.resolve(null);
  }

  listAppliedMigrations(_connector?: PgConnector, _dbName?: string): Promise<string[] | null> {
    return Promise.resolve(null);
  }
}
