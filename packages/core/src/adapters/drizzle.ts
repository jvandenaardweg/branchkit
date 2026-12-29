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
  type PassedOver,
  type PromoteTarget,
  readDirEntries,
  type RefTreeReader,
} from "./adapter";

/** Drizzle's migration bookkeeping table (in the `drizzle` schema). */
export const DRIZZLE_MIGRATIONS_TABLE = "__drizzle_migrations";

/**
 * `name` is null in the table of a version before 1.0, which has no such column. In the order in which they were run: 1.0 runs an older
 * migration after a newer one when its branch is merged later.
 */
const DRIZZLE_APPLIED_QUERY = `SELECT hash, created_at, to_jsonb(m) ->> 'name' AS name FROM "drizzle"."${DRIZZLE_MIGRATIONS_TABLE}" m ORDER BY id;`;

/**
 * Since 1.0, each migration has a folder `<time in UTC, to the second>_<name>`, with `migration.sql` and `snapshot.json` in it. Of one
 * that somebody made by hand, Drizzle only wants the time.
 */
const DRIZZLE_FOLDER_PATTERN = /^\d{14}/;

const DRIZZLE_COMMANDS: Record<DrizzleMigrateStrategy, string> = {
  migrate: "npx drizzle-kit migrate",
  // `drizzle-kit push` diffs the schema straight onto the DB and records nothing in
  // `__drizzle_migrations` — same accepted "untracked but allowed" semantics as
  // Prisma's `db-push` strategy.
  push: "npx drizzle-kit push",
};

/**
 * A migration in one checkout. Versions before 1.0 list them in `meta/_journal.json`; 1.0 has a folder for each, and no
 * journal. While a project is upgraded, one branch can have the one and another branch the other.
 */
interface DrizzleMigration {
  /** Its SQL, relative to the migrations folder. */
  file: string;
  /**
   * What 1.0 calls it. For one in a journal, that is the name that `drizzle-kit up` gives it, so this is the same for the
   * same migration in every checkout.
   */
  folder: string;
  name: string;
  /** What an older version records as `created_at`; null for a folder. */
  when: number | null;
}

/** A time as 1.0 has it in the name of a folder; empty for what is no time. */
function folderTime(ms: number): string {
  const date = new Date(ms);

  return Number.isNaN(date.getTime()) ? "" : date.toISOString().replaceAll(/\D/g, "").slice(0, 14);
}

const inJournal = (tag: string, when: number): DrizzleMigration => ({
  file: `${tag}.sql`,
  folder: `${folderTime(when)}_${tag.split("_").slice(1).join("_")}`,
  name: tag,
  when,
});

/** The migrations of 1.0 among the folders with these names, in the order in which it runs them. */
const inFolders = (names: string[]): DrizzleMigration[] =>
  names
    .filter((name) => DRIZZLE_FOLDER_PATTERN.test(name))
    .sort()
    .map((name) => ({ file: `${name}/migration.sql`, folder: name, name, when: null }));

/** The first of `migrations` for each key: the one of the checkout that was asked for first. */
const firstBy = (migrations: DrizzleMigration[], keyOf: (migration: DrizzleMigration) => string): Map<string, DrizzleMigration> =>
  new Map(migrations.toReversed().map((migration) => [keyOf(migration), migration]));

/**
 * The migrations of a journal, and those of the folders beside it that it doesn't have. Both are there when a branch of before the
 * upgrade to 1.0 was merged with one of after it, and somebody kept the journal.
 */
function together(journal: DrizzleMigration[], folders: DrizzleMigration[]): DrizzleMigration[] {
  const known = new Set(journal.map(({ folder }) => folder));

  return [...journal, ...folders.filter(({ folder }) => !known.has(folder))];
}

/**
 * Parse a Drizzle `meta/_journal.json`'s `entries` into migrations sorted by
 * `idx`. Tolerant by design (a hand-edited or partially-written journal must never
 * crash a status check): unparseable JSON, a missing/non-array `entries`, or an entry
 * missing a string `tag` or numeric `when`/`idx` all fall out silently — malformed
 * entries are dropped, and total failure returns `[]`. Tags failing
 * {@link isSafeMigrationName} are dropped too: parsed tags are joined into file paths
 * (the applied-mapping hash fallback reads `<tag>.sql`), so a crafted journal must not
 * be able to point a read outside the migrations dir.
 */
function parseDrizzleJournal(text: string): DrizzleMigration[] {
  let data: unknown;

  try {
    data = JSON.parse(text);
  } catch {
    return [];
  }

  if (!(data && typeof data === "object") || !Array.isArray((data as { entries?: unknown }).entries)) {
    return [];
  }

  const migrations = (data as { entries: unknown[] }).entries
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
    .map(({ tag, when }) => inJournal(tag, when));

  const first = firstBy(migrations, ({ folder }) => folder);

  // Two can have the same words and the same second. The time and the number say that they are not one.
  return migrations.map((migration) => (first.get(migration.folder) === migration ? migration : { ...migration, folder: migration.name }));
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
const journalCache = new Map<string, StatValidated<DrizzleMigration[]>>();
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

/**
 * The migrations in the folder `dir`, or null when it has none that can be read. A folder that only is there because git left
 * something else in it is no migration: Drizzle doesn't run that either.
 */
async function readMigrations(dir: string): Promise<DrizzleMigration[] | null> {
  const [journal, entries] = await Promise.all([
    readFileCached(journalCache, join(dir, "meta", "_journal.json"), parseDrizzleJournal),
    readDirEntries(dir),
  ]);

  const folders = inFolders(entries.flatMap(({ isDirectory, name }) => (isDirectory ? [name] : [])));

  const isThere = await Promise.all(
    folders.map(({ file }) =>
      stat(join(dir, file)).then(
        () => true,
        () => false
      )
    )
  );

  const migrations = together(
    journal ?? [],
    folders.filter((_, index) => isThere[index])
  );

  return journal === null && migrations.length === 0 ? null : migrations;
}

/** sha256 hex of the `.sql` file at `sqlPath`, or null when it can't be read. */
function sqlFileHash(sqlPath: string): Promise<string | null> {
  return readFileCached(sqlHashCache, sqlPath, (text) => createHash("sha256").update(text).digest("hex"));
}

type ListChild = (rel: string) => MaybePromise<DirEntry[]>;

/** Whether a directory with `entries` has migrations of 1.0. Those of Prisma are in dated folders too, but have no snapshot. */
export async function hasDrizzleFolders(entries: DirEntry[], listChild: ListChild): Promise<boolean> {
  for (const { name } of entries.filter((entry) => entry.isDirectory && DRIZZLE_FOLDER_PATTERN.test(entry.name))) {
    const files = new Set((await listChild(name)).map((entry) => entry.name));

    if (files.has("migration.sql") && files.has("snapshot.json")) {
      return true;
    }
  }

  return false;
}

/**
 * A Drizzle migrations dir carries a `meta/_journal.json` manifest alongside the
 * numbered `.sql` files it indexes, or since 1.0 a folder for each migration.
 */
async function isDrizzleMigrationsDir(_name: string, entries: DirEntry[], listChild: ListChild): Promise<boolean> {
  const hasMeta = entries.some((entry) => entry.isDirectory && entry.name === "meta");

  if (hasMeta && (await listChild("meta")).some((entry) => !entry.isDirectory && entry.name === "_journal.json")) {
    return true;
  }

  return hasDrizzleFolders(entries, listChild);
}

/**
 * Search a repo for its Drizzle migrations directory (`drizzle`, `packages/db/drizzle`,
 * …) so project creation can record the real path instead of guessing the default.
 * Breadth-first with hidden dirs and node_modules skipped, so the shallowest match
 * wins; depth/size capped to stay fast on huge trees. Returns the repo-relative path,
 * or null when the repo has none.
 */
export async function findDrizzleMigrationsPath(
  repoDir: string,
  list: ListDirEntries = readDirEntries,
  isListed = false
): Promise<string | null> {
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

  return findRepoDir(repoDir, list, isDrizzleMigrationsDir, isListed);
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

type AppliedRow = Record<"created_at" | "hash", string> & {
  /** What 1.0 calls it. Nothing for one that an older version ran, until 1.0 has run once. */
  name?: string | null;
};

/** What Drizzle recorded in a database, the first that it ran first; empty when it never ran there. */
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

/** Whether 1.0 was used on the database with `rows`. */
const isUpgraded = (rows: AppliedRow[]): boolean => rows.some(({ name }) => name);

/**
 * What Drizzle ran on only one of two databases, for a project whose folder of it is not known. By what is in a migration, which
 * stays the same in an upgrade, or by when it was made, which stays the same when somebody edits it. Called by its name where that is
 * noted, else by the start of the hash.
 */
export async function compareDrizzleLogs(
  connector: PgConnector,
  base: string,
  branch: string
): Promise<{ onlyInBase: string[]; onlyInBranch: string[] }> {
  const [inBase, inBranch] = await Promise.all([base, branch].map((database) => readApplied(connector, database)));

  const beyond = (rows: AppliedRow[], others: AppliedRow[]): string[] => {
    const left = [...others];

    return rows.flatMap(({ created_at: at, hash, name }) => {
      const same = left.findIndex((other) => other.hash === hash || (other.created_at === at && other.name === name));

      // Two can have the same SQL, so each counts once.
      return same === -1 ? [name || hash.slice(0, 12)] : (left.splice(same, 1), []);
    });
  };

  return { onlyInBase: beyond(inBase, inBranch), onlyInBranch: beyond(inBranch, inBase) };
}

export class DrizzleMigrationAdapter implements MigrationAdapter {
  readonly guardsPromote = true;
  readonly randomNames = true;
  readonly migrateCommand: string;
  readonly migrationsRelativePath: string;

  constructor(migrationsPath: string = DEFAULT_DRIZZLE_MIGRATIONS_PATH, migrateStrategy: DrizzleMigrateStrategy = "migrate") {
    this.migrationsRelativePath = migrationsPath;
    this.migrateCommand = DRIZZLE_COMMANDS[migrateStrategy];
  }

  migrationsDir(worktreeDir: string): string {
    return join(worktreeDir, this.migrationsRelativePath);
  }

  private readMigrations(worktreeDir: string): Promise<DrizzleMigration[] | null> {
    return readMigrations(this.migrationsDir(worktreeDir));
  }

  /** The names of `migrations` as the checkout at `nameDir` has them; its own for one that is not there. */
  private async namesIn(nameDir: string, migrations: DrizzleMigration[]): Promise<string[]> {
    const there = (await this.readMigrations(nameDir)) ?? [];
    const byFolder = firstBy(there, ({ folder }) => folder);
    // Between two journals: somebody can have given one another name.
    const byWhen = firstBy(there, ({ folder, when }) => String(when ?? folder));

    return migrations.map(({ folder, name, when }) => (byWhen.get(String(when)) ?? byFolder.get(folder))?.name ?? name);
  }

  async listOnDiskMigrations(worktreeDir: string, nameDir: string = worktreeDir): Promise<string[]> {
    return this.namesIn(nameDir, (await this.readMigrations(worktreeDir)) ?? []);
  }

  async hasMigrationsSource(worktreeDir: string): Promise<boolean> {
    return (await this.readMigrations(worktreeDir)) !== null;
  }

  private async readMigrationsOnRef(reader: RefTreeReader, repoDir: string, ref: string): Promise<DrizzleMigration[]> {
    // Git tree paths are always POSIX, regardless of host OS — join with `/` directly
    // rather than node:path's join.
    const [journal, folders] = await Promise.all([
      reader.readTreeFile(repoDir, ref, `${this.migrationsRelativePath}/meta/_journal.json`),
      reader.listTreeDirectories(repoDir, ref, this.migrationsRelativePath),
    ]);

    return together(parseDrizzleJournal(journal ?? ""), inFolders(folders));
  }

  async listMigrationsOnRef(reader: RefTreeReader, repoDir: string, ref: string): Promise<string[]> {
    return this.namesIn(repoDir, await this.readMigrationsOnRef(reader, repoDir, ref));
  }

  async readMigrationSql(worktreeDir: string, name: string): Promise<string | null> {
    const migration = (await this.readMigrations(worktreeDir))?.find((one) => one.name === name);

    return migration ? readFile(join(this.migrationsDir(worktreeDir), migration.file), "utf8").catch(() => null) : null;
  }

  /**
   * Applied migration names, mapped from `drizzle.__drizzle_migrations` rows back to those
   * in the checkouts. 1.0 records the name of the migration's folder, and then that says it.
   *
   * An older version records a content `hash` and a `created_at` that is actually the journal
   * entry's `when` (a folder-generation timestamp), not an applied-at time — so `created_at`
   * is an exact, file-edit-proof key: mapping via it survives someone editing a `.sql` file
   * after it was applied. `drizzle-kit up` keeps only its second, in the name of a folder; two
   * folders can have the same one, so there it says something when a single one does, as when
   * 1.0 looks up the name itself. `hash` (sha256 of the raw `.sql`) is the fallback. `journalDirs` are
   * worktree roots to read migrations from, in order — the first dir to claim a `when`, a
   * folder or a `hash` wins, so callers pass the dirs most likely to be current first. A row
   * unmapped by all of these comes back as its raw hex hash, which will never match an on-disk
   * migration name — this fails closed: {@link ./worktree-migrations.assessMigrationStatus}
   * counts it "ahead" and refuses promote rather than silently treating an unknown applied
   * migration as safe.
   */
  async listAppliedMigrations(
    connector: PgConnector,
    dbName: string,
    journalDirs: readonly string[] = [],
    onto?: PromoteTarget
  ): Promise<string[] | null> {
    const rows = await readApplied(connector, dbName).catch(() => null);

    if (rows === null) {
      return null;
    }

    const names = await this.nameApplied(rows, journalDirs);

    if (onto === undefined || !isUpgraded(rows)) {
      return names;
    }

    // 1.0 goes by the names in the log and runs what has none. A version before it doesn't write them down.
    if (!onto.lacksUpgrade) {
      return names.filter((name, index) => rows[index].name || !onto.migrations.includes(name));
    }

    const base = await readApplied(connector, onto.baseDbName).catch(() => []);

    // The upgrade first: what a branch is about is said by its last migration.
    return isUpgraded(base) ? names : ["the upgrade to Drizzle Kit 1.0", ...names];
  }

  /** The name of the migration of each of `rows`: see {@link listAppliedMigrations}. */
  private async nameApplied(rows: AppliedRow[], journalDirs: readonly string[]): Promise<string[]> {
    // Read concurrently (cached parses across poll ticks). A checkout without migrations
    // contributes nothing; later dirs (or the hash fallback) may still resolve these rows.
    const inDirs = await Promise.all(
      journalDirs.map(async (dir) =>
        ((await this.readMigrations(dir)) ?? []).map((migration) => ({ ...migration, file: join(this.migrationsDir(dir), migration.file) }))
      )
    );

    const local = inDirs.flat();
    const byFolder = firstBy(local, ({ folder }) => folder);
    const byWhen = firstBy(local, ({ when }) => String(when));

    const inSecondOf = (at: string): DrizzleMigration | undefined => {
      const start = `${folderTime(Number(at))}_`;
      const [found, ...others] = [...byFolder.values()].filter(({ folder, when }) => when === null && folder.startsWith(start));

      return others.length === 0 ? found : undefined;
    };

    const named = rows.map(({ created_at: at, name }) => {
      const folder = name || (byWhen.get(at) ?? inSecondOf(at))?.folder;

      // By its folder, so that a migration which has another name in a later dir is still called as in the first.
      return folder && (byFolder.get(folder)?.name ?? folder);
    });

    // The hash fallback sha256s every .sql file, so it is only built when some row
    // resolved nowhere — in the steady state (this runs on every topology poll tick)
    // the maps answer everything from one journal stat per dir, and the fallback itself
    // costs one stat per .sql file once its hash is cached.
    if (named.every((name) => name !== undefined)) {
      return named as string[];
    }

    const hashes = await Promise.all(local.map(({ file }) => sqlFileHash(file)));
    const hashMap = new Map<string, string>();

    for (const [i, { name }] of local.entries()) {
      const hash = hashes[i];

      // A null hash means this entry's .sql can't be read — no hash mapping for it;
      // its other mappings still stand. First journal-order claim of a hash wins.
      if (hash !== null && !hashMap.has(hash)) {
        hashMap.set(hash, name);
      }
    }

    return rows.map((row, i) => named[i] ?? hashMap.get(row.hash) ?? row.hash);
  }

  /**
   * Before 1.0, Drizzle only looks at the newest migration that a database has, and runs those that were generated after it. An
   * older one, of a branch that was merged later, is never run: `drizzle-kit migrate` says that all is well, and leaves it out. 1.0
   * runs whatever a database lacks, so there is none once one of the checkouts is on that.
   */
  async listPassedOver(connector: PgConnector, dbName: string, names: string[], journalDirs: readonly string[]): Promise<PassedOver[]> {
    const applied = await readApplied(connector, dbName);
    const inDirs = await Promise.all(journalDirs.map((dir) => this.readMigrations(dir)));

    if (inDirs.some((migrations) => migrations?.some(({ when }) => when === null))) {
      return [];
    }

    const newest = Math.max(-1, ...applied.map((row) => Number(row.created_at)));
    const passed = new Map<string, PassedOver>();

    for (const [index, dir] of journalDirs.entries()) {
      for (const { file, name, when } of inDirs[index] ?? []) {
        const hash =
          names.includes(name) && !passed.has(name) && Number(when) <= newest
            ? await sqlFileHash(join(this.migrationsDir(dir), file))
            : null;

        if (hash !== null) {
          passed.set(name, {
            file: `${this.migrationsRelativePath}/${file}`,
            name,
            record: `INSERT INTO drizzle.${DRIZZLE_MIGRATIONS_TABLE} (hash, created_at) VALUES ('${hash}', ${when})`,
          });
        }
      }
    }

    return [...passed.values()];
  }

  async lacksUpgrade(repoDir: string, on?: { reader: RefTreeReader; ref: string }): Promise<boolean> {
    const migrations = await (on ? this.readMigrationsOnRef(on.reader, repoDir, on.ref) : this.readMigrations(repoDir));

    return migrations?.at(0)?.when != null;
  }

  /** `drizzle-kit up` names a folder after the time of the migration, and keeps the words after the number. */
  isRenamed(one: string, other: string): boolean {
    const [folder, tag] = DRIZZLE_FOLDER_PATTERN.test(one) ? [one, other] : [other, one];

    return DRIZZLE_FOLDER_PATTERN.test(folder) && !DRIZZLE_FOLDER_PATTERN.test(tag) && tag.replace(/^[^_]*_/, "") === folder.slice(15);
  }
}
