// CONSTRAINT: electron-free — bundled into the standalone CLI (src/cli). Importing
// "electron" here would break the shipped branchkit command (build-cli.mjs smoke-checks this).
import type { MigrationAdapter } from "@branchkit/core/adapters/adapter";

import { defaultBranchRef, lastFetchAt, listTreeDirectories, readTreeFile } from "./git";

export interface OriginMigrations {
  /** Origin's default branch (e.g. "origin/main"), or null when unresolvable. */
  defaultBranch: string | null;
  /** When the repo last fetched (FETCH_HEAD mtime, epoch ms), or null when it never has. */
  lastFetchedAt: number | null;
  /** Migration names committed on the default branch (as last fetched), or null when unresolvable. */
  migrations: string[] | null;
}

const UNRESOLVED: OriginMigrations = { defaultBranch: null, lastFetchedAt: null, migrations: null };

/**
 * Best-effort read of the migrations committed on origin's default branch (as last
 * fetched), shared by the CLI and the app's promote path so both feed the promote
 * guard the same origin state. Never throws — no origin/HEAD, an unguarded adapter,
 * or any git failure degrades to nulls, and callers then behave as if origin were
 * unknown (exactly today's behavior).
 */
export async function resolveOriginMigrations(adapter: MigrationAdapter, mainWorktreePath: string): Promise<OriginMigrations> {
  if (!adapter.guardsPromote) {
    return UNRESOLVED;
  }
  try {
    const [defaultBranch, lastFetchedAt] = await Promise.all([defaultBranchRef(mainWorktreePath), lastFetchAt(mainWorktreePath)]);
    if (!defaultBranch) {
      return { defaultBranch: null, lastFetchedAt, migrations: null };
    }
    const migrations = await adapter.listMigrationsOnRef({ listTreeDirectories, readTreeFile }, mainWorktreePath, defaultBranch);
    return { defaultBranch, lastFetchedAt, migrations };
  } catch {
    return UNRESOLVED;
  }
}
