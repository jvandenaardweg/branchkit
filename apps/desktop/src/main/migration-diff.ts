/**
 * On-demand full schema diff for one worktree — the uncached companion to the polled
 * severity counts in {@link ./topology}. Runs the migration assessment fresh and reads
 * every ahead/pending migration's SQL from the worktree and every behind migration's
 * SQL from the main checkout, so it doubles as the diff screen's Refresh.
 *
 * Deps-injected (git + adapter + connector) so it is unit-testable without Electron or
 * a live server. The renderer is never trusted: the requested path must be an exact,
 * non-main match in the project's own `git worktree list`.
 */
import type { MigrationAdapter } from "@pg-worktrees/core/adapters/adapter";
import { buildMigrationDiff, type MigrationDiff } from "@pg-worktrees/core/migration-sql";
import type { PgConnector } from "@pg-worktrees/core/pg-ports";
import { assessMigrationStatus } from "@pg-worktrees/core/worktree-migrations";
import { devDbNameForBranch, type NamingConfig } from "@pg-worktrees/core/worktree-naming";

import type { WorktreeInfo } from "./git";

export interface MigrationDiffDeps {
  adapter: MigrationAdapter;
  connector: PgConnector;
  getMainWorktreeRoot(): Promise<string>;
  listWorktrees(): Promise<WorktreeInfo[]>;
  naming: NamingConfig;
}

const EMPTY_DIFF: MigrationDiff = { counts: { destructive: 0, total: 0, warn: 0 }, migrations: [] };

export async function worktreeMigrationDiff(deps: MigrationDiffDeps, worktreePath: string): Promise<MigrationDiff> {
  const worktrees = await deps.listWorktrees();
  const target = worktrees.find((wt) => wt.path === worktreePath && !wt.isMain);
  if (!target) {
    throw new Error(`refusing schema diff for "${worktreePath}" — not a linked worktree of this project`);
  }
  // Detached HEAD claims no database, so there is no applied history to diff against.
  if (!target.branch) {
    return EMPTY_DIFF;
  }

  const mainWorktree = worktrees.find((wt) => wt.isMain);
  const mainDir = mainWorktree ? mainWorktree.path : await deps.getMainWorktreeRoot().catch(() => null);
  const dbName = devDbNameForBranch(target.branch, deps.naming);

  const [mainOnDisk, worktreeOnDisk, applied] = await Promise.all([
    mainDir ? deps.adapter.listOnDiskMigrations(mainDir) : Promise.resolve<string[]>([]),
    deps.adapter.listOnDiskMigrations(target.path),
    deps.adapter.listAppliedMigrations(deps.connector, dbName, [target.path, ...(mainDir ? [mainDir] : [])]),
  ]);

  // `applied === null` (DB missing/unreachable, or no adapter) reads as dbExists=false,
  // which collapses the assessment to the empty "unknown" state → an empty diff.
  const assessment = assessMigrationStatus({ applied, dbExists: applied !== null, mainOnDisk, worktreeOnDisk });
  return buildMigrationDiff({
    assessment,
    mainDir: mainDir ?? null,
    readMigrationSql: (dir, name) => deps.adapter.readMigrationSql(dir, name),
    worktreeDir: target.path,
  });
}
