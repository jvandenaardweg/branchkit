import type { MigrationAdapter } from "@branchkit/core/adapters/adapter";
import type { PromoteRequest } from "@branchkit/core/worktree-ops";

import { defaultBranchRef, findMainBranch, lastFetchAt, listTreeDirectories, listTreeEntries, readTreeFile } from "./git";
import { readWorktreeIdentity } from "./worktree-link";

export interface OriginMigrations {
  /** Origin's default branch (e.g. "origin/main"), or null when unresolvable. */
  defaultBranch: string | null;
  /** When the repo last fetched (FETCH_HEAD mtime, epoch ms), or null when it never has. */
  lastFetchedAt: number | null;
  /** What to go by instead of the primary checkout's files, while those are of a branch with a database of its own; absent otherwise. */
  mainBranch?: PromoteRequest["mainBranch"];
  /** Migration names committed on the default branch (as last fetched), or null when unresolvable. */
  migrations: string[] | null;
}

const UNRESOLVED: OriginMigrations = { defaultBranch: null, lastFetchedAt: null, migrations: null };

/**
 * Best-effort read of the migrations committed on origin's default branch (as last
 * fetched), shared by the CLI and the app's promote path so both feed the promote
 * guard the same origin state. Never throws — no origin/HEAD, an unguarded adapter,
 * or any git failure degrades to nulls, and callers then behave as if origin were
 * unknown (exactly today's behavior). `mainBranch` comes with it for the same reason.
 */
export async function resolveOriginMigrations(adapter: MigrationAdapter, mainWorktreePath: string): Promise<OriginMigrations> {
  if (!adapter.guardsPromote) {
    return UNRESOLVED;
  }

  const [origin, mainBranch] = await Promise.all([
    resolveOrigin(adapter, mainWorktreePath).catch(() => UNRESOLVED),
    resolveMainBranch(adapter, mainWorktreePath),
  ]);

  return { ...origin, mainBranch };
}

/**
 * The promote of `source`, the database of the worktree at `worktreePath`, with all that its guard needs to judge it: for
 * both CLIs and the app, so that none of them can leave something out. `resolve` is injectable for tests.
 */
export async function promoteRequest(
  adapter: MigrationAdapter,
  mainWorktreePath: string,
  { source, worktreePath }: Pick<PromoteRequest, "source" | "worktreePath">,
  resolve: typeof resolveOriginMigrations = resolveOriginMigrations
): Promise<PromoteRequest> {
  const { defaultBranch, mainBranch, migrations } = await resolve(adapter, mainWorktreePath);

  return { defaultBranch, mainBranch, mainWorktreePath, originMigrations: migrations, source, worktreePath };
}

async function resolveOrigin(adapter: MigrationAdapter, mainWorktreePath: string): Promise<OriginMigrations> {
  const [defaultBranch, lastFetchedAt] = await Promise.all([defaultBranchRef(mainWorktreePath), lastFetchAt(mainWorktreePath)]);

  if (!defaultBranch) {
    return { ...UNRESOLVED, lastFetchedAt };
  }

  const migrations = await adapter.listMigrationsOnRef(
    { listTreeDirectories, listTreeEntries, readTreeFile },
    mainWorktreePath,
    defaultBranch
  );

  return { defaultBranch, lastFetchedAt, migrations };
}

/**
 * The migrations committed on the main branch, once the primary checkout is on another one that has a database of its
 * own; undefined while its files are what the base goes by. One that can't be read has none, so nothing counts as merged.
 */
export async function resolveMainBranch(adapter: MigrationAdapter, mainWorktreePath: string): Promise<OriginMigrations["mainBranch"]> {
  const identity = await readWorktreeIdentity(mainWorktreePath).catch(() => null);

  if (identity === null || identity.token === null) {
    return undefined;
  }

  const main = await findMainBranch(mainWorktreePath);
  const reader = { listTreeDirectories, listTreeEntries, readTreeFile };

  const [migrations, lacksUpgrade] = main
    ? await Promise.all([
        // oxlint-disable-next-line branchkit/no-error-as-empty -- as above: nothing counts as merged then
        adapter.listMigrationsOnRef(reader, mainWorktreePath, main.ref).catch(() => []),
        adapter.lacksUpgrade?.(mainWorktreePath, { reader, ref: main.ref }),
      ])
    : [[]];

  return { lacksUpgrade, migrations, name: main?.name ?? "main" };
}
