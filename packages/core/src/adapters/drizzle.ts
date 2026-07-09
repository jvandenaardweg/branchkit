import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";

import { isSafeMigrationName } from "../migration-sql";
import type { PgConnector } from "../pg-ports";
import type { DrizzleMigrateStrategy } from "../project-schema";
import {
  type DirEntry,
  findRepoDir,
  isMissingRelationError,
  type ListDirEntries,
  type MigrationAdapter,
  readDirEntries,
  type RefTreeReader,
} from "./adapter";

export type { ListDirEntries };

const DRIZZLE_APPLIED_QUERY = 'SELECT hash, created_at FROM "drizzle"."__drizzle_migrations" ORDER BY created_at, id;';

/** Default Drizzle migrations location relative to a worktree root. */
export const DEFAULT_DRIZZLE_MIGRATIONS_PATH = "drizzle";

// Drizzle migration files are `<4-digit sequence>_<name>.sql` (drizzle-kit's tag format).
export const DRIZZLE_MIGRATION_TAG_PATTERN = /^\d{4}_/;

export const DRIZZLE_COMMANDS: Record<DrizzleMigrateStrategy, string> = {
  migrate: "npx drizzle-kit migrate",
  // `drizzle-kit push` diffs the schema straight onto the DB and records nothing in
  // `__drizzle_migrations` — same accepted "untracked but allowed" semantics as
  // Prisma's `db-push` strategy.
  push: "npx drizzle-kit push",
};

/** One entry of a Drizzle `meta/_journal.json`, trimmed to what the adapter needs. */
interface DrizzleJournalEntry {
  tag: string;
  when: number;
}

/**
 * Parse a Drizzle `meta/_journal.json`'s `entries` into `{ when, tag }` pairs sorted by
 * `idx`. Tolerant by design (a hand-edited or partially-written journal must never
 * crash a status check): unparseable JSON, a missing/non-array `entries`, or an entry
 * missing a string `tag` or numeric `when`/`idx` all fall out silently — malformed
 * entries are dropped, and total failure returns `[]`. Tags failing
 * {@link isSafeMigrationName} are dropped too: parsed tags are joined into file paths
 * (the applied-mapping hash fallback reads `<tag>.sql`), so a crafted journal must not
 * be able to point a read outside the migrations dir.
 */
function parseDrizzleJournal(text: string): DrizzleJournalEntry[] {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return [];
  }
  if (!(data && typeof data === "object") || !Array.isArray((data as { entries?: unknown }).entries)) {
    return [];
  }
  return (data as { entries: unknown[] }).entries
    .filter(
      (entry): entry is { idx: number; tag: string; when: number } =>
        Boolean(entry) &&
        typeof entry === "object" &&
        typeof (entry as Record<string, unknown>).tag === "string" &&
        typeof (entry as Record<string, unknown>).when === "number" &&
        typeof (entry as Record<string, unknown>).idx === "number" &&
        isSafeMigrationName((entry as { tag: string }).tag)
    )
    .sort((a, b) => a.idx - b.idx)
    .map((entry) => ({ tag: entry.tag, when: entry.when }));
}

/**
 * A Drizzle migrations dir carries a `meta/_journal.json` manifest alongside the
 * numbered `.sql` files it indexes.
 */
function isDrizzleMigrationsDir(_name: string, entries: DirEntry[], listChild: (rel: string) => DirEntry[]): boolean {
  if (!entries.some((entry) => entry.isDirectory && entry.name === "meta")) {
    return false;
  }
  return listChild("meta").some((entry) => !entry.isDirectory && entry.name === "_journal.json");
}

/**
 * Search a repo for its Drizzle migrations directory (`drizzle`, `packages/db/drizzle`,
 * …) so project creation can record the real path instead of guessing the default.
 * Breadth-first with hidden dirs and node_modules skipped, so the shallowest match
 * wins; depth/size capped to stay fast on huge trees. Returns the repo-relative path,
 * or null when the repo has none.
 */
export function findDrizzleMigrationsPath(repoDir: string, list: ListDirEntries = readDirEntries): string | null {
  return findRepoDir(repoDir, list, isDrizzleMigrationsDir);
}

/**
 * True if the database has a `drizzle.__drizzle_migrations` table (i.e. Drizzle manages
 * it). Distinct from {@link DrizzleMigrationAdapter.listAppliedMigrations}, which
 * returns `[]` for both "table/schema absent" and "table empty". Errors other than a
 * missing relation/schema (unreachable server, bad role, …) are rethrown.
 */
export async function detectDrizzleMigrations(connector: PgConnector, dbName: string): Promise<boolean> {
  try {
    await connector.withClient(dbName, (client) => client.query('SELECT 1 FROM "drizzle"."__drizzle_migrations" LIMIT 1;'));
    return true;
  } catch (error) {
    if (isMissingRelationError(error)) {
      return false;
    }
    throw error;
  }
}

export class DrizzleMigrationAdapter implements MigrationAdapter {
  readonly guardsPromote = true;
  readonly migrateCommand: string;
  readonly migrationsRelativePath: string;
  private readonly migrationsPath: string;

  constructor(migrationsPath: string = DEFAULT_DRIZZLE_MIGRATIONS_PATH, migrateStrategy: DrizzleMigrateStrategy = "migrate") {
    this.migrationsPath = migrationsPath;
    this.migrationsRelativePath = migrationsPath;
    this.migrateCommand = DRIZZLE_COMMANDS[migrateStrategy];
  }

  migrationsDir(worktreeDir: string): string {
    return join(worktreeDir, this.migrationsPath);
  }

  async listOnDiskMigrations(worktreeDir: string): Promise<string[]> {
    try {
      const text = await readFile(join(this.migrationsDir(worktreeDir), "meta", "_journal.json"), "utf8");
      return parseDrizzleJournal(text).map((entry) => entry.tag);
    } catch {
      return [];
    }
  }

  async listMigrationsOnRef(reader: RefTreeReader, repoDir: string, ref: string): Promise<string[]> {
    // Git tree paths are always POSIX, regardless of host OS — join with `/` directly
    // rather than node:path's join.
    const text = await reader.readTreeFile(repoDir, ref, `${this.migrationsPath}/meta/_journal.json`);
    if (text === null) {
      return [];
    }
    return parseDrizzleJournal(text).map((entry) => entry.tag);
  }

  async readMigrationSql(worktreeDir: string, name: string): Promise<string | null> {
    // Two-layer name check: the shared traversal defense plus Drizzle's own tag pattern
    // (`NNNN_name`), so a crafted name can neither escape the dir nor point at a
    // non-migration file — and a raw content hash (which fails the tag pattern) is
    // rejected rather than read.
    if (!isSafeMigrationName(name) || !DRIZZLE_MIGRATION_TAG_PATTERN.test(name)) {
      return null;
    }
    try {
      return await readFile(join(this.migrationsDir(worktreeDir), `${name}.sql`), "utf8");
    } catch {
      return null;
    }
  }

  /**
   * Applied migration names, mapped from `drizzle.__drizzle_migrations` rows back to
   * journal tags. Drizzle's bookkeeping table records a content `hash` and a
   * `created_at` that is actually the journal entry's `when` (a folder-generation
   * timestamp), not an applied-at time — so `created_at` is an exact, file-edit-proof
   * key: mapping via it survives someone editing a `.sql` file after it was applied.
   * `hash` (sha256 of the raw `.sql`) is only the fallback, for rows whose `when` isn't
   * found in any journal. `journalDirs` are worktree roots to read journals/`.sql` files
   * from, in order — the first dir to claim a `when` or `hash` wins, so callers pass the
   * dirs most likely to be current first. A row unmapped by either path comes back as
   * its raw hex hash, which will never match an on-disk migration name — this fails
   * closed: {@link ./worktree-migrations.assessMigrationStatus} counts it "ahead" and
   * refuses promote rather than silently treating an unknown applied migration as safe.
   */
  async listAppliedMigrations(connector: PgConnector, dbName: string, journalDirs: readonly string[] = []): Promise<string[] | null> {
    let rows: Array<{ created_at: string; hash: string }>;
    try {
      rows = await connector.withClient(dbName, async (client) => {
        const result = await client.query<{ created_at: string; hash: string }>(DRIZZLE_APPLIED_QUERY);
        return result.rows;
      });
    } catch (error) {
      if (isMissingRelationError(error)) {
        return [];
      }
      return null;
    }

    const whenMap = new Map<string, string>();
    const journals: Array<{ dir: string; entries: DrizzleJournalEntry[] }> = [];
    for (const dir of journalDirs) {
      let text: string;
      try {
        text = await readFile(join(dir, this.migrationsPath, "meta", "_journal.json"), "utf8");
      } catch {
        // This dir's journal can't be read — it contributes nothing; later dirs (or the
        // hash fallback) may still resolve these rows.
        continue;
      }
      const entries = parseDrizzleJournal(text);
      journals.push({ dir, entries });
      for (const entry of entries) {
        const whenKey = String(entry.when);
        if (!whenMap.has(whenKey)) {
          whenMap.set(whenKey, entry.tag);
        }
      }
    }

    // The hash fallback reads + sha256s every journaled .sql file, so it is only built
    // when some row's `when` resolved nowhere — in the steady state (this runs on every
    // topology poll tick) the whenMap answers everything from one journal read per dir.
    const named = rows.map((row) => whenMap.get(row.created_at));
    if (named.every((name) => name !== undefined)) {
      return named as string[];
    }
    const hashMap = new Map<string, string>();
    for (const { dir, entries } of journals) {
      for (const entry of entries) {
        try {
          const sql = await readFile(join(dir, this.migrationsPath, `${entry.tag}.sql`), "utf8");
          const hash = createHash("sha256").update(sql).digest("hex");
          if (!hashMap.has(hash)) {
            hashMap.set(hash, entry.tag);
          }
        } catch {
          // The .sql file this journal entry points at can't be read — no hash mapping
          // for it; its whenMap entry still stands.
        }
      }
    }
    return rows.map((row, i) => named[i] ?? hashMap.get(row.hash) ?? row.hash);
  }
}
