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
import type { MigrationAdapter } from "@branchkit/core/adapters/adapter";
import { buildMigrationDiff, type MigrationDiff } from "@branchkit/core/migration-sql";
import type { PgConnector } from "@branchkit/core/pg-ports";
import { assessMigrationStatus } from "@branchkit/core/worktree-migrations";
import { devDbNameForBranch, type NamingConfig } from "@branchkit/core/worktree-naming";
import type { WorktreeInfo } from "@branchkit/node/git";
import { resolveOriginMigrations } from "@branchkit/node/origin-migrations";
import { listedWorktreeDb } from "@branchkit/node/worktree-link";

import { requireLinkedWorktree } from "./linked-worktree";

export interface MigrationDiffDeps {
  adapter: MigrationAdapter;
  connector: PgConnector;
  getMainWorktreeRoot(): Promise<string>;
  /** Origin's default-branch migrations; injected so tests run without git. */
  getOriginMigrations?: (adapter: MigrationAdapter, mainWorktreePath: string) => Promise<{ migrations: string[] | null }>;
  /** `token`: the worktree's link token, when the listing read it. */
  listWorktrees(): Promise<Array<WorktreeInfo & { token?: string | null }>>;
  naming: NamingConfig;
}

const EMPTY_DIFF: MigrationDiff = { counts: { destructive: 0, total: 0, warn: 0 }, migrations: [] };

export async function worktreeMigrationDiff(deps: MigrationDiffDeps, worktreePath: string): Promise<MigrationDiff> {
  const worktrees = await deps.listWorktrees();
  const target = requireLinkedWorktree(worktrees, worktreePath, "schema diff");
  // Detached HEAD claims no database, so there is no applied history to diff against.
  if (!target.branch) {
    return EMPTY_DIFF;
  }
  // The worktree's database (linked, else derived); none yet → the name it will get.
  const dbName = (await listedWorktreeDb(deps.connector, deps.naming, worktrees, target)) ?? devDbNameForBranch(target.branch, deps.naming);

  const mainWorktree = worktrees.find((wt) => wt.isMain);
  const mainDir = mainWorktree ? mainWorktree.path : await deps.getMainWorktreeRoot().catch(() => null);

  const [mainOnDisk, worktreeOnDisk, applied, origin] = await Promise.all([
    mainDir ? deps.adapter.listOnDiskMigrations(mainDir) : Promise.resolve<string[]>([]),
    deps.adapter.listOnDiskMigrations(target.path),
    deps.adapter.listAppliedMigrations(deps.connector, dbName, [target.path, ...(mainDir ? [mainDir] : [])]),
    mainDir ? (deps.getOriginMigrations ?? resolveOriginMigrations)(deps.adapter, mainDir) : Promise.resolve({ migrations: null }),
  ]);

  // `applied === null` (DB missing/unreachable, or no adapter) reads as dbExists=false,
  // which collapses the assessment to the empty "unknown" state → an empty diff.
  const assessment = assessMigrationStatus({
    applied,
    dbExists: applied !== null,
    mainOnDisk,
    originMigrations: origin.migrations ?? undefined,
    worktreeOnDisk,
  });
  return buildMigrationDiff({
    assessment,
    mainDir: mainDir ?? null,
    readMigrationSql: (dir, name) => deps.adapter.readMigrationSql(dir, name),
    worktreeDir: target.path,
  });
}
