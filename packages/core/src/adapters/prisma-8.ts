import { readFile } from "node:fs/promises";
import { join } from "node:path";

import { isSafeMigrationName } from "../migration-sql";
import type { PgConnector } from "../pg-ports";
import { DEFAULT_PRISMA_8_MIGRATIONS_PATH } from "../project-schema";
import {
  type DirEntry,
  findRepoDir,
  isMissingRelationError,
  type ListDirEntries,
  type LocatedMigration,
  type MaybePromise,
  type MigrationAdapter,
  readDirEntries,
  type RefTreeReader,
  timeInName,
} from "./adapter";
import { detectPrismaMigrations, PrismaMigrationAdapter } from "./prisma";

/**
 * Prisma 8 migrations are not a list but a graph: each `migrations/app/<name>/migration.json`
 * leads from one contract hash to another, and the database records only the hash it is at
 * (`prisma.signatures`). What is applied is therefore every migration that leads there. The
 * ledger can't answer that alone: adopting a database (`db sign`) records nothing in it, and
 * the baseline written afterwards never runs on that database.
 */
interface Prisma8Migration {
  createdAt: string;
  /** The contract it starts from; null for a baseline, which starts from an empty database. */
  from: string | null;
  name: string;
  to: string;
}

interface LedgerRow {
  destination_core_hash: string;
  migration_name: string;
  origin_core_hash: string | null;
}

/** Where Prisma 8 keeps its own records in a database. */
export const PRISMA_8_SCHEMA = "prisma";
export const PRISMA_8_TABLES: ReadonlySet<string> = new Set(["config", "contract", "ledger", "signatures"]);

/** What Prisma 8 noted in a database: nothing where it never ran. */
interface Prisma8State {
  ledger: LedgerRow[];
  signature: string | undefined;
}

const SIGNATURE_QUERY = `SELECT core_hash FROM "prisma"."signatures" WHERE space = 'app';`;
const LEDGER_QUERY = `SELECT migration_name, origin_core_hash, destination_core_hash FROM "prisma"."ledger" WHERE space = 'app' ORDER BY id;`;

/** Prisma 8 migration folders are `<yyyymmdd>T<hhmm>_<name>`; Prisma 7's never match, so names of both can share a list. */
const PRISMA_8_MIGRATION_DIR_PATTERN = /^\d{8}T\d{4}_/;

/** A `migrations` directory whose `app` directory (the application's own migrations) holds at least one. */
async function isPrisma8MigrationsDir(
  _name: string,
  entries: DirEntry[],
  listChild: (rel: string) => MaybePromise<DirEntry[]>
): Promise<boolean> {
  if (!entries.some((entry) => entry.isDirectory && entry.name === "app")) {
    return false;
  }

  return (await listChild("app")).some((entry) => entry.isDirectory && PRISMA_8_MIGRATION_DIR_PATTERN.test(entry.name));
}

/**
 * Search a repo for its Prisma 8 migrations (`migrations/app`, `packages/db/migrations/app`, …).
 * Returns the repo-relative path, or null when the repo has none. A project that is being
 * upgraded has none until Prisma 8 writes its first migration; until then Prisma 7 owns them.
 */
export async function findPrisma8MigrationsPath(
  repoDir: string,
  list: ListDirEntries = readDirEntries,
  isListed = false
): Promise<string | null> {
  const found = await findRepoDir(repoDir, list, isPrisma8MigrationsDir, isListed);

  return found === null ? null : `${found}/app`;
}

function parseMigration(name: string, text: string | null): Prisma8Migration | null {
  try {
    const { createdAt, from, to } = JSON.parse(text ?? "") as Record<string, unknown>;

    if (typeof to !== "string" || !(from === null || typeof from === "string")) {
      return null;
    }

    return { createdAt: typeof createdAt === "string" ? createdAt : "", from, name, to };
  } catch {
    return null;
  }
}

/** Every migration on a route that ends at `contract`. */
function leadingTo(graph: Prisma8Migration[], contract: string): Set<Prisma8Migration> {
  const found = new Set<Prisma8Migration>();
  const queue = [contract];

  for (let at = queue.pop(); at !== undefined; at = queue.pop()) {
    for (const migration of graph) {
      if (migration.to === at && !found.has(migration)) {
        found.add(migration);

        if (migration.from !== null) {
          queue.push(migration.from);
        }
      }
    }
  }

  return found;
}

/**
 * The migrations a merge made obsolete. When two branches planned from the same contract, the
 * second one plans again after the merge, and Prisma says to keep the first plan on disk. It is
 * then a side branch no database on the main route ever runs, so listing it would report it as
 * missing forever. A side branch that starts where the newest migration also starts is kept:
 * nobody has planned past that fork yet.
 */
function obsoleteIn(graph: Prisma8Migration[]): Set<Prisma8Migration> {
  const starts = new Set(graph.map((migration) => migration.from));
  const ends = graph.filter((migration) => !starts.has(migration.to)).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  const obsolete = new Set<Prisma8Migration>();
  const newest = ends.pop();

  if (newest === undefined) {
    return obsolete;
  }

  const route = leadingTo(graph, newest.to);
  const contracts = new Set<string | null>([null, ...[...route].map((migration) => migration.to)]);

  for (const end of ends) {
    const side = [...leadingTo(graph, end.to)].filter((migration) => !route.has(migration));
    const forks = side.map((migration) => migration.from).filter((from) => contracts.has(from));

    if (!forks.includes(newest.from)) {
      for (const migration of side) {
        obsolete.add(migration);
      }
    }
  }

  return obsolete;
}

function withoutObsolete(graph: Prisma8Migration[]): Prisma8Migration[] {
  const obsolete = obsoleteIn(graph);

  return graph.filter((migration) => !obsolete.has(migration));
}

const namesOf = (migrations: Iterable<Prisma8Migration>): string[] => [...migrations].map((migration) => migration.name).sort();

/** Whether a migration of `graph` leads to `contract`, or from it. */
const isIn = (graph: Prisma8Migration[], contract: string): boolean => graph.some(({ from, to }) => to === contract || from === contract);

async function readState(connector: PgConnector, dbName: string): Promise<Prisma8State> {
  try {
    return await connector.withClient(dbName, async (client) => {
      const signature = (await client.query<{ core_hash: string }>(SIGNATURE_QUERY)).rows[0]?.core_hash;

      return { ledger: (await client.query<LedgerRow & Record<string, unknown>>(LEDGER_QUERY)).rows, signature };
    });
  } catch (error) {
    if (!isMissingRelationError(error)) {
      throw error;
    }

    return { ledger: [], signature: undefined };
  }
}

/**
 * The one of `folders` whose migrations Prisma 8 ran on any of `databases`, which have the contract of a single project; null when it ran
 * none there. The first one when that can't be read: its adapter then says so. `dirs`: the checkouts.
 */
export async function findPrisma8Folder(
  connector: PgConnector,
  databases: string[],
  folders: string[],
  dirs: readonly string[]
): Promise<string | null> {
  if (folders.length === 0) {
    return null;
  }

  const states = await Promise.all(databases.map((database) => readState(connector, database).catch(() => null)));

  if (states.every((state) => state?.ledger.length === 0)) {
    return null;
  }

  const graphs = await Promise.all(
    folders.map(async (folder) => ({ folder, graph: (await new Prisma8MigrationAdapter(folder).readGraphs(dirs)).flat() }))
  );

  const known = states.flatMap((state) => graphs.filter(({ graph }) => state?.signature !== undefined && isIn(graph, state.signature)));

  return known[0]?.folder ?? folders[0];
}

/**
 * Prisma 8. `prisma7Path` is set for a project upgraded from Prisma 7 that still has its old
 * migrations: both histories are then reported as one, because a branch from before the upgrade
 * may still carry Prisma 7 migrations of its own.
 */
export class Prisma8MigrationAdapter implements MigrationAdapter {
  readonly guardsPromote = true;
  readonly migrateCommand = "npx prisma db migrate";
  readonly migrationsRelativePath: string;
  private readonly prisma7: PrismaMigrationAdapter | null;

  constructor(migrationsPath: string = DEFAULT_PRISMA_8_MIGRATIONS_PATH, prisma7Path?: string, prisma7Schema?: string) {
    this.migrationsRelativePath = migrationsPath;
    this.prisma7 = prisma7Path === undefined ? null : new PrismaMigrationAdapter(prisma7Path, undefined, prisma7Schema);
  }

  /** The migrations in each of the checkouts `dirs`. */
  readGraphs(dirs: readonly string[]): Promise<Prisma8Migration[][]> {
    return Promise.all(dirs.map((dir) => this.readGraph(dir)));
  }

  private async readGraph(worktreeDir: string): Promise<Prisma8Migration[]> {
    const entries = await readDirEntries(join(worktreeDir, this.migrationsRelativePath));

    return this.readNamed(
      worktreeDir,
      entries.filter((entry) => entry.isDirectory).map((entry) => entry.name)
    );
  }

  private readNamed(worktreeDir: string, names: string[]): Promise<Prisma8Migration[]> {
    const dir = join(worktreeDir, this.migrationsRelativePath);

    return this.parseGraph(names, (name) => readFile(join(dir, name, "migration.json"), "utf8").catch(() => null));
  }

  private async parseGraph(names: string[], read: (name: string) => Promise<string | null>): Promise<Prisma8Migration[]> {
    const migrations = names
      .filter((name) => PRISMA_8_MIGRATION_DIR_PATTERN.test(name) && isSafeMigrationName(name))
      .map(async (name) => parseMigration(name, await read(name)));

    return (await Promise.all(migrations)).filter((migration) => migration !== null);
  }

  async listOnDiskMigrations(worktreeDir: string): Promise<string[]> {
    const [prisma7, graph] = await Promise.all([this.prisma7?.listOnDiskMigrations(worktreeDir) ?? [], this.readGraph(worktreeDir)]);

    return [...prisma7, ...namesOf(withoutObsolete(graph))];
  }

  async hasMigrationsSource(worktreeDir: string): Promise<boolean> {
    return (await this.readGraph(worktreeDir)).length > 0;
  }

  async listMigrationsOnRef(reader: RefTreeReader, repoDir: string, ref: string): Promise<string[]> {
    const [prisma7, names, local] = await Promise.all([
      this.prisma7?.listMigrationsOnRef(reader, repoDir, ref) ?? [],
      reader.listTreeDirectories(repoDir, ref, this.migrationsRelativePath),
      this.readGraph(repoDir),
    ]);

    // Reading a file from a ref starts a git process, so only the migrations this checkout lacks are read from there.
    const known = new Map(local.map((migration) => [migration.name, migration]));
    const missing = names.filter((name) => !known.has(name));

    const fetched = await this.parseGraph(missing, (name) =>
      reader.readTreeFile(repoDir, ref, `${this.migrationsRelativePath}/${name}/migration.json`)
    );

    const graph = [...names.flatMap((name) => known.get(name) ?? []), ...fetched];

    return [...prisma7, ...namesOf(withoutObsolete(graph))];
  }

  /** Prisma 8 migrations are operations in JSON, not `.sql` files, so there is no SQL to inspect. */
  migrationsDir(): string | null {
    return null;
  }

  readMigrationSql(): Promise<string | null> {
    return Promise.resolve(null);
  }

  async locate(dirs: readonly string[], name: string): Promise<LocatedMigration | null> {
    const found = await Promise.all(dirs.map((dir) => this.readNamed(dir, [name])));

    return found.flat().length > 0 ? { folder: this.migrationsRelativePath, madeAt: timeInName(name), sql: null } : null;
  }

  /**
   * The migrations that lead to the contract the database is signed with, read from the graphs of
   * `journalDirs`. When that contract is in none of them (`db update` moved the database, or the
   * branch that has the migration is elsewhere), the ledger tells how far the graph was followed,
   * and the contract hash itself is listed so the database never counts as in sync.
   */
  async listAppliedMigrations(connector: PgConnector, dbName: string, journalDirs: readonly string[] = []): Promise<string[] | null> {
    const state = await readState(connector, dbName).catch(() => null);

    if (state === null) {
      return null;
    }

    const [prisma7, graphs] = await Promise.all([
      this.listAppliedPrisma7(connector, dbName, journalDirs, state.signature !== undefined),
      this.readGraphs(journalDirs),
    ]);

    if (prisma7 === null) {
      return null;
    }

    // On-disk listings leave obsolete migrations out, so a database that ran one is not ahead: it still has to reach the main route.
    const obsolete = new Set(graphs.flatMap((graph) => namesOf(obsoleteIn(graph))));

    return [...prisma7, ...appliedNames(graphs.flat(), state).filter((name) => !obsolete.has(name))];
  }

  private async listAppliedPrisma7(
    connector: PgConnector,
    dbName: string,
    journalDirs: readonly string[],
    signed: boolean
  ): Promise<string[] | null> {
    const { prisma7 } = this;

    if (prisma7 === null) {
      return [];
    }

    try {
      // A database Prisma 8 built itself has no Prisma 7 history: the baseline stands in for all of it.
      if (signed && !(await detectPrismaMigrations(connector, dbName, prisma7.schema))) {
        const onDisk = await Promise.all(journalDirs.map((dir) => prisma7.listOnDiskMigrations(dir)));

        return [...new Set(onDisk.flat())];
      }
    } catch {
      return null;
    }

    return prisma7.listAppliedMigrations(connector, dbName);
  }
}

function appliedNames(graph: Prisma8Migration[], { ledger, signature }: Prisma8State): string[] {
  if (signature === undefined) {
    return [];
  }

  if (isIn(graph, signature)) {
    return [...new Set(namesOf(leadingTo(graph, signature)))];
  }

  // Every contract the database has been at, oldest first; `past[i]` is where ledger row `i` started.
  const past = [ledger[0]?.origin_core_hash ?? "", ...ledger.map((row) => row.destination_core_hash)];
  const last = past.findLastIndex((contract) => isIn(graph, contract));
  const reached = last === -1 ? [] : namesOf(leadingTo(graph, past[last]));
  const since = ledger.slice(Math.max(last, 0)).map((row) => row.migration_name);

  return [...new Set([...reached, ...since.filter(Boolean), signature])];
}
