import { join } from "node:path";

import type { DataDiffTableRef } from "../data-diff";
import { isSafeMigrationName } from "../migration-sql";
import type { PgConnector } from "../pg-ports";
import {
  type DirEntry,
  findRepoDir,
  type ListDirEntries,
  type LocatedMigration,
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
  /** When it was made, as digits. Empty when its template leaves that out. */
  madeAt: string;
  /** Its file, without `.py`. */
  name: string;
  /** Those that have to run before it. */
  parents: string[];
  revision: string;
}

/** A table that Alembic can have made, with the revisions in it. */
interface VersionTable extends DataDiffTableRef {
  isDefault: boolean;
  revisions: string[];
}

/** Any table with `version_num` as its only column, the one with Alembic's own name first. */
const TABLES_QUERY = `SELECT n.nspname AS schema, c.relname AS table, format('%I.%I', n.nspname, c.relname) AS name,
    c.relname = '${ALEMBIC_VERSION_TABLE}' AS "isDefault"
  FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
  WHERE c.relkind = 'r' AND c.relpersistence <> 't' AND n.nspname NOT LIKE 'pg\\_%' AND n.nspname <> 'information_schema'
    AND (SELECT array_agg(a.attname::text) FROM pg_attribute a WHERE a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped)
      = ARRAY['version_num']
  ORDER BY "isDefault" DESC, pg_table_is_visible(c.oid) DESC, n.nspname, c.relname;`;

const migrationsCache = new Map<string, StatValidated<AlembicMigration | null>>();

/** The strings in the value that the module `text` gives to `variable`: one, a list over several lines, or none for `None`. */
function stringsOf(text: string, variable: string): string[] {
  const value =
    new RegExp(String.raw`^${variable}\s*(?::[^=\n]*)?=\s*(\([^)]*\)|\[[^\]]*\]|[^\n]*)`, "m").exec(
      text,
    )?.[1] ?? "";

  const found = [...value.replaceAll(/#.*$/gm, "").matchAll(/(["'])(.*?)\1/g)].map(
    (match) => match[2],
  );

  return /^[([]/.test(value) ? found : found.slice(0, 1);
}

/** The migration in the file `name`; null for another file, such as one with helpers. */
function parseMigration(name: string, text: string): AlembicMigration | null {
  const [revision] = stringsOf(text, "revision");

  if (revision === undefined) {
    return null;
  }

  const madeAt = /^Create Date: *(\d[\d :-]+\d)/m.exec(text)?.[1].replaceAll(/\D/g, "") ?? "";

  return {
    madeAt,
    name,
    parents: [...stringsOf(text, "down_revision"), ...stringsOf(text, "depends_on")],
    revision,
  };
}

/** The names of the migrations among `files`. */
const namesIn = (files: string[]): string[] =>
  files
    .filter((file) => file.endsWith(".py") && file !== "__init__.py" && isSafeMigrationName(file))
    .map((file) => file.slice(0, -3));

const byRevision = (graph: AlembicMigration[]): Map<string, AlembicMigration> =>
  // The first with a revision counts: that of the checkout that was asked for first.
  new Map(graph.toReversed().map((migration) => [migration.revision, migration]));

/** `revisions` and all that lead to them, each after those that it needs. Without what `graph` doesn't know. */
function leadingTo(graph: AlembicMigration[], revisions: string[]): AlembicMigration[] {
  const known = byRevision(graph);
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
        ...migration.parents.toReversed().map((revision) => ({ isReady: false, revision })),
      );
    }
  }

  return found;
}

/** All of `graph` in an order in which Alembic can run it, the older ones first where that leaves a choice. */
const inOrder = (graph: AlembicMigration[]): AlembicMigration[] =>
  leadingTo(
    graph,
    graph
      .toSorted((one, other) => one.madeAt.localeCompare(other.madeAt))
      .map(({ revision }) => revision),
  );

/** Whether a folder with `entries` is Alembic's, with a place for migrations in it. */
const isAlembicDir = (_name: string, entries: DirEntry[]): boolean =>
  entries.some(({ isDirectory, name }) => !isDirectory && name === ALEMBIC_TEMPLATE) &&
  entries.some(({ isDirectory, name }) => isDirectory && name === "versions");

/** Search a repo for Alembic's folder (`alembic`, `migrations` of Flask-Migrate, `backend/app/alembic`, …); null when it has none. */
export const findAlembicPath = (
  repoDir: string,
  list: ListDirEntries = readDirEntries,
  isListed = false,
): Promise<string | null> => findRepoDir(repoDir, list, isAlembicDir, isListed);

const readTables = (connector: PgConnector, dbName: string): Promise<VersionTable[]> =>
  connector.withClient(dbName, async (client) => {
    const { rows } = await client.query<
      Record<"name" | "schema" | "table", string> & { isDefault: boolean }
    >(TABLES_QUERY);

    const tables: VersionTable[] = [];

    for (const { isDefault, name, schema, table } of rows) {
      const { rows: versions } = await client.query<{ version_num: string }>(
        `SELECT version_num FROM ${name} ORDER BY version_num;`,
      );

      tables.push({
        isDefault,
        revisions: versions.map(({ version_num: revision }) => revision),
        schema,
        table,
      });
    }

    return tables;
  });

export class AlembicMigrationAdapter implements MigrationAdapter {
  readonly commandTool = "alembic";
  readonly guardsPromote = true;
  readonly migrateCommand: string;
  readonly migrationsRelativePath: string;
  private readonly beside: readonly string[];

  /** `beside`: the other folders of Alembic in the project, each with a table of its own. */
  constructor(
    migrationsPath: string,
    command = "alembic upgrade head",
    beside: readonly string[] = [],
  ) {
    this.beside = beside;
    this.migrationsRelativePath = migrationsPath;
    this.migrateCommand = command;
  }

  private async readGraph(
    worktreeDir: string,
    folder = this.migrationsRelativePath,
  ): Promise<AlembicMigration[]> {
    const dir = join(worktreeDir, folder, "versions");

    const names = namesIn(
      (await readDirEntries(dir)).flatMap(({ isDirectory, name }) => (isDirectory ? [] : [name])),
    );

    const migrations = await Promise.all(
      names.map((name) =>
        readFileCached(migrationsCache, join(dir, `${name}.py`), (text) =>
          parseMigration(name, text),
        ),
      ),
    );

    return migrations.filter((migration) => migration !== null);
  }

  private async readGraphs(
    dirs: readonly string[],
    folders = [this.migrationsRelativePath],
  ): Promise<AlembicMigration[]> {
    return (
      await Promise.all(folders.flatMap((folder) => dirs.map((dir) => this.readGraph(dir, folder))))
    ).flat();
  }

  /** The names of `graph`, as the checkout at `nameDir` has them: somebody can have given a file another one. */
  private async namesOf(graph: AlembicMigration[], nameDir: string): Promise<string[]> {
    const there = byRevision(await this.readGraph(nameDir));

    return inOrder(graph).map(({ name, revision }) => there.get(revision)?.name ?? name);
  }

  async listOnDiskMigrations(
    worktreeDir: string,
    nameDir: string = worktreeDir,
  ): Promise<string[]> {
    return this.namesOf(await this.readGraph(worktreeDir), nameDir);
  }

  async hasMigrationsSource(worktreeDir: string): Promise<boolean> {
    return (await this.readGraph(worktreeDir)).length > 0;
  }

  async listMigrationsOnRef(
    reader: RefTreeReader,
    repoDir: string,
    ref: string,
  ): Promise<string[]> {
    const path = `${this.migrationsRelativePath}/versions`;

    const [entries, local] = await Promise.all([
      reader.listTreeEntries(repoDir, ref, path),
      this.readGraph(repoDir),
    ]);

    // Reading a file from a ref starts a git process, so only those that this checkout lacks are read from there.
    const known = new Map(local.map((migration) => [migration.name, migration]));

    const migrations = await Promise.all(
      namesIn(entries).map(
        async (name) =>
          known.get(name) ??
          parseMigration(
            name,
            (await reader.readTreeFile(repoDir, ref, `${path}/${name}.py`)) ?? "",
          ),
      ),
    );

    return this.namesOf(
      migrations.filter((migration) => migration !== null),
      repoDir,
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
    const found = (await this.readGraphs(dirs)).find((migration) => migration.name === name);

    return found === undefined
      ? null
      : { folder: this.migrationsRelativePath, madeAt: found.madeAt, sql: null };
  }

  /**
   * The tables of `dbName` with a revision of this folder, in one of the checkouts `dirs`: where a project gave Alembic's another name,
   * that is what tells it.
   */
  async findTables(
    connector: PgConnector,
    dbName: string,
    dirs: readonly string[],
  ): Promise<DataDiffTableRef[]> {
    const [tables, graph] = await Promise.all([
      readTables(connector, dbName),
      this.readGraphs(dirs),
    ]);

    const known = byRevision(graph);

    return tables.filter(({ revisions }) => revisions.some((revision) => known.has(revision)));
  }

  /**
   * Every migration that leads to where the database is, by the files in `journalDirs`. When a file is in none of them, such as one that was
   * made again after it ran, its revision is listed by itself: then the database never counts as in sync. What it came after isn't known
   * then, so it is taken to come after all that the first checkout has.
   */
  async listAppliedMigrations(
    connector: PgConnector,
    dbName: string,
    journalDirs: readonly string[] = [],
  ): Promise<string[] | null> {
    const [tables, graph, others] = await Promise.all([
      readTables(connector, dbName).catch(() => null),
      this.readGraphs(journalDirs),
      this.readGraphs(journalDirs, [...this.beside]),
    ]);

    if (tables === null) {
      return null;
    }

    const known = byRevision(graph);
    const isKnown = (revision: string): boolean => known.has(revision);
    const ofOthers = byRevision(others);

    const log =
      tables.find(({ revisions }) => revisions.some(isKnown)) ??
      tables.find(
        ({ isDefault, revisions }) =>
          isDefault && !revisions.some((revision) => ofOthers.has(revision)),
      );

    const revisions = log?.revisions ?? [];
    const lost = revisions.filter((revision) => !isKnown(revision));

    const before =
      lost.length > 0 && journalDirs.length > 0
        ? (await this.readGraph(journalDirs[0])).map(({ revision }) => revision)
        : [];

    return [
      ...inOrder(leadingTo(graph, [...before, ...revisions])).map(({ name }) => name),
      ...lost,
    ];
  }
}
