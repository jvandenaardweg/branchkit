import type { MigrationAdapter, RefTreeReader } from "@branchkit/core/adapters/adapter";
import { namesBeside } from "@branchkit/core/worktree-migrations";
import type { PromoteRequest } from "@branchkit/core/worktree-ops";

import { defaultBranchRef, findMainBranch, lastFetchAt, listTreeDirectories, listTreeEntries, listTreeFiles, readTreeFile } from "./git";
import { readWorktreeIdentity } from "./worktree-link";

const reader: RefTreeReader = { listTreeDirectories, listTreeEntries, listTreeFiles, readTreeFile };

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

  const reading = resolveMainBranch(adapter, mainWorktreePath);
  const [origin, mainBranch] = await Promise.all([resolveOrigin(adapter, mainWorktreePath, reading).catch(() => UNRESOLVED), reading]);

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

async function resolveOrigin(
  adapter: MigrationAdapter,
  mainWorktreePath: string,
  mainBranch: Promise<OriginMigrations["mainBranch"]>
): Promise<OriginMigrations> {
  const [defaultBranch, lastFetchedAt] = await Promise.all([defaultBranchRef(mainWorktreePath), lastFetchAt(mainWorktreePath)]);

  if (!defaultBranch) {
    return { ...UNRESOLVED, lastFetchedAt };
  }

  const main = await mainBranch;

  const [migrations, contents = {}, mainContents = {}] = await Promise.all([
    adapter.listMigrationsOnRef(reader, mainWorktreePath, defaultBranch),
    adapter.readContents?.(mainWorktreePath, { reader, ref: defaultBranch }),
    main ? main.contents : adapter.readContents?.(mainWorktreePath),
  ]);

  return { defaultBranch, lastFetchedAt, migrations: namesBeside(migrations, contents, mainContents) };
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

  if (!main) {
    return { migrations: [], name: "main" };
  }

  const on = { reader, ref: main.ref };

  const [[migrations, contents], lacksUpgrade] = await Promise.all([
    Promise.all([adapter.listMigrationsOnRef(reader, mainWorktreePath, main.ref), adapter.readContents?.(mainWorktreePath, on)]).catch(
      (): [string[]] => [[]]
    ),
    adapter.lacksUpgrade?.(mainWorktreePath, on),
  ]);

  return { contents, lacksUpgrade, migrations, name: main.name };
}
