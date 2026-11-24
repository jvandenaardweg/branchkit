/**
 * Catalog enumeration of the databases this tool manages — worktree clones and
 * the full managed set behind purge/delete-project. Read-only queries shared by
 * the app's topology poll and the CLI list/orphan commands.
 */
import { type DbMeta, parseDbMeta } from "./db-meta";
import type { PgConnector } from "./pg-ports";
import { backupDbPrefix, type NamingConfig } from "./worktree-naming";

/**
 * Escape a literal prefix for use in a LIKE pattern: backslashes first (the LIKE
 * escape char), then the wildcards, so the prefix matches literally.
 */
export function escapeLikePrefix(prefix: string): string {
  return prefix.replace(/\\/g, "\\\\").replace(/_/g, "\\_").replace(/%/g, "\\%");
}

/** All per-worktree clone databases (names matching the dev prefix). */
export async function listWorktreeDbs(connector: PgConnector, naming: NamingConfig): Promise<string[]> {
  const escapedPrefix = escapeLikePrefix(naming.devDbPrefix);
  return connector.withClient("postgres", async (client) => {
    const { rows } = await client.query<{ datname: string }>(
      `SELECT datname FROM pg_database WHERE datname LIKE $1 ESCAPE '\\' ORDER BY datname;`,
      [`${escapedPrefix}%`]
    );
    return rows.map((row) => row.datname);
  });
}

/**
 * All per-worktree clone databases WITH parsed provenance — one catalog query,
 * where {@link listWorktreeDbs} + a per-name readDbMeta would open one
 * connection per database.
 */
export async function listWorktreeDbsWithMeta(
  connector: PgConnector,
  naming: NamingConfig
): Promise<Array<{ meta: DbMeta; name: string }>> {
  const escapedPrefix = escapeLikePrefix(naming.devDbPrefix);
  return connector.withClient("postgres", async (client) => {
    const { rows } = await client.query<{ comment: string | null; name: string }>(
      `SELECT d.datname AS name, shobj_description(d.oid, 'pg_database') AS comment FROM pg_database d
       WHERE d.datname LIKE $1 ESCAPE '\\' ORDER BY d.datname;`,
      [`${escapedPrefix}%`]
    );
    return rows.map((row) => ({ meta: parseDbMeta(row.comment), name: row.name }));
  });
}

/** A database this tool manages for a project. */
export interface ManagedDb {
  name: string;
  /**
   * The user pinned it (`protectedAt` set) — the same predicate the destructive ops
   * enforce. Purge overrides pins, so callers must surface this before confirming.
   */
  pinned: boolean;
}

/**
 * Every database this tool manages for a project EXCEPT base: the snapshot, all
 * dev-prefix clones (shadows share the prefix, so they're included), and promote
 * backups. One catalog query, ordered by name — the enumeration behind
 * purgeProjectDbs and the delete-project preview.
 */
export async function listManagedDbs(connector: PgConnector, naming: NamingConfig): Promise<ManagedDb[]> {
  const devPattern = `${escapeLikePrefix(naming.devDbPrefix)}%`;
  const backupPattern = `${escapeLikePrefix(backupDbPrefix(naming))}%`;
  return connector.withClient("postgres", async (client) => {
    const { rows } = await client.query<{ comment: string | null; datname: string }>(
      `SELECT datname, shobj_description(d.oid, 'pg_database') AS comment FROM pg_database d
       WHERE datname <> $1 AND (datname = $2 OR datname LIKE $3 ESCAPE '\\' OR datname LIKE $4 ESCAPE '\\') ORDER BY datname;`,
      [naming.baseDbName, naming.snapshotDbName, devPattern, backupPattern]
    );
    return rows.map((row) => ({ name: row.datname, pinned: Boolean(parseDbMeta(row.comment).protectedAt) }));
  });
}
