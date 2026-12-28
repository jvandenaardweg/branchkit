/**
 * TTL cache of applied-migration lists for the topology poll ONLY. Every poll
 * tick otherwise opens one fresh connection per database (base, snapshot, every
 * worktree) just to re-read a migration history that changes only when a
 * migration runs — with N worktrees that is N+2 connect/auth cycles every 8s,
 * forever, including while the app sits in the tray.
 *
 * The 30s TTL matches git.ts's WORKTREE_INFO_TTL_MS lag tradeoff: an external
 * `prisma migrate dev` shows within ≤30s instead of ≤8s (display only). Nulls
 * ("state unknowable") are cached too — an unreadable history stays unreadable
 * for a tick, and the poll self-heals. Explicit invalidation keeps mutations
 * instant: action-service clears on every action completion, and the topology
 * service clears on a user-initiated refresh.
 *
 * NEVER wrap promote guards, backupBehindMain, migration-diff, or CLI paths in
 * this cache — promote-safety must always read live (the wrapper is applied
 * only inside topology-service's topologyDepsFor).
 */
const APPLIED_MIGRATIONS_TTL_MS = 30_000;

/** FIFO cap — a generous ceiling; DB counts stay well under this in practice. */
const CACHE_LIMIT = 256;

interface Entry {
  at: number;
  value: string[] | null;
}

const cache = new Map<string, Entry>();

/** Return the cached list for `key`, or fetch and cache it (nulls included). */
export async function cachedListApplied(key: string, fetch: () => Promise<string[] | null>): Promise<string[] | null> {
  const hit = cache.get(key);

  if (hit && Date.now() - hit.at < APPLIED_MIGRATIONS_TTL_MS) {
    return hit.value;
  }

  const value = await fetch();

  // Delete-then-set keeps insertion order = recency, so the FIFO evicts the stalest key.
  cache.delete(key);
  cache.set(key, { at: Date.now(), value });

  if (cache.size > CACHE_LIMIT) {
    const oldest = cache.keys().next().value;

    if (oldest !== undefined) {
      cache.delete(oldest);
    }
  }

  return value;
}

/** Drop everything — an action completed or the user hit Refresh. */
export function clearAppliedMigrationsCache(): void {
  cache.clear();
}
