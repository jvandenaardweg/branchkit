import { createHash } from "node:crypto";
import { readFile, stat } from "node:fs/promises";
import { join } from "node:path";

import { isSafeMigrationName } from "../migration-sql";
import type { PgConnector } from "../pg-ports";
import { DEFAULT_DRIZZLE_MIGRATIONS_PATH, type DrizzleMigrateStrategy } from "../project-schema";
import {
  type DirEntry,
  findRepoDir,
  isMissingRelationError,
  type ListDirEntries,
  type MaybePromise,
  type MigrationAdapter,
  type MigrationsRef,
  type PassedOver,
  readDirEntries,
  type RefTreeReader,
} from "./adapter";

export type { ListDirEntries };

/** Drizzle's migration bookkeeping table (in the `drizzle` schema). */
export const DRIZZLE_MIGRATIONS_TABLE = "__drizzle_migrations";

const DRIZZLE_APPLIED_QUERY = `SELECT hash, created_at FROM "drizzle"."${DRIZZLE_MIGRATIONS_TABLE}" ORDER BY created_at, id;`;

// Lives in the renderer-safe project-schema; re-exported so adapter imports keep working.
export { DEFAULT_DRIZZLE_MIGRATIONS_PATH };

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

// ---------------------------------------------------------------------------
// Module-level caches for journal parses and .sql content hashes. Adapter
// instances are rebuilt on every topology poll tick, so instance fields would
// never hit; module maps keyed by absolute path survive across ticks (the same
// idiom as the desktop app's git.ts caches, with a matching test-clear hook).
// Validation is stat-based (mtime + size), not TTL and not path-immutable:
// journals are legitimately rewritten on squash/regenerate — exactly the case
// that triggers the expensive hash fallback — and a regenerated journal can
// rewrite a same-tag .sql, so one cheap stat per file per tick replaces the
// read + parse / read + sha256.
// ---------------------------------------------------------------------------

interface StatValidated<T> {
  mtimeMs: number;
  size: number;
  value: T;
}

/** Absolute `_journal.json` path → parsed entries. */
const journalCache = new Map<string, StatValidated<DrizzleJournalEntry[]>>();
/** Absolute `.sql` path → sha256 hex of its content. */
const sqlHashCache = new Map<string, StatValidated<string>>();

/** Test hook. */
export function clearDrizzleAdapterCaches(): void {
  journalCache.clear();
  sqlHashCache.clear();
}

/**
 * Read + parse `path` through a stat-validated cache. Any stat/read failure
 * drops the entry and returns null — the caller's historical per-file error
 * swallow — and is never negative-cached, so a file appearing mid-checkout is
 * seen on the next call.
 */
async function readFileCached<T>(cache: Map<string, StatValidated<T>>, path: string, parse: (text: string) => T): Promise<T | null> {
  let stats: { mtimeMs: number; size: number };
  try {
    stats = await stat(path);
  } catch {
    cache.delete(path);
    return null;
  }
  const cached = cache.get(path);
  if (cached && cached.mtimeMs === stats.mtimeMs && cached.size === stats.size) {
    return cached.value;
  }
  let text: string;
  try {
    text = await readFile(path, "utf8");
  } catch {
    cache.delete(path);
    return null;
  }
  const value = parse(text);
  cache.set(path, { mtimeMs: stats.mtimeMs, size: stats.size, value });
  return value;
}

/** Parsed entries of the journal at `journalPath`, or null when it can't be read. */
function readJournal(journalPath: string): Promise<DrizzleJournalEntry[] | null> {
  return readFileCached(journalCache, journalPath, parseDrizzleJournal);
}

/** sha256 hex of the `.sql` file at `sqlPath`, or null when it can't be read. */
function sqlFileHash(sqlPath: string): Promise<string | null> {
  return readFileCached(sqlHashCache, sqlPath, (text) => createHash("sha256").update(text).digest("hex"));
}

/**
 * A Drizzle migrations dir carries a `meta/_journal.json` manifest alongside the
 * numbered `.sql` files it indexes.
 */
async function isDrizzleMigrationsDir(
  _name: string,
  entries: DirEntry[],
  listChild: (rel: string) => MaybePromise<DirEntry[]>
): Promise<boolean> {
  if (!entries.some((entry) => entry.isDirectory && entry.name === "meta")) {
    return false;
  }
  return (await listChild("meta")).some((entry) => !entry.isDirectory && entry.name === "_journal.json");
}

/**
 * Search a repo for its Drizzle migrations directory (`drizzle`, `packages/db/drizzle`,
 * …) so project creation can record the real path instead of guessing the default.
 * Breadth-first with hidden dirs and node_modules skipped, so the shallowest match
 * wins; depth/size capped to stay fast on huge trees. Returns the repo-relative path,
 * or null when the repo has none.
 */
export async function findDrizzleMigrationsPath(repoDir: string, list: ListDirEntries = readDirEntries): Promise<string | null> {
  // Probe the conventional location first — app-free installs re-run this on
  // every hook-triggered ensure, and the walk visits up to 2000 directories.
  // The probe applies the exact matcher the walk would.
  const conventional = await list(join(repoDir, DEFAULT_DRIZZLE_MIGRATIONS_PATH));
  if (
    await isDrizzleMigrationsDir(DEFAULT_DRIZZLE_MIGRATIONS_PATH, conventional, (rel) =>
      list(join(repoDir, DEFAULT_DRIZZLE_MIGRATIONS_PATH, rel))
    )
  ) {
    return DEFAULT_DRIZZLE_MIGRATIONS_PATH;
  }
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
    await connector.withClient(dbName, (client) => client.query(`SELECT 1 FROM "drizzle"."${DRIZZLE_MIGRATIONS_TABLE}" LIMIT 1;`));
    return true;
  } catch (error) {
    if (isMissingRelationError(error)) {
      return false;
    }
    throw error;
  }
}

type AppliedRow = Record<"created_at" | "hash", string>;

/** What Drizzle recorded in a database, oldest migration first; empty when it never ran there. */
async function readApplied(connector: PgConnector, dbName: string): Promise<AppliedRow[]> {
  try {
    return await connector.withClient(dbName, async (client) => (await client.query<AppliedRow>(DRIZZLE_APPLIED_QUERY)).rows);
  } catch (error) {
    if (isMissingRelationError(error)) {
      return [];
    }
    throw error;
  }
}

export class DrizzleMigrationAdapter implements MigrationAdapter {
  readonly guardsPromote = true;
  readonly migrateCommand: string;
  readonly migrationsRelativePath: string;

  constructor(migrationsPath: string = DEFAULT_DRIZZLE_MIGRATIONS_PATH, migrateStrategy: DrizzleMigrateStrategy = "migrate") {
    this.migrationsRelativePath = migrationsPath;
    this.migrateCommand = DRIZZLE_COMMANDS[migrateStrategy];
  }

  migrationsDir(worktreeDir: string): string {
    return join(worktreeDir, this.migrationsRelativePath);
  }

  async listOnDiskMigrations(worktreeDir: string): Promise<string[]> {
    const entries = await readJournal(join(this.migrationsDir(worktreeDir), "meta", "_journal.json"));
    return entries === null ? [] : entries.map((entry) => entry.tag);
  }

  async hasMigrationsSource(worktreeDir: string): Promise<boolean> {
    return (await readJournal(join(this.migrationsDir(worktreeDir), "meta", "_journal.json"))) !== null;
  }

  private async readJournalOnRef(reader: RefTreeReader, repoDir: string, ref: string): Promise<DrizzleJournalEntry[]> {
    // Git tree paths are always POSIX, regardless of host OS — join with `/` directly
    // rather than node:path's join.
    const text = await reader.readTreeFile(repoDir, ref, `${this.migrationsRelativePath}/meta/_journal.json`);
    return text === null ? [] : parseDrizzleJournal(text);
  }

  async listMigrationsOnRef(reader: RefTreeReader, repoDir: string, ref: string): Promise<string[]> {
    return (await this.readJournalOnRef(reader, repoDir, ref)).map((entry) => entry.tag);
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
  async listAppliedMigrations(
    connector: PgConnector,
    dbName: string,
    journalDirs: readonly string[] = [],
    onRef?: MigrationsRef
  ): Promise<string[] | null> {
    const rows = await readApplied(connector, dbName).catch(() => null);
    if (rows === null) {
      return null;
    }

    // Journals are read concurrently (cached parses across poll ticks); the whenMap is
    // then filled sequentially in journalDirs order so the first dir to claim a `when`
    // still wins. An unreadable journal contributes nothing; later dirs (or the hash
    // fallback) may still resolve these rows.
    const parsed = await Promise.all(
      journalDirs.map((dir) => readJournal(join(dir, this.migrationsRelativePath, "meta", "_journal.json")))
    );
    const whenMap = new Map<string, string>();
    const journals: Array<{ dir: string; entries: DrizzleJournalEntry[] }> = [];
    for (const [i, dir] of journalDirs.entries()) {
      const entries = parsed[i];
      if (entries === null) {
        continue;
      }
      journals.push({ dir, entries });
      for (const entry of entries) {
        const whenKey = String(entry.when);
        if (!whenMap.has(whenKey)) {
          whenMap.set(whenKey, entry.tag);
        }
      }
    }

    for (const { tag, when } of onRef ? await this.readJournalOnRef(onRef.reader, onRef.repoDir, onRef.ref) : []) {
      if (!whenMap.has(String(when))) {
        whenMap.set(String(when), tag);
      }
    }

    // The hash fallback sha256s every journaled .sql file, so it is only built when
    // some row's `when` resolved nowhere — in the steady state (this runs on every
    // topology poll tick) the whenMap answers everything from one journal stat per dir,
    // and the fallback itself costs one stat per .sql file once its hash is cached.
    const named = rows.map((row) => whenMap.get(row.created_at));
    if (named.every((name) => name !== undefined)) {
      return named as string[];
    }
    const files = journals.flatMap(({ dir, entries }) => entries.map((entry) => ({ dir, tag: entry.tag })));
    const hashes = await Promise.all(files.map(({ dir, tag }) => sqlFileHash(join(dir, this.migrationsRelativePath, `${tag}.sql`))));
    const hashMap = new Map<string, string>();
    for (const [i, { tag }] of files.entries()) {
      const hash = hashes[i];
      // A null hash means this entry's .sql can't be read — no hash mapping for it;
      // its whenMap entry still stands. First journal-order claim of a hash wins.
      if (hash !== null && !hashMap.has(hash)) {
        hashMap.set(hash, tag);
      }
    }
    return rows.map((row, i) => named[i] ?? hashMap.get(row.hash) ?? row.hash);
  }

  /**
   * Drizzle only looks at the newest migration that a database has, and runs those that were generated after it. An older one,
   * of a branch that was merged later, is never run: `drizzle-kit migrate` says that all is well, and leaves it out.
   */
  async listPassedOver(connector: PgConnector, dbName: string, names: string[], journalDirs: readonly string[]): Promise<PassedOver[]> {
    const newest = Number((await readApplied(connector, dbName)).at(-1)?.created_at ?? -1);
    const passed = new Map<string, PassedOver>();
    for (const dir of journalDirs) {
      for (const { tag, when } of (await readJournal(join(this.migrationsDir(dir), "meta", "_journal.json"))) ?? []) {
        const hash =
          names.includes(tag) && !passed.has(tag) && when <= newest ? await sqlFileHash(join(this.migrationsDir(dir), `${tag}.sql`)) : null;
        if (hash !== null) {
          passed.set(tag, {
            file: `${this.migrationsRelativePath}/${tag}.sql`,
            name: tag,
            record: `INSERT INTO drizzle.${DRIZZLE_MIGRATIONS_TABLE} (hash, created_at) VALUES ('${hash}', ${when})`,
          });
        }
      }
    }
    return [...passed.values()];
  }
}
