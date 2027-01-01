import type { MigrationAdapter } from "./adapters/adapter";
import type { PgConnector } from "./pg-ports";
import type { NamingConfig } from "./worktree-naming";

type MigrationState = "ahead" | "behind" | "behind_origin" | "in_sync" | "pending" | "unknown";

export interface MigrationAssessment {
  /**
   * Applied in the worktree DB but missing from the main checkout on disk — blocks promote. An upgrade of the migration tool
   * that main lacks is one of these too: what the older version there runs on the new base, the newer one can run once more.
   */
  ahead: string[];
  /**
   * Subset of `ahead` that is already committed on origin's default branch (as last
   * fetched) — the local main checkout just hasn't pulled it. Same block, different
   * remedy: pull main instead of merging the branch.
   */
  aheadMergedUpstream: string[];
  /**
   * On the main checkout's disk but not applied in this worktree's DB, and not even
   * present as a migration file here (so `db:migrate:apply` alone can't fix it — the
   * branch needs to merge/rebase from main first). Blocks promote: without this check,
   * a worktree branched before a migration landed on main could promote and silently
   * regress BASE_DB's schema.
   */
  behind: string[];
  /**
   * Committed on origin's default branch (as last fetched) but absent everywhere
   * locally: not applied, not on the main checkout's disk, not on this worktree's
   * disk. Blocks promote — a stale main checkout would otherwise let a promote
   * regress BASE_DB behind origin. Remedy: pull the main checkout.
   */
  behindOrigin: string[];
  pending: string[];
  promotable: boolean;
  state: MigrationState;
}

/** Local main checkout vs origin's default branch (as last fetched), same namespace as migration names. */
export interface MainCheckoutDrift {
  /** On the main checkout's disk but not committed on origin — unpushed or uncommitted migrations. */
  localOnly: string[];
  /** Committed on origin but missing from the main checkout's disk — the checkout is stale; pull. */
  originOnly: string[];
}

/** Compare the main checkout's on-disk migrations against origin's default branch. */
export function mainCheckoutDrift(mainOnDisk: string[], originMigrations: string[]): MainCheckoutDrift {
  const mainSet = new Set(mainOnDisk);
  const originSet = new Set(originMigrations);

  return {
    localOnly: mainOnDisk.filter((name) => !originSet.has(name)),
    originOnly: originMigrations.filter((name) => !mainSet.has(name)),
  };
}

/** Migrations committed on the default branch but not yet applied in the base DB. */
export function basePendingMigrations(applied: string[] | null, defaultBranchOnDisk: string[]): string[] {
  if (applied === null) {
    return [];
  }

  return missingFrom(applied, defaultBranchOnDisk);
}

/**
 * The names in `expected` that are absent from `target`, in `expected`'s order — a
 * plain set difference (`expected \ target`). Read it as "what's missing from
 * `target`": `missingFrom(snapshotApplied, baseApplied)` is the base migrations the
 * snapshot lacks (snapshot behind); swapping the args gives what it has extra (ahead).
 */
export function missingFrom(target: string[], expected: string[]): string[] {
  const targetSet = new Set(target);

  return expected.filter((name) => !targetSet.has(name));
}

/** A promote-blocking migration state, in the order {@link firstPromoteBlocker} checks them. */
type PromoteBlockerReason = "ahead" | "behind" | "behind_origin" | "pending";

/**
 * The first reason a promote is blocked, checked ahead → behind → behind-origin →
 * pending, with that set's migration names; null when nothing blocks. The single
 * source of the precedence that `assessMigrationStatus`'s `state`, the promote guard
 * and the promote-safety presentation all follow.
 */
export function firstPromoteBlocker(
  assessment: Pick<MigrationAssessment, "ahead" | "behind" | "behindOrigin" | "pending">
): { migrations: string[]; reason: PromoteBlockerReason } | null {
  if (assessment.ahead.length > 0) {
    return { migrations: assessment.ahead, reason: "ahead" };
  }

  if (assessment.behind.length > 0) {
    return { migrations: assessment.behind, reason: "behind" };
  }

  if (assessment.behindOrigin.length > 0) {
    return { migrations: assessment.behindOrigin, reason: "behind_origin" };
  }

  if (assessment.pending.length > 0) {
    return { migrations: assessment.pending, reason: "pending" };
  }

  return null;
}

const UNKNOWN_ASSESSMENT: MigrationAssessment = {
  ahead: [],
  aheadMergedUpstream: [],
  behind: [],
  behindOrigin: [],
  pending: [],
  promotable: false,
  state: "unknown",
};

/**
 * Compare a worktree DB's applied migrations against disk state.
 *
 * Promote is safe only when every applied migration exists on the **main checkout**,
 * the worktree isn't missing a migration that main already has, and the worktree has
 * no pending (on-disk but unapplied) migrations.
 *
 * `originMigrations` (names committed on origin's default branch, as last fetched) is
 * optional: when omitted, `aheadMergedUpstream`/`behindOrigin` are empty and the
 * result is identical to the origin-unaware assessment.
 */
export function assessMigrationStatus({
  applied,
  mainOnDisk,
  originMigrations,
  worktreeOnDisk,
}: {
  /** Null when there is no database, or when that can't be read. */
  applied: string[] | null;
  mainOnDisk: string[];
  originMigrations?: string[];
  worktreeOnDisk: string[];
}): MigrationAssessment {
  if (applied === null) {
    return UNKNOWN_ASSESSMENT;
  }

  const mainSet = new Set(mainOnDisk);
  const appliedSet = new Set(applied);
  const worktreeOnDiskSet = new Set(worktreeOnDisk);
  const originSet = new Set(originMigrations);
  const ahead = applied.filter((name) => !mainSet.has(name));
  const aheadMergedUpstream = ahead.filter((name) => originSet.has(name));
  const behind = mainOnDisk.filter((name) => !appliedSet.has(name) && !worktreeOnDiskSet.has(name));

  const behindOrigin = (originMigrations ?? []).filter(
    (name) => !appliedSet.has(name) && !mainSet.has(name) && !worktreeOnDiskSet.has(name)
  );

  const pending = worktreeOnDisk.filter((name) => !appliedSet.has(name));

  const blocker = firstPromoteBlocker({ ahead, behind, behindOrigin, pending });

  return {
    ahead,
    aheadMergedUpstream,
    behind,
    behindOrigin,
    pending,
    promotable: blocker === null,
    state: blocker?.reason ?? "in_sync",
  };
}

/** What the migrations of a worktree's database are judged by. Best effort: what isn't known is left out. */
export interface MigrationReference {
  /**
   * What is committed on the main branch, when the primary checkout has a branch with a database of its own checked
   * out: its files are that branch's then. Null or absent when they are what the base goes by. `contents` and `lacksUpgrade`: as the adapter has them.
   */
  mainBranch?: { contents?: Record<string, string>; lacksUpgrade?: boolean; migrations: string[]; name: string } | null;
  /** What is on the primary checkout's disk, for a caller that has read it: the same for every worktree. */
  mainOnDisk?: string[];
  mainWorktreePath: string | null;
  /** Migration names committed on origin's default branch (as last fetched); null/undefined when unresolvable. */
  originMigrations?: string[] | null;
}

/** `names`, where one of `own` that has something else in it than in `main` counts as another migration. */
export const namesBeside = (names: string[], own: Record<string, string>, main: Record<string, string>): string[] =>
  names.map((name) => (name in own && name in main && own[name] !== main[name] ? `${name} (not the same file: ${own[name]})` : name));

/**
 * Read what is applied in `database` (null: there is none) and what is on disk in its worktree, and judge that: for the
 * promote guard and for everything that shows whether a promote is safe, so that these can't differ. `unknown` when the
 * applied migrations can't be read.
 */
export async function readMigrationStatus(
  { connector, migrations, naming }: { connector: PgConnector; migrations: MigrationAdapter; naming: Pick<NamingConfig, "baseDbName"> },
  database: string | null,
  worktreePath: string,
  { mainBranch, mainOnDisk, mainWorktreePath, originMigrations }: MigrationReference
): Promise<MigrationAssessment> {
  // The primary checkout first: what `mainOnDisk` and the others have is named as it is there.
  const journalDirs = mainWorktreePath === null ? [worktreePath] : [mainWorktreePath, worktreePath];

  const [inCode, lacksUpgrade = false, worktreeOnDisk, ownContents = {}, mainContents = {}] = await Promise.all([
    mainBranch?.migrations ?? mainOnDisk ?? (mainWorktreePath === null ? [] : migrations.listOnDiskMigrations(mainWorktreePath)),
    mainBranch ? mainBranch.lacksUpgrade : mainWorktreePath !== null && migrations.lacksUpgrade?.(mainWorktreePath),
    migrations.listOnDiskMigrations(worktreePath, journalDirs[0]),
    migrations.readContents?.(worktreePath),
    mainBranch ? mainBranch.contents : migrations.readContents?.(journalDirs[0]),
  ]);

  const onto = { baseDbName: naming.baseDbName, lacksUpgrade, migrations: inCode };

  const [applied, onBase] = await Promise.all([
    database === null ? null : migrations.listAppliedMigrations(connector, database, journalDirs, onto),
    migrations.withoutFile && migrations.listAppliedMigrations(connector, naming.baseDbName, journalDirs),
  ]);

  // Without those of the base, what a package added on this branch can't be told from what the base has too.
  if (applied === null || onBase === null) {
    return UNKNOWN_ASSESSMENT;
  }

  const beside = onBase && migrations.withoutFile?.(onBase, [...inCode, ...worktreeOnDisk]);
  // Nobody can merge these, so they are never one that the branch lacks. And the base loses nothing when the branch has them too.
  const onBoth = [...(beside?.deleted ?? []), ...(beside?.unmerged ?? [])].filter((name) => applied.includes(name));
  const named = (names: string[]): string[] => namesBeside(names, ownContents, mainContents);

  return assessMigrationStatus({
    applied: named(applied),
    mainOnDisk: [...inCode, ...(beside?.packages ?? []), ...onBoth],
    originMigrations: originMigrations ?? undefined,
    worktreeOnDisk: named(worktreeOnDisk),
  });
}

/** How many migrations the snapshot has that base lacks (`ahead`), and the other way around (`behind`). */
export function snapshotDrift(baseApplied: string[], snapshotApplied: string[]): { ahead: number; behind: number } {
  return { ahead: missingFrom(baseApplied, snapshotApplied).length, behind: missingFrom(snapshotApplied, baseApplied).length };
}
