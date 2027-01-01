import { readFile } from "node:fs/promises";
import { join } from "node:path";

import type { DataDiffTableRef } from "../data-diff";
import { isSafeMigrationName } from "../migration-sql";
import type { PgConnector } from "../pg-ports";
import {
  type DirEntry,
  findRepoDir,
  type ListDirEntries,
  type LocatedMigration,
  type LogTable,
  logTablesSql,
  type MigrationAdapter,
  readDirEntries,
  readFileCached,
  type RefTreeReader,
  type StatValidated,
} from "./adapter";

/** The table in which Alembic notes where a database is. A project can give it another name or schema in `env.py`. */
export const ALEMBIC_VERSION_TABLE = "alembic_version";

/** What every folder of Alembic has, as it makes migrations from it. */
export const ALEMBIC_TEMPLATE = "script.py.mako";

/** Where Alembic's migrations are, for the CLI: the desktop app doesn't know it. */
export interface AlembicSettings {
  /** What runs the migrations that a database lacks. */
  command?: string;
  /** Alembic's own folder: the one with `env.py`, in which `versions` has the migrations. */
  migrationsPath: string;
  type: "alembic";
}

/**
 * Alembic's migrations are a graph: each file names those that it comes after. A database only has the ones that it is at, one for each
 * line of migrations that wasn't merged into another. What ran there is everything that leads to them.
 */
interface AlembicMigration {
  /** Names for it that the `depends_on` of another one can use. */
  labels: string[];
  /** When it was made, as digits. Empty when its template leaves that out. */
  madeAt: string;
  /** Its file, without `.py`. */
  name: string;
  /** Those that have to run before it. */
  parents: string[];
  revision: string;
}

/** A table that Alembic can have made, with the revisions in it. */
type VersionTable = Omit<LogTable, "name"> & {
  revisions: string[];
};

const VERSION_TABLE_SHAPE_SQL = `c.relkind = 'r' AND c.relpersistence <> 't' AND (SELECT array_agg(a.attname::text) FROM pg_attribute a
  WHERE a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped) = ARRAY['version_num']`;

/** Any table with `version_num` as its only column, the one with Alembic's own name first. */
const TABLES_QUERY = logTablesSql(`c.relname = '${ALEMBIC_VERSION_TABLE}' AND ${VERSION_TABLE_SHAPE_SQL}`, VERSION_TABLE_SHAPE_SQL);

const migrationsCache = new Map<string, StatValidated<AlembicMigration | null>>();

/** The strings in the value that the module `text` gives to `variable`: one, a list over several lines, or none for `None`. */
function stringsOf(text: string, variable: string): string[] {
  const value = new RegExp(String.raw`^${variable}\s*(?::[^=\n]*)?=\s*(\([^)]*\)|\[[^\]]*\]|[^\n]*)`, "m").exec(text)?.[1] ?? "";

  const found = [...value.matchAll(/(["'])(.*?)\1/g)].map((match) => match[2]);

  return /^[([]/.test(value) ? found : found.slice(0, 1);
}

/** The migration in the file `name`; null for another file, such as one with helpers. */
function parseMigration(name: string, source: string): AlembicMigration | null {
  // A comment can have a bracket in it.
  const text = source.replaceAll(/#.*$/gm, "");

  if (!/^revision\b/m.test(text)) {
    return null;
  }

  // One that only Python can work out counts under its name. No database has that, so it is never taken for one that ran.
  const [revision = name] = stringsOf(text, "revision");

  const madeAt = /^Create Date: *(\d[\d :-]+\d)/m.exec(text)?.[1].replaceAll(/\D/g, "") ?? "";

  return {
    labels: stringsOf(text, "branch_labels"),
    madeAt,
    name,
    parents: [...stringsOf(text, "down_revision"), ...stringsOf(text, "depends_on")],
    revision,
  };
}

const readMigration = (dir: string, name: string): Promise<AlembicMigration | null> =>
  readFileCached(migrationsCache, join(dir, `${name}.py`), (text) => parseMigration(name, text));

/** The names of the migrations among `files`. */
const namesIn = (files: string[]): string[] =>
  files.filter((file) => file.endsWith(".py") && file !== "__init__.py" && isSafeMigrationName(file)).map((file) => file.slice(0, -3));

/** The same among `entries` of a folder on disk. */
const fileNames = (entries: DirEntry[]): string[] => namesIn(entries.flatMap(({ isDirectory, name }) => (isDirectory ? [] : [name])));

const byRevision = (graph: AlembicMigration[]): Map<string, AlembicMigration> =>
  // The first with a revision counts: that of the checkout that was asked for first.
  new Map(graph.toReversed().map((migration) => [migration.revision, migration]));

/** Whether two migrations with the same revision are one, in a file that somebody can have renamed. An id that people chose can be used twice. */
const isSame = (one: AlembicMigration, other: AlembicMigration): boolean =>
  one.name === other.name || /^[\da-f]{12}$/.test(one.revision) || (one.madeAt !== "" && one.madeAt === other.madeAt);

/** `revisions` and all that lead to them, each after those that it needs. Without what `graph` doesn't know. */
function leadingTo(graph: AlembicMigration[], revisions: string[]): AlembicMigration[] {
  const known = byRevision(graph);
  const labels = new Map(graph.flatMap(({ labels: own, revision }) => own.map((label) => [label, revision])));
  const seen = new Set<string>();
  const found: AlembicMigration[] = [];
  const stack = revisions.toReversed().map((revision) => ({ isReady: false, revision }));

  // No recursion: a project can have thousands in one line.
  for (let at = stack.pop(); at !== undefined; at = stack.pop()) {
    const migration = known.get(at.revision);

    if (migration !== undefined && at.isReady) {
      found.push(migration);
    } else if (migration !== undefined && !seen.has(at.revision)) {
      seen.add(at.revision);

      stack.push(
        { isReady: true, revision: at.revision },
        ...migration.parents.toReversed().map((parent) => ({ isReady: false, revision: labels.get(parent) ?? parent }))
      );
    }
  }

  return found;
}

/** All of `graph` in an order in which Alembic can run it, the older ones first where that leaves a choice. */
const inOrder = (graph: AlembicMigration[]): AlembicMigration[] =>
  leadingTo(
    graph,
    graph.toSorted((one, other) => one.madeAt.localeCompare(other.madeAt)).map(({ revision }) => revision)
  );

/** Whether a folder with `entries` is Alembic's, with a place for migrations in it. */
const isAlembicDir = (_name: string, entries: DirEntry[]): boolean =>
  entries.some(({ isDirectory, name }) => !isDirectory && name === ALEMBIC_TEMPLATE) &&
  entries.some(({ isDirectory, name }) => isDirectory && name === "versions");

/** `list` without a folder `versions` that has no migration right in it: those in folders below it are not read. */
const withMigrations =
  (list: ListDirEntries): ListDirEntries =>
  async (path) => {
    const entries = await list(path);

    return !isAlembicDir("", entries) || fileNames(await list(join(path, "versions"))).length > 0
      ? entries
      : entries.filter(({ name }) => name !== "versions");
  };

/** Search a repo for Alembic's folder (`alembic`, `migrations` of Flask-Migrate, `backend/app/alembic`, …); null when it has none. */
export const findAlembicPath = (repoDir: string, list: ListDirEntries = readDirEntries, isListed = false): Promise<string | null> =>
  findRepoDir(repoDir, withMigrations(list), isAlembicDir, isListed);

/** The migrations in `dir`, which is the folder `versions`. */
async function readVersions(dir: string): Promise<AlembicMigration[]> {
  const names = fileNames(await readDirEntries(dir));
  const migrations = await Promise.all(names.map((name) => readMigration(dir, name)));

  return migrations.filter((migration) => migration !== null);
}

const readTables = (connector: PgConnector, dbName: string): Promise<VersionTable[]> =>
  connector.withClient(dbName, async (client) => {
    const { rows } = await client.query<LogTable>(TABLES_QUERY);

    const tables: VersionTable[] = [];

    for (const { isDefault, name, schema, table } of rows) {
      const { rows: versions } = await client.query<{ version_num: string }>(`SELECT version_num FROM ${name} ORDER BY version_num;`);

      tables.push({
        isDefault,
        revisions: versions.map(({ version_num: revision }) => revision),
        schema,
        table,
      });
    }

    return tables;
  });

/** Whether a database has a table of Alembic, so that a folder of it can be for that database. */
export const hasAlembicTable = async (connector: PgConnector, dbName: string): Promise<boolean> =>
  (await readTables(connector, dbName)).length > 0;

export class AlembicMigrationAdapter implements MigrationAdapter {
  readonly commandTool = "alembic";
  readonly guardsPromote = true;
  readonly migrateCommand: string;
  readonly migrationsRelativePath: string;
  private readonly beside: readonly string[];

  /** `beside`: the other folders of Alembic in the project, each with a table of its own. */
  constructor(migrationsPath: string, command = "alembic upgrade head", beside: readonly string[] = []) {
    this.beside = beside;
    this.migrationsRelativePath = migrationsPath;
    this.migrateCommand = command;
  }

  /** Those that are being read, by folder: `ls` asks for the same ones for every database at once. */
  private readonly reading = new Map<string, Promise<AlembicMigration[]>>();

  private readGraph(worktreeDir: string, folder = this.migrationsRelativePath): Promise<AlembicMigration[]> {
    const dir = join(worktreeDir, folder, "versions");
    const read = this.reading.get(dir) ?? readVersions(dir).finally(() => this.reading.delete(dir));

    this.reading.set(dir, read);

    return read;
  }

  private async readGraphs(
    dirs: readonly string[],
    folders: readonly string[] = [this.migrationsRelativePath]
  ): Promise<AlembicMigration[]> {
    return (await Promise.all(folders.flatMap((folder) => dirs.map((dir) => this.readGraph(dir, folder))))).flat();
  }

  /** The names of `graph`, as the checkout at `nameDir` has them: somebody can have given a file another one. */
  private async namesOf(graph: AlembicMigration[], nameDir: string): Promise<string[]> {
    const there = byRevision(await this.readGraph(nameDir));

    return inOrder(graph).map((migration) => {
      const same = there.get(migration.revision);

      return same !== undefined && isSame(same, migration) ? same.name : migration.name;
    });
  }

  async listOnDiskMigrations(worktreeDir: string, nameDir: string = worktreeDir): Promise<string[]> {
    return this.namesOf(await this.readGraph(worktreeDir), nameDir);
  }

  async hasMigrationsSource(worktreeDir: string): Promise<boolean> {
    return (await this.readGraph(worktreeDir)).length > 0;
  }

  async listMigrationsOnRef(reader: RefTreeReader, repoDir: string, ref: string): Promise<string[]> {
    const path = `${this.migrationsRelativePath}/versions`;

    const [entries, local] = await Promise.all([reader.listTreeEntries(repoDir, ref, path), this.readGraph(repoDir)]);

    // Reading a file from a ref starts a git process, so only those that this checkout lacks are read from there.
    const known = new Map(local.map((migration) => [migration.name, migration]));

    const migrations = await Promise.all(
      namesIn(entries).map(
        async (name) =>
          known.get(name) ?? parseMigration(name, (await reader.readTreeFile(repoDir, ref, `${path}/${name}.py`)) ?? "revision")
      )
    );

    return this.namesOf(
      migrations.filter((migration) => migration !== null),
      repoDir
    );
  }

  /** Alembic's migrations are Python, so there is no SQL to read. */
  migrationsDir(): string | null {
    return null;
  }

  readMigrationSql(): Promise<string | null> {
    return Promise.resolve(null);
  }

  async locate(dirs: readonly string[], name: string): Promise<LocatedMigration | null> {
    const migrations = await Promise.all(dirs.map((dir) => readMigration(join(dir, this.migrationsRelativePath, "versions"), name)));
    const found = migrations.find((migration) => migration !== null);

    return found === undefined ? null : { folder: this.migrationsRelativePath, madeAt: found.madeAt, sql: null };
  }

  /**
   * The tables of `dbName` with a revision of this folder, in one of the checkouts `dirs`: where a project gave Alembic's another name,
   * that is what tells it.
   */
  async findTables(connector: PgConnector, dbName: string, dirs: readonly string[]): Promise<DataDiffTableRef[]> {
    const [tables, graph] = await Promise.all([readTables(connector, dbName), this.readGraphs(dirs)]);

    const known = byRevision(graph);

    return tables.filter(({ revisions }) => revisions.some((revision) => known.has(revision)));
  }

  /** Whether `env.py` gives Alembic's table another name or schema, in one of the checkouts `dirs`. */
  private async namesTable(dirs: readonly string[]): Promise<boolean> {
    const files = await Promise.all(dirs.map((dir) => readFile(join(dir, this.migrationsRelativePath, "env.py"), "utf8").catch(() => "")));

    return files.some((text) => /\bversion_table/.test(text.replaceAll(/#.*$/gm, "")));
  }

  /** Those of `tables` in which this folder's migrations are noted. More than one when a project has a schema for each customer. */
  private async ownTables(tables: VersionTable[], known: ReadonlyMap<string, unknown>, dirs: readonly string[]): Promise<VersionTable[]> {
    const isKnown = ({ revisions }: VersionTable): boolean => revisions.some((revision) => known.has(revision));
    const ofOthers = byRevision(await this.readGraphs(dirs, this.beside));

    const [first, ...others] = tables.filter(
      (table) => table.isDefault && (isKnown(table) || !table.revisions.some((revision) => ofOthers.has(revision)))
    );

    // The one that Alembic reads says where the database is, also when a copy of it has a revision that the code knows better.
    if (first !== undefined && !(await this.namesTable(dirs))) {
      return [first, ...others.filter(isKnown)];
    }

    const found = tables.filter(isKnown);

    return found.length > 0 || first === undefined ? found : [first];
  }

  /**
   * Every migration that leads to where the database is, by the files in `journalDirs`. When a file is in none of them, such as one that was
   * made again after it ran, its revision is listed by itself: then the database never counts as in sync. What it came after isn't known
   * then, so it is taken to come after all that the first checkout has. Null also when the checkouts have different migrations with the same
   * revision, as nothing says which one ran.
   */
  async listAppliedMigrations(connector: PgConnector, dbName: string, journalDirs: readonly string[] = []): Promise<string[] | null> {
    const [tables, graphs] = await Promise.all([
      readTables(connector, dbName).catch(() => null),
      Promise.all(journalDirs.map((dir) => this.readGraph(dir))),
    ]);

    if (tables === null) {
      return null;
    }

    const graph = graphs.flat();
    const known = byRevision(graph);
    const before = (graphs[0] ?? []).map(({ revision }) => revision);

    const ran = (await this.ownTables(tables, known, journalDirs)).map(({ revisions }) => {
      const lost = revisions.filter((revision) => !known.has(revision));

      return { found: leadingTo(graph, [...(lost.length > 0 ? before : []), ...revisions]), lost };
    });

    // What is noted in one table and not in another didn't run everywhere.
    const everywhere = (ran[0]?.found ?? []).filter((migration) => ran.every(({ found }) => found.includes(migration)));

    if (everywhere.some((migration) => graph.some((other) => other.revision === migration.revision && !isSame(other, migration)))) {
      return null;
    }

    return [...inOrder(everywhere).map(({ name }) => name), ...new Set(ran.flatMap(({ lost }) => lost))];
  }
}
