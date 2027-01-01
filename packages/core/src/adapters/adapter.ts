/**
 * The `MigrationAdapter` port lets the tool understand a project's migration
 * history (on-disk migration folders + applied migrations in a DB) without
 * hard-coding a single ORM, plus the shared directory-scan helpers adapters use to
 * implement it.
 */
import { readdir, readFile, stat } from "node:fs/promises";
import { join } from "node:path";

import type { PgConnector } from "../pg-ports";

/** A table in which a tool can note what it ran. */
export type LogTable = Record<"schema" | "table", string> & {
  isDefault: boolean;
  /** As it goes into SQL. */
  name: string;
};

/**
 * Lists the tables that are `isDefault`, which is the tool's own name, and then those with the `shape` of it, as a project can give it another
 * name. Both are SQL on `c` of pg_class and `n` of pg_namespace. No bigger one: all of it is read to tell, and a log is small.
 */
export const logTablesSql = (isDefault: string, shape: string): string =>
  `SELECT n.nspname AS schema, c.relname AS table, format('%I.%I', n.nspname, c.relname) AS name, ${isDefault} AS "isDefault"
  FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
  WHERE (${isDefault}) OR (${shape} AND pg_relation_size(c.oid) < 16 * 1024 * 1024
    AND has_schema_privilege(n.oid, 'USAGE') AND has_table_privilege(c.oid, 'SELECT'))
  ORDER BY "isDefault" DESC, pg_table_is_visible(c.oid) DESC, n.nspname, c.relname;`;

/** Git-tree access an adapter uses to list migrations committed on a ref without checking it out. */
export interface RefTreeReader {
  listTreeDirectories(repoDir: string, ref: string, treePath: string): Promise<string[]>;
  /** Also the files, for a tool that has no folder for each migration. */
  listTreeEntries(repoDir: string, ref: string, treePath: string): Promise<string[]>;
  /** Every file below it, as a path from the top of the repo. */
  listTreeFiles(repoDir: string, ref: string, treePath: string): Promise<string[]>;
  readTreeFile(repoDir: string, ref: string, filePath: string): Promise<string | null>;
}

/** A migration that a tool's own command never runs any more on some database. */
export interface PassedOver {
  /** Its SQL, relative to a worktree root. */
  file: string;
  name: string;
  /** The statement that notes it as applied, as the tool does. With nothing in it that a shell reads between double quotes. */
  record: string;
}

/** A migration as it is in a checkout. */
export interface LocatedMigration {
  /** The migrations folder that it is in, relative to the top of the checkout. */
  folder: string;
  /** When it was made, as digits that sort by time. Empty when nothing says that, as for a baseline `0_init`. */
  madeAt: string;
  /** Null for a tool without SQL files. */
  sql: string | null;
}

/** The time at the start of the name of a migration, for {@link LocatedMigration.madeAt}. */
export const timeInName = (name: string): string => /^\d{8}T?\d{4,6}/.exec(name)?.[0].replace("T", "") ?? "";

/** What is in `lists` as one list, the oldest first. Each keeps its own order: in that one it was run. */
export function byAge<T extends Pick<LocatedMigration, "madeAt">>(lists: T[][]): T[] {
  const aged = lists.flatMap((list) => {
    let age = "";

    return list.map((item) => {
      age = item.madeAt > age ? item.madeAt : age;

      return { age, item };
    });
  });

  return aged.toSorted((one, other) => Number(one.age > other.age) - Number(one.age < other.age)).map(({ item }) => item);
}

/** What a promote would replace, and the main branch that goes with it. */
export interface PromoteTarget {
  baseDbName: string;
  /** As {@link MigrationAdapter.lacksUpgrade} has it for that branch. */
  lacksUpgrade: boolean;
  /** The migrations of that branch. */
  migrations: string[];
}

/** What a database ran that no checkout has a file of, each in the order in which it ran. */
export interface WithoutFile {
  /** Of the project itself, and a later one of the same app has its file: somebody removed it, such as after squashing. */
  deleted: string[];
  /** Of an app without files in the repo. */
  packages: string[];
  /** Of the project itself, and the last of its app: some other branch has the file. */
  unmerged: string[];
}

export interface MigrationAdapter {
  /**
   * Whether this adapter enforces the promote guard + snapshot drift checks.
   * `false` for {@link NoneAdapter}, which disables both.
   */
  readonly guardsPromote: boolean;
  /** Whether the tool makes up the names of migrations: `0003_brave_hulk` says nothing of what it does. */
  readonly randomNames?: boolean;
  /**
   * Migration names applied in `dbName`.
   *  - `string[]` (possibly empty) when the history table exists.
   *  - `null` when the state is unknowable (DB unreachable, or no adapter).
   *
   * The names returned here must live in the same name space as
   * {@link listOnDiskMigrations} and {@link readMigrationSql}, because
   * {@link ./worktree-migrations.assessMigrationStatus} correlates them by exact string.
   * Prisma stores migration *names*, so this is a direct query; a hash-based tracker
   * (e.g. Drizzle's `__drizzle_migrations`, which records only content hashes before 1.0) instead needs
   * `journalDirs` — worktree roots whose on-disk migration journals may be needed to map
   * hash-tracked applied rows back to migration names (earlier dirs win; rows no journal
   * can name come back as raw hashes). Name-tracked adapters (Prisma) ignore it.
   *
   * Invariant: callers comparing two databases' applied lists (e.g. via
   * {@link ./worktree-migrations.missingFrom}) must pass the SAME journalDirs to
   * both calls so both lists live in one namespace.
   *
   * With `onto`, as the main branch has to see it once `dbName` is promoted: an upgrade of the tool that it lacks counts as one
   * more migration, and a migration that the upgraded tool would run again counts as not run.
   */
  listAppliedMigrations(
    connector: PgConnector,
    dbName: string,
    journalDirs?: readonly string[],
    onto?: PromoteTarget
  ): Promise<string[] | null>;
  /**
   * Migration names committed on `ref` — same namespace as {@link listOnDiskMigrations}.
   * `[]` when the ref/path is unreadable or the adapter tracks nothing.
   */
  listMigrationsOnRef(reader: RefTreeReader, repoDir: string, ref: string): Promise<string[]>;
  /**
   * Migration folder names committed on disk in a worktree (sorted). `nameDir`: the worktree root whose names count, for a
   * tool that gave its migrations other names in an upgrade that is not on every branch yet. The names of
   * {@link listMigrationsOnRef} are those of its `repoDir` for the same reason.
   */
  listOnDiskMigrations(worktreeDir: string, nameDir?: string): Promise<string[]>;
  /** Whether an upgrade of the tool gave the migration `one` the name `other`, or the other way round. Not there for a tool that never does that. */
  isRenamed?(one: string, other: string): boolean;
  /**
   * Whether the worktree's migrations source (Prisma's directory, Drizzle's journal or folders)
   * exists and is readable. {@link listOnDiskMigrations} returns `[]` both for "no
   * migrations yet" and for a missing/misconfigured path; the promote guard uses this
   * to refuse the latter instead of failing open.
   */
  hasMigrationsSource(worktreeDir: string): Promise<boolean>;
  /** Of `applied`, those without a file in `known`. Only there for a tool that also notes the migrations of packages, whose files are not in the repo. */
  withoutFile?(applied: readonly string[], known: readonly string[]): WithoutFile;
  /**
   * What tells by its name whether two migrations are the same: a hash of what is in each of those of the checkout at `repoDir`, or of those
   * `on` a git ref of it. Only there for a tool that numbers them, so that two branches can give one name to two.
   */
  readContents?(repoDir: string, on?: { reader: RefTreeReader; ref: string }): Promise<Record<string, string>>;
  /** The migration `name` in the first of the checkouts `dirs` that has it; null when none has. */
  locate?(dirs: readonly string[], name: string): Promise<LocatedMigration | null>;
  /**
   * Those of {@link listAppliedMigrations} that somebody only marked as run in `dbName`, such as a baseline of the tables that a
   * database had before the tool. Not there for a tool that doesn't note that.
   */
  listMarkedMigrations?(connector: PgConnector, dbName: string): Promise<string[]>;
  /**
   * Of the migrations `names`, which `dbName` lacks, those that {@link migrateCommand} passes over there. Not there for a tool
   * that runs whatever a database lacks. `journalDirs`: as in {@link listAppliedMigrations}.
   */
  listPassedOver?(connector: PgConnector, dbName: string, names: string[], journalDirs: readonly string[]): Promise<PassedOver[]>;
  /**
   * Whether the migrations of the checkout at `repoDir`, or those `on` a git ref of it, are from before an upgrade that changed how
   * the tool notes what it ran. Not there for a tool that never changed that.
   */
  lacksUpgrade?(repoDir: string, on?: { reader: RefTreeReader; ref: string }): Promise<boolean>;
  /** Whose config says in which folder {@link migrateCommand} runs. That of Prisma when it is not there. */
  readonly commandTool?: "alembic" | "django";
  /** The shell command to apply pending migrations, or `null` when unavailable. */
  readonly migrateCommand: string | null;
  /**
   * Absolute path of this worktree's migrations directory — the stable identity a scan
   * cache keys on (migration folders are immutable once written). `null` means this
   * adapter cannot supply SQL for inspection (the documented convention for
   * {@link NoneAdapter} and any future adapter whose migrations are not `.sql` files);
   * SQL inspection is then disabled while migration listing keeps working.
   */
  migrationsDir(worktreeDir: string): string | null;
  /** The migrations directory relative to a worktree root (e.g. `"prisma/migrations"`), or `null`. */
  readonly migrationsRelativePath: string | null;
  /**
   * The raw SQL text of migration `name` under `worktreeDir`, or `null` when it cannot
   * be read (missing file, or a name that fails the adapter's safety/naming checks).
   */
  readMigrationSql(worktreeDir: string, name: string): Promise<string | null>;
  /** The schema that the tool runs a migration in; without one, the database's own search_path says it. */
  readonly schema?: string;
}

/**
 * Postgres "relation does not exist" (42P01) — e.g. the `_prisma_migrations` table is
 * absent — or "invalid schema name" (3F000) — e.g. querying `"drizzle"."__drizzle_migrations"`
 * when the `drizzle` schema itself doesn't exist yet.
 */
export function isMissingRelationError(error: unknown): boolean {
  if (!(error && typeof error === "object" && "code" in error)) {
    return false;
  }

  const code = (error as { code?: string }).code;

  return code === "42P01" || code === "3F000";
}

/** Directory entry as seen by {@link findRepoDir}; injectable so tests never touch the real fs. */
export interface DirEntry {
  isDirectory: boolean;
  name: string;
}
/**
 * `MaybePromise` so injected sync fakes keep working unchanged next to the real async
 * lister — and so a missed `await` on a consumer is a compile error (array methods
 * don't exist on the union), not a runtime surprise.
 */
export type MaybePromise<T> = T | Promise<T>;
export type ListDirEntries = (path: string) => MaybePromise<DirEntry[]>;

export async function readDirEntries(path: string): Promise<DirEntry[]> {
  try {
    return (await readdir(path, { withFileTypes: true })).map((entry) => ({ isDirectory: entry.isDirectory(), name: entry.name }));
  } catch {
    // oxlint-disable-next-line branchkit/no-error-as-empty -- a repo is searched folder by folder, and most of them may be missing
    return [];
  }
}

/**
 * Wrap a lister so each path is listed at most once, sharing in-flight promises —
 * several concurrent repo walks (env probe + one per adapter) then cost one readdir
 * per directory between them. Scoped to a single inspection; never long-lived.
 */
export function memoizeListDirEntries(list: ListDirEntries): (path: string) => Promise<DirEntry[]> {
  const results = new Map<string, Promise<DirEntry[]>>();

  return (path: string) => {
    let result = results.get(path);

    if (!result) {
      result = Promise.resolve(list(path));
      results.set(path, result);
    }

    return result;
  };
}

const SEARCH_SKIP_DIRS = new Set(["node_modules", "site-packages"]);
const SEARCH_MAX_DEPTH = 6;
const SEARCH_MAX_DIRS = 2000;

/**
 * Search a repo for a directory matching `isMatch` (e.g. a Prisma migrations dir) so
 * project creation can record the real path instead of guessing the default.
 * Breadth-first with hidden dirs and node_modules skipped, so the shallowest match
 * wins; depth/size capped to stay fast on huge trees. Returns the repo-relative path,
 * or null when the repo has none. `listChild` passed to `isMatch` lists entries of a
 * path relative to the directory under consideration, for matchers that need to
 * inspect subdirectories. `isListed`: `list` has nothing but the folders to look in, so none of
 * them is too deep, one too many or hidden.
 */
export async function findRepoDir(
  repoDir: string,
  list: ListDirEntries,
  isMatch: (dirName: string, entries: DirEntry[], listChild: (rel: string) => MaybePromise<DirEntry[]>) => MaybePromise<boolean>,
  isListed = false
): Promise<string | null> {
  const [maxDepth, maxDirs] = isListed ? [Number.POSITIVE_INFINITY, Number.POSITIVE_INFINITY] : [SEARCH_MAX_DEPTH, SEARCH_MAX_DIRS];
  let level = [{ name: "", rel: "" }];
  let left = maxDirs;

  for (let depth = 0; level.length > 0 && depth <= maxDepth; depth++) {
    const dirs = level.slice(0, left);

    left -= dirs.length;
    level = [];
    // The folders of a level together: one by one, those of a large repo take several times as long.
    const listed = await Promise.all(dirs.map(({ rel }) => list(rel ? join(repoDir, rel) : repoDir)));

    for (const [index, { name, rel }] of dirs.entries()) {
      const entries = listed[index];

      if (rel && (await isMatch(name, entries, (child) => list(join(repoDir, rel, child))))) {
        return rel;
      }

      for (const entry of entries) {
        if (entry.isDirectory && (isListed || !entry.name.startsWith(".")) && !SEARCH_SKIP_DIRS.has(entry.name)) {
          level.push({ name: entry.name, rel: rel ? `${rel}/${entry.name}` : entry.name });
        }
      }
    }
  }

  return null;
}

export interface StatValidated<T> {
  mtimeMs: number;
  size: number;
  value: T;
}

/**
 * Read + parse `path` through a stat-validated cache. Any stat/read failure
 * drops the entry and returns null — the caller's historical per-file error
 * swallow — and is never negative-cached, so a file appearing mid-checkout is
 * seen on the next call.
 */
export async function readFileCached<T>(cache: Map<string, StatValidated<T>>, path: string, parse: (text: string) => T): Promise<T | null> {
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
