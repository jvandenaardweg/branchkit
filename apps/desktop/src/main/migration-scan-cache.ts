/**
 * In-process cache of {@link scanMigration} results, keyed by a migration's absolute
 * directory + name. Prisma (and Drizzle) migration folders are immutable once created —
 * their SQL never changes — so a hit never needs invalidation for the life of the
 * process. This lets the 8s topology poll re-derive severity counts every tick without
 * re-reading and re-parsing every migration's `.sql`.
 *
 * Unreadable scans are NOT cached: a file can appear mid-checkout (branch switch, fresh
 * clone), so a null read must be retried on the next tick, not remembered.
 */
import { type MigrationSqlScan, scanMigration } from "@branchkit/core/migration-sql";

/** FIFO cap — a generous ceiling; migration counts stay well under this in practice. */
const CACHE_LIMIT = 512;

const cache = new Map<string, MigrationSqlScan>();

/**
 * Return the cached scan for `${migrationsDir}\0${name}`, or read via `read`, scan, and
 * cache it (readable scans only). `read` resolves the SQL text (or null when absent).
 */
export async function cachedMigrationScan(
  migrationsDir: string,
  name: string,
  read: () => Promise<string | null>
): Promise<MigrationSqlScan> {
  const key = `${migrationsDir}\0${name}`;
  const hit = cache.get(key);

  if (hit) {
    return hit;
  }

  const scan = scanMigration(await read());

  if (!scan.unreadable) {
    cache.set(key, scan);

    if (cache.size > CACHE_LIMIT) {
      // Map preserves insertion order, so the first key is the oldest entry.
      const oldest = cache.keys().next().value;

      if (oldest !== undefined) {
        cache.delete(oldest);
      }
    }
  }

  return scan;
}

/** Test hook — clears the whole cache. */
export function clearMigrationScanCache(): void {
  cache.clear();
}
