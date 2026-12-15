/**
 * Whether base holds data the snapshot lacks. Migration drift between the two is
 * repaired automatically before every clone (worktree-ops' syncSnapshotBeforeClone);
 * data written to base after the snapshot was taken is not, because refreshing means
 * a full pg_dump | pg_restore. This module only tells callers that it happened, so
 * they can say so and offer a refresh.
 *
 * The signal is Postgres' cumulative per-database row-write counter
 * (pg_stat_database: inserted + updated + deleted), read from the maintenance
 * database without touching base. The snapshot records base's counter when it is
 * taken; any increase since means base changed. The counter is reset by
 * pg_stat_reset() and after a crash restart, so a counter LOWER than the recorded one
 * means "can't tell", and the row count is approximate either way.
 */
import type { DbMeta } from "./db-meta";
import { readDbMeta } from "./db-meta";
import type { PgConnector } from "./pg-ports";
import type { NamingConfig } from "./worktree-naming";

export interface SnapshotDataFreshness {
  /** Approximate rows written to base since the snapshot; null unless state is "stale". */
  changedRows: number | null;
  /** When the snapshot was taken; null when it carries no stamp. */
  snapshotAt: string | null;
  /**
   * "fresh": no rows written to base since the snapshot. "stale": base has newer
   * data. "unknown": the snapshot predates write tracking, or base's statistics were
   * reset since.
   */
  state: "fresh" | "stale" | "unknown";
}

/** Base's cumulative row-write counter as a decimal string (a bigint); null when the database has no statistics row. */
export async function readDbWriteCount(connector: PgConnector, dbName: string): Promise<string | null> {
  return connector.withClient("postgres", async (client) => {
    const { rows } = await client.query<{ writes: string | null }>(
      "SELECT (tup_inserted + tup_updated + tup_deleted)::text AS writes FROM pg_stat_database WHERE datname = $1",
      [dbName]
    );
    return rows[0]?.writes ?? null;
  });
}

function parseCount(value: string | null | undefined): bigint | null {
  if (value === null || value === undefined || !/^\d+$/.test(value)) {
    return null;
  }
  return BigInt(value);
}

/** Judge the snapshot against base's current write counter. Pure: shared by the CLIs and the app's topology. */
export function snapshotDataFreshness(snapshotMeta: DbMeta, baseWrites: string | null): SnapshotDataFreshness {
  const snapshotAt = snapshotMeta.snapshotAt ?? null;
  const then = parseCount(snapshotMeta.baseWrites);
  const now = parseCount(baseWrites);
  if (then === null || now === null || now < then) {
    return { changedRows: null, snapshotAt, state: "unknown" };
  }
  if (now === then) {
    return { changedRows: null, snapshotAt, state: "fresh" };
  }
  return { changedRows: Number(now - then), snapshotAt, state: "stale" };
}

/** {@link snapshotDataFreshness} for the project's snapshot, read from the server. Null when there is no snapshot yet. */
export async function readSnapshotDataFreshness(connector: PgConnector, naming: NamingConfig): Promise<SnapshotDataFreshness | null> {
  const [exists, baseWrites] = await Promise.all([
    connector.withClient("postgres", async (client) => {
      const { rows } = await client.query("SELECT 1 FROM pg_database WHERE datname = $1", [naming.snapshotDbName]);
      return rows.length > 0;
    }),
    readDbWriteCount(connector, naming.baseDbName),
  ]);
  if (!exists) {
    return null;
  }
  return snapshotDataFreshness(await readDbMeta(connector, naming.snapshotDbName), baseWrites);
}
