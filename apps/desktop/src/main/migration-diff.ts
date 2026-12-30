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
import { readMigrationStatus } from "@branchkit/core/worktree-migrations";
import type { NamingConfig } from "@branchkit/core/worktree-naming";
import { listedWorktreeDb } from "@branchkit/node/checkout";
import type { WorktreeInfo } from "@branchkit/node/git";
import { type OriginMigrations, resolveOriginMigrations } from "@branchkit/node/origin-migrations";

import { requireLinkedWorktree } from "./linked-worktree";

export interface MigrationDiffDeps {
  adapter: MigrationAdapter;
  connector: PgConnector;
  getMainWorktreeRoot(): Promise<string>;
  /** Origin's default-branch migrations; injected so tests run without git. */
  getOriginMigrations?: (
    adapter: MigrationAdapter,
    mainWorktreePath: string
  ) => Promise<Pick<OriginMigrations, "mainBranch" | "migrations">>;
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

  // None yet, or its name is another worktree's or clone's: nothing to compare (as in the data diff).
  const dbName = await listedWorktreeDb(deps.connector, deps.naming, worktrees, target);

  if (dbName === null) {
    return EMPTY_DIFF;
  }

  const mainWorktree = worktrees.find((wt) => wt.isMain);
  const mainDir = mainWorktree ? mainWorktree.path : await deps.getMainWorktreeRoot().catch(() => null);

  const origin = mainDir ? await (deps.getOriginMigrations ?? resolveOriginMigrations)(deps.adapter, mainDir) : null;

  // Empty when the applied migrations can't be read (DB missing/unreachable, or no adapter) → an empty diff.
  const assessment = await readMigrationStatus(
    { connector: deps.connector, migrations: deps.adapter, naming: deps.naming },
    dbName,
    target.path,
    { mainBranch: origin?.mainBranch, mainWorktreePath: mainDir, originMigrations: origin?.migrations }
  );

  return buildMigrationDiff({
    assessment,
    mainDir: mainDir ?? null,
    readMigrationSql: (dir, name) => deps.adapter.readMigrationSql(dir, name),
    worktreeDir: target.path,
  });
}
