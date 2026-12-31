import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import { join } from "node:path";

import type { DataDiffTableRef } from "../data-diff";
import { isSafeMigrationName } from "../migration-sql";
import type { PgConnector, SqlClient } from "../pg-ports";
import { DEFAULT_DRIZZLE_MIGRATIONS_PATH, type DrizzleMigrateStrategy } from "../project-schema";
import {
  byAge,
  type DirEntry,
  findRepoDir,
  isMissingRelationError,
  type ListDirEntries,
  type LocatedMigration,
  type MigrationAdapter,
  type PassedOver,
  type PromoteTarget,
  readDirEntries,
  type RefTreeReader,
  timeInName,
} from "./adapter";

/** The table in which Drizzle notes what it ran, in the `drizzle` schema. A project can give both another name in `drizzle.config.ts`. */
export const DRIZZLE_MIGRATIONS_TABLE = "__drizzle_migrations";

/** The columns that Drizzle makes that table with, by name: before 1.0, and since. */
const LOG_COLUMNS = [
  "created_at bigint, hash text, id integer",
  "applied_at timestamp with time zone, created_at bigint, hash text, id integer, name text",
];

/** Whether these are the columns of such a table, each with its type. One of the project itself can have the same. */
export const isDrizzleLogShape = (columns: string[]): boolean => LOG_COLUMNS.includes(columns.toSorted().join(", "));

/** The same as SQL, for the table `c` of pg_class, and with a primary key: a backup that somebody made with `CREATE TABLE … AS` has none. */
export const DRIZZLE_LOG_SHAPE_SQL = `c.relkind = 'r' AND c.relpersistence <> 't' AND c.relnatts < 10 AND (
  SELECT string_agg(a.attname || ' ' || format_type(a.atttypid, a.atttypmod), ', ' ORDER BY a.attname) FROM pg_attribute a
  WHERE a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped) IN (${LOG_COLUMNS.map((columns) => `'${columns}'`).join(", ")})
  AND EXISTS (SELECT FROM pg_index i WHERE i.indrelid = c.oid AND i.indisprimary)`;

const IS_DEFAULT_SQL = `n.nspname = 'drizzle' AND c.relname = '${DRIZZLE_MIGRATIONS_TABLE}'`;

/** Every table that Drizzle can have made to note migrations in, its own first. No bigger one: all of it is read to tell, and a log is small. */
const LOGS_QUERY = `SELECT n.nspname AS schema, c.relname AS table, format('%I.%I', n.nspname, c.relname) AS name, ${IS_DEFAULT_SQL} AS "isDefault"
  FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
  WHERE (${IS_DEFAULT_SQL}) OR (${DRIZZLE_LOG_SHAPE_SQL} AND pg_relation_size(c.oid) < 16 * 1024 * 1024
    AND has_schema_privilege(n.oid, 'USAGE') AND has_table_privilege(c.oid, 'SELECT'))
  ORDER BY "isDefault" DESC, n.nspname, c.relname;`;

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

/** What `drizzle-kit up` keeps of the name in a journal: all but the number. */
const wordsOf = (tag: string): string => tag.split("_").slice(1).join("_");

const inJournal = (tag: string, when: number): DrizzleMigration => ({
  file: `${tag}.sql`,
  folder: `${folderTime(when)}_${wordsOf(tag)}`,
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
    // oxlint-disable-next-line branchkit/no-error-as-empty -- half a journal has no migrations yet, as above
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

/** The migrations in the journal of the migrations folder `dir`, or null when it can't be read. */
function readJournal(dir: string): Promise<DrizzleMigration[] | null> {
  return readFileCached(journalCache, join(dir, "meta", "_journal.json"), parseDrizzleJournal);
}

/** sha256 hex of the `.sql` file at `sqlPath`, or null when it can't be read. Prisma's checksum of it is the same. */
export function sqlFileHash(sqlPath: string): Promise<string | null> {
  return readFileCached(sqlHashCache, sqlPath, (text) => createHash("sha256").update(text).digest("hex"));
}

/** Whether a directory with `entries` has migrations of 1.0. Those of Prisma are in dated folders too, but have no snapshot. */
export async function hasDrizzleFolders(entries: DirEntry[], listChild: ListDirEntries): Promise<boolean> {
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
async function isDrizzleMigrationsDir(_name: string, entries: DirEntry[], listChild: ListDirEntries): Promise<boolean> {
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

/** A table that Drizzle can note migrations in. */
type LogTable = Record<"schema" | "table", string> & {
  isDefault: boolean;
  /** As it goes into SQL. */
  name: string;
};

/** One with how many rows it has, and for how many a migration is known. */
type KnownLog = LogTable & Record<"all" | "known", number>;

/** A migration in one of the checkouts, with the path of its SQL, and the migrations folder that it is in. */
type LocalMigration = DrizzleMigration & Record<"path" | "source", string>;

/**
 * Those of `tables` that have any of `migrations` in them: by what is in them, and by the name or time that is noted. The one that they are of
 * first. Another one can have some too: from before the project gave it another name, or of a folder with a migration of the same time.
 */
async function findLogs(client: SqlClient, tables: LogTable[], migrations: LocalMigration[]): Promise<KnownLog[]> {
  const hashes = await Promise.all(migrations.map(({ path }) => sqlFileHash(path)));
  const found: KnownLog[] = [];

  for (const table of tables) {
    const { rows } = await client.query<Record<"all" | "known", number>>(
      `SELECT count(*)::int AS all, (count(*) FILTER (WHERE hash = ANY ($1))
        + count(*) FILTER (WHERE to_jsonb(m) ->> 'name' = ANY ($2) OR created_at = ANY ($3::bigint[])))::int AS known FROM ${table.name} m`,
      [hashes, migrations.map(({ folder }) => folder), migrations.map(({ when }) => when)]
    );

    found.push({ ...table, ...rows[0] });
  }

  return found.filter(({ known }) => known > 0).toSorted((one, other) => other.known - one.known || other.all - one.all);
}

/** Whether 1.0 was used on the database with `rows`. */
const isUpgraded = (rows: AppliedRow[]): boolean => rows.some(({ name }) => name);

/** Which tables a folder notes its migrations in, as they go into SQL. */
interface DrizzleTables {
  /** Those that it can't be in where it has none of its own. */
  others: readonly string[];
  /** The one that it has. Several when a project gave it another name in one of the databases: then what is in them tells. */
  own: readonly string[];
}

/**
 * What Drizzle recorded in a database, the first that it ran first, and in which table; empty when it never ran there. 1.0 runs an older
 * migration after a newer one when its branch is merged later. `readLocal`: the migrations that tell the table when a project gave it another
 * name, only asked for when there is a choice. Without any of them in a table, it is Drizzle's own one. `tables`: which it can be, when that is known.
 */
const readApplied = (
  connector: PgConnector,
  dbName: string,
  readLocal: () => Promise<LocalMigration[]>,
  tables?: DrizzleTables
): Promise<{ log: string; rows: AppliedRow[] }> =>
  connector.withClient(dbName, async (client) => {
    const { rows: all } = await client.query<LogTable>(LOGS_QUERY);
    const own = all.filter(({ isDefault, name }) => tables?.own.includes(name) ?? isDefault);
    // The one that it had before, in a database without its own.
    const rest = tables && own.length > 0 ? own : all.filter(({ name }) => !tables?.others.includes(name));
    const isClear = own.length < 2 && rest.length === own.length;
    const [log = own[0]] = isClear ? own : await findLogs(client, rest, await readLocal());

    // `name` is null in the table of a version before 1.0, which has no such column.
    return log === undefined
      ? { log: "", rows: [] }
      : {
          log: log.name,
          rows: (await client.query<AppliedRow>(`SELECT hash, created_at, to_jsonb(m) ->> 'name' AS name FROM ${log.name} m ORDER BY id;`))
            .rows,
        };
  });

/**
 * What Drizzle ran on only one of two databases, with a line for each of them, for a project whose folder of it is not known. By what is
 * in a migration, which stays the same in an upgrade, or by when it was made, which stays the same when somebody edits it. Called by its
 * name where that is noted, else by the start of the hash. `dirs`: the checkouts, as a branch can be the first with such a folder.
 */
export async function compareDrizzleLogs(connector: PgConnector, base: string, branch: string, dirs: string[]): Promise<string[]> {
  let reading: Promise<LocalMigration[][]> | undefined;

  const readFolder = async (dir: string): Promise<LocalMigration[]> => {
    const folder = await findDrizzleMigrationsPath(dir);

    return folder === null ? [] : new DrizzleMigrationAdapter(folder).readLocal([dir]);
  };

  const readLocal = async (): Promise<LocalMigration[]> => (await (reading ??= Promise.all(dirs.map(readFolder)))).flat();

  const [inBase, inBranch] = await Promise.all(
    [base, branch].map(async (database) => (await readApplied(connector, database, readLocal)).rows)
  );

  const onlyOn = (database: string, rows: AppliedRow[], others: AppliedRow[]): string[] => {
    const left = [...others];

    const only = rows.flatMap(({ created_at: at, hash, name }) => {
      const same = left.findIndex((other) => other.hash === hash || (other.created_at === at && other.name === name));

      // Two can have the same SQL, so each counts once.
      return same === -1 ? [name || hash.slice(0, 12)] : (left.splice(same, 1), []);
    });

    return only.length > 0 ? [`only on ${database}: ${only.join(", ")}`] : [];
  };

  return [...onlyOn(base, inBase, inBranch), ...onlyOn(branch, inBranch, inBase)];
}

/** Where one or more folders of Drizzle note their migrations. */
export interface DrizzleLog extends DrizzleTables {
  /** The folder with the most in it, by its number. The first one when none is known to be in it. */
  folder: number;
}

/** Where Drizzle notes its migrations, besides the table that it makes itself: that is known by its name. */
export interface DrizzleLogs {
  /** Those with a migration that is known. They are no data of the project. */
  logs: DataDiffTableRef[];
  /** The others that can be one, with hashes as Drizzle writes them. None when every folder has its log: then they are of the project. */
  unsure: DataDiffTableRef[];
}

interface FoundDrizzleLogs extends DrizzleLogs {
  /** The one that each folder has now, and the table that Drizzle makes itself, also when nothing in that is known. */
  all: DrizzleLog[];
}

/** What a database has: the tables that can be a log, and for each folder those that have some of its migrations, its own one first. */
type SeenLogs = Record<"alike" | "tables", LogTable[]> & { logs: KnownLog[][] };

/** Which logs there are, by what is in the tables of the databases in `seen`. A copy of one that nothing is noted in anymore is none. */
function togetherLogs(seen: SeenLogs[], folders: number): DrizzleLog[] {
  const ofFolders = Array.from({ length: folders }, (_, folder) => {
    const logs = seen.map((one) => one.logs[folder].at(0));

    return { folder, known: Math.max(...logs.map((log) => log?.known ?? 0)), names: logs.map((log) => log?.name) };
  });

  const found: { folder: number; names: (string | undefined)[] }[] = [];

  for (const { folder, names } of ofFolders.filter(({ known }) => known > 0).toSorted((one, other) => other.known - one.known)) {
    // Folders share a table when they have one in common, and no database in which each has another one.
    const same = found.find(
      (one) =>
        names.some((name) => name && one.names.includes(name)) &&
        names.every((name, db) => !name || !one.names[db] || name === one.names[db])
    );

    if (same) {
      same.names = same.names.map((name, db) => name ?? names[db]);
    } else {
      found.push({ folder, names });
    }
  }

  const logs = found.map(({ folder, names }) => ({
    folder,
    isInAll: names.every(Boolean),
    own: [...new Set(names.filter((name) => name !== undefined))],
  }));

  const known = new Set(seen.flatMap((one) => one.logs.flat().map(({ name }) => name)));
  const itsOwn = seen.flatMap(({ tables }) => tables).find(({ isDefault }) => isDefault);

  if (itsOwn !== undefined && !known.has(itsOwn.name)) {
    logs.push({ folder: 0, isInAll: false, own: [itsOwn.name] });
  }

  return logs.map(({ folder, isInAll, own }) => ({
    folder,
    // When each database has it, one without it is of before the project had it, and can have it in the table of another folder.
    others: isInAll ? [] : logs.flatMap((log) => log.own).filter((name) => !own.includes(name)),
    own,
  }));
}

/**
 * Finds the tables in which Drizzle notes its migrations, in any of `databases`. `readFolders`: the migrations of each folder, only asked
 * for when a database has another table than Drizzle's own that can be one.
 */
export async function findDrizzleLogs(
  connector: PgConnector,
  databases: string[],
  readFolders: () => Promise<LocalMigration[][]>
): Promise<FoundDrizzleLogs> {
  const listed = await Promise.all(
    databases.map((database) =>
      connector.withClient(database, async (client) => ({ database, tables: (await client.query<LogTable>(LOGS_QUERY)).rows }))
    )
  );

  const hasOther = ({ tables }: Pick<SeenLogs, "tables">): boolean => tables.some(({ isDefault }) => !isDefault);

  if (!listed.some(hasOther)) {
    return {
      all: togetherLogs(
        listed.map(({ tables }) => ({ alike: [], logs: [], tables })),
        0
      ),
      logs: [],
      unsure: [],
    };
  }

  const folders = await readFolders();

  // Also where Drizzle's own is the only one: another database can have it under another name.
  const seen = await Promise.all(
    listed.map(({ database, tables }) =>
      connector.withClient(database, async (client): Promise<SeenLogs> => {
        const logs: KnownLog[][] = [];
        const alike: LogTable[] = [];

        for (const migrations of folders) {
          logs.push(await findLogs(client, tables, migrations));
        }

        for (const table of tables.filter(({ isDefault }) => !isDefault)) {
          if ((await client.query(`SELECT FROM ${table.name} WHERE hash ~ '^[0-9a-f]{64}$' LIMIT 1`)).rows.length > 0) {
            alike.push(table);
          }
        }

        return { alike, logs, tables };
      })
    )
  );

  const refs = (tables: LogTable[]): Map<string, DataDiffTableRef> =>
    new Map(tables.map(({ name, schema, table }) => [name, { schema, table }]));

  const withOther = seen.filter(hasOther);
  const logs = refs(withOther.flatMap((one) => one.logs.flat()));
  const unsure = [...refs(seen.flatMap(({ alike }) => alike))].flatMap(([name, ref]) => (logs.has(name) ? [] : [ref]));
  const hasAll = folders.length > 0 && folders.every((_, folder) => withOther.some((one) => one.logs[folder].length > 0));

  return { all: togetherLogs(seen, folders.length), logs: [...logs.values()], unsure: hasAll ? [] : unsure };
}

export class DrizzleMigrationAdapter implements MigrationAdapter {
  readonly guardsPromote = true;
  readonly randomNames = true;
  readonly migrateCommand: string;
  readonly migrationsRelativePath: string;
  private readonly beside: readonly string[];
  private readonly tables: DrizzleTables | undefined;

  /**
   * `beside`: the other folders of the project whose migrations can be in the same table. `tables`: which table that is. Without that, it is
   * the one that has the most of this folder.
   */
  constructor(
    migrationsPath: string = DEFAULT_DRIZZLE_MIGRATIONS_PATH,
    migrateStrategy: DrizzleMigrateStrategy = "migrate",
    { beside = [], tables }: { beside?: readonly string[]; tables?: DrizzleTables } = {}
  ) {
    this.beside = beside;
    this.tables = tables;
    this.migrationsRelativePath = migrationsPath;
    this.migrateCommand = DRIZZLE_COMMANDS[migrateStrategy];
  }

  migrationsDir(worktreeDir: string): string {
    return join(worktreeDir, this.migrationsRelativePath);
  }

  /**
   * The migrations in a checkout, or null when it has none that can be read. A folder that only is there because git left something
   * else in it is no migration: Drizzle doesn't run that either.
   */
  private async readMigrations(worktreeDir: string): Promise<DrizzleMigration[] | null> {
    const dir = this.migrationsDir(worktreeDir);
    const [journal, entries] = await Promise.all([readJournal(dir), readDirEntries(dir)]);

    const folders = inFolders(entries.flatMap(({ isDirectory, name }) => (isDirectory ? [name] : []))).filter(({ file }) =>
      existsSync(join(dir, file))
    );

    return journal === null && folders.length === 0 ? null : together(journal ?? [], folders);
  }

  /** The migrations of the checkouts `dirs`, in that order. One without any contributes nothing. */
  async readLocal(dirs: readonly string[]): Promise<LocalMigration[]> {
    const inDirs = await Promise.all(
      dirs.map(async (dir) =>
        ((await this.readMigrations(dir)) ?? []).map((migration) => ({
          ...migration,
          path: join(this.migrationsDir(dir), migration.file),
          source: this.migrationsRelativePath,
        }))
      )
    );

    return inDirs.flat();
  }

  /**
   * The migrations of this folder and of those beside it, in the checkouts `dirs`. Two folders can both have a `0001_change`, or two with the
   * same words that one command made in the same second: the one of the later folder is then called by its folder too.
   */
  private async readAll(dirs: readonly string[]): Promise<LocalMigration[]> {
    const all = await this.readLocal(dirs);

    for (const beside of this.beside) {
      const made = new Map(all.flatMap(({ folder, name, when }) => [[folder, when] as const, [name, when] as const]));

      for (const migration of await new DrizzleMigrationAdapter(beside).readLocal(dirs)) {
        const { when } = migration;
        const own = (key: string): string => (when !== null && (made.get(key) ?? when) !== when ? `${beside}/${key}` : key);

        all.push({ ...migration, folder: own(migration.folder), name: own(migration.name) });
      }
    }

    return all;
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

  private async readJournalOnRef(reader: RefTreeReader, repoDir: string, ref: string): Promise<DrizzleMigration[]> {
    // Git tree paths are always POSIX, regardless of host OS — join with `/` directly
    // rather than node:path's join.
    return parseDrizzleJournal((await reader.readTreeFile(repoDir, ref, `${this.migrationsRelativePath}/meta/_journal.json`)) ?? "");
  }

  async listMigrationsOnRef(reader: RefTreeReader, repoDir: string, ref: string): Promise<string[]> {
    const [journal, folders] = await Promise.all([
      this.readJournalOnRef(reader, repoDir, ref),
      reader.listTreeDirectories(repoDir, ref, this.migrationsRelativePath),
    ]);

    return this.namesIn(repoDir, together(journal, inFolders(folders)));
  }

  async readMigrationSql(worktreeDir: string, name: string): Promise<string | null> {
    const migration = (await this.readMigrations(worktreeDir))?.find((one) => one.name === name);

    return migration ? readFile(join(this.migrationsDir(worktreeDir), migration.file), "utf8").catch(() => null) : null;
  }

  /** What Drizzle recorded in `dbName`: in the table that this adapter was told, or else in the one that has the most of this folder in `all`. */
  private readLog(connector: PgConnector, dbName: string, all: LocalMigration[]): ReturnType<typeof readApplied> {
    const own = all.filter(({ source }) => source === this.migrationsRelativePath);

    return readApplied(connector, dbName, () => Promise.resolve(own), this.tables);
  }

  async locate(dirs: readonly string[], name: string): Promise<LocatedMigration | null> {
    const found = (await this.readAll(dirs)).filter((migration) => migration.name === name);

    for (const { folder, path, source, when } of found) {
      const sql = await readFile(path, "utf8").catch(() => null);

      if (sql !== null) {
        return { folder: source, madeAt: when === null ? timeInName(folder) : folderTime(when), sql };
      }
    }

    return null;
  }

  /**
   * Applied migration names, mapped from the rows in Drizzle's log back to those in the
   * checkouts, which also tell which table that is when a project gave it another name.
   * 1.0 records the name of the migration's folder, and then that says it.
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
    const local = await this.readAll(journalDirs);
    const applied = await this.readLog(connector, dbName, local).catch(() => null);

    if (applied === null) {
      return null;
    }

    const { rows } = applied;
    const names = await this.nameApplied(rows, local);

    if (onto === undefined || !isUpgraded(rows)) {
      return names;
    }

    // 1.0 goes by the names in the log and runs what has none. A version before it doesn't write them down.
    if (!onto.lacksUpgrade) {
      return names.filter((name, index) => rows[index].name || !onto.migrations.includes(name));
    }

    const base = await this.readLog(connector, onto.baseDbName, local).catch(() => null);

    // The upgrade first: what a branch is about is said by its last migration.
    return base && isUpgraded(base.rows) ? names : ["the upgrade to Drizzle Kit 1.0", ...names];
  }

  /** The name of the migration of each of `rows`: see {@link listAppliedMigrations}. */
  private async nameApplied(rows: AppliedRow[], local: LocalMigration[]): Promise<string[]> {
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

    // The rest reads every .sql file, and this runs on every tick of the app.
    if (named.every((name) => name !== undefined)) {
      return named as string[];
    }

    const hashes = await Promise.all(local.map(({ path }) => sqlFileHash(path)));

    // The first with the same hash wins. A file that can't be read has none.
    return rows.map(({ hash }, i) => named[i] ?? local[hashes.indexOf(hash)]?.name ?? hash);
  }

  /**
   * Before 1.0, Drizzle only looks at the newest migration that a database has, and runs those that were generated after it. An
   * older one, of a branch that was merged later, is never run: `drizzle-kit migrate` says that all is well, and leaves it out. 1.0
   * runs whatever a database lacks, so there is none once one of the checkouts is on that.
   */
  async listPassedOver(connector: PgConnector, dbName: string, names: string[], journalDirs: readonly string[]): Promise<PassedOver[]> {
    const all = await this.readAll(journalDirs);
    const { log, rows } = await this.readLog(connector, dbName, all);
    const upgraded = new Set(all.flatMap(({ source, when }) => (when === null ? [source] : [])));
    const newest = Math.max(-1, ...rows.map((row) => Number(row.created_at)));
    const passed = new Map<string, { madeAt: string; one: PassedOver; source: string }>();

    for (const { file, name, path, source, when } of all.filter((migration) => !upgraded.has(migration.source))) {
      const hash = names.includes(name) && !passed.has(name) && Number(when) <= newest ? await sqlFileHash(path) : null;

      if (hash !== null) {
        // oxlint-disable-next-line branchkit/no-quoted-value-in-sql -- 64 hex digits, in a line that people are shown
        const record = `INSERT INTO ${log} (hash, created_at) VALUES ('${hash}', ${when})`;

        passed.set(name, { madeAt: folderTime(Number(when)), one: { file: `${source}/${file}`, name, record }, source });
      }
    }

    const lists = [this.migrationsRelativePath, ...this.beside].map((folder) =>
      [...passed.values()].filter(({ source }) => source === folder)
    );

    // One can build on one of another folder.
    return byAge(lists).map(({ one }) => one);
  }

  async lacksUpgrade(repoDir: string, on?: { reader: RefTreeReader; ref: string }): Promise<boolean> {
    // Only a version before it has a journal.
    const journal = await (on ? this.readJournalOnRef(on.reader, repoDir, on.ref) : readJournal(this.migrationsDir(repoDir)));

    return Boolean(journal?.length);
  }

  /** `drizzle-kit up` names a folder after the time of the migration, and keeps the words after the number. */
  isRenamed(one: string, other: string): boolean {
    const [folder, tag] = DRIZZLE_FOLDER_PATTERN.test(one) ? [one, other] : [other, one];

    return DRIZZLE_FOLDER_PATTERN.test(folder) && !DRIZZLE_FOLDER_PATTERN.test(tag) && wordsOf(tag) === folder.slice(15);
  }
}
