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
import type { PgConnector } from "./pg-ports";
import { listOnDiskMigrations } from "./worktree-migrations";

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
   */
  listAppliedMigrations(connector: PgConnector, dbName: string): Promise<string[] | null>;
  /** Migration folder names committed on disk in a worktree (sorted). */
  listOnDiskMigrations(worktreeDir: string): Promise<string[]>;
}

const PRISMA_APPLIED_QUERY = "SELECT migration_name FROM _prisma_migrations WHERE finished_at IS NOT NULL ORDER BY migration_name;";

/** Postgres "relation does not exist" — the `_prisma_migrations` table is absent. */
function isMissingRelationError(error: unknown): boolean {
  return Boolean(error && typeof error === "object" && "code" in error && (error as { code?: string }).code === "42P01");
}

/** Default Prisma migrations location relative to a worktree root. */
export const DEFAULT_PRISMA_MIGRATIONS_PATH = "prisma/migrations";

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

export class PrismaMigrationAdapter implements MigrationAdapter {
  readonly guardsPromote = true;
  private readonly migrationsPath: string;

  constructor(migrationsPath: string = DEFAULT_PRISMA_MIGRATIONS_PATH) {
    this.migrationsPath = migrationsPath;
  }

  listOnDiskMigrations(worktreeDir: string): Promise<string[]> {
    return listOnDiskMigrations(worktreeDir, this.migrationsPath);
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

  listOnDiskMigrations(_worktreeDir?: string): Promise<string[]> {
    return Promise.resolve([]);
  }

  listAppliedMigrations(_connector?: PgConnector, _dbName?: string): Promise<string[] | null> {
    return Promise.resolve(null);
  }
}
