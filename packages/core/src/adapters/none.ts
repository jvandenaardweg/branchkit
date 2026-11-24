import type { PgConnector } from "../pg-ports";
import type { MigrationAdapter, RefTreeReader } from "./adapter";

/** For projects with no migration framework: disables drift + promote guard. */
export class NoneAdapter implements MigrationAdapter {
  readonly guardsPromote = false;
  readonly migrateCommand = null;
  readonly migrationsRelativePath = null;

  listOnDiskMigrations(_worktreeDir?: string): Promise<string[]> {
    return Promise.resolve([]);
  }

  hasMigrationsSource(_worktreeDir?: string): Promise<boolean> {
    return Promise.resolve(false);
  }

  listMigrationsOnRef(_reader?: RefTreeReader, _repoDir?: string, _ref?: string): Promise<string[]> {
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
