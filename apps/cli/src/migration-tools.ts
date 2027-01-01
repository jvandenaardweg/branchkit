/** The migration tools that Branchkit knows: what each is called, how its migrations are found, and for which database they are. */
import { readFile } from "node:fs/promises";
import { join, relative } from "node:path";

import type { DirEntry, ListDirEntries } from "@branchkit/core/adapters/adapter";
import { ALEMBIC_TEMPLATE, type AlembicSettings, findAlembicPath, hasAlembicTable } from "@branchkit/core/adapters/alembic";
import { DJANGO_PROGRAM, type DjangoSettings, findDjangoPath, hasDjangoTable, isDjangoProject } from "@branchkit/core/adapters/django";
import { findDrizzleMigrationsPath } from "@branchkit/core/adapters/drizzle";
import { findPrismaMigrationsPath } from "@branchkit/core/adapters/prisma";
import { findPrisma8MigrationsPath } from "@branchkit/core/adapters/prisma-8";
import type { PgConnector } from "@branchkit/core/pg-ports";
import type { MigrationSettings } from "@branchkit/core/project-schema";
import { ALEMBIC_CONFIG, commandDir, type MigrationTool } from "@branchkit/node/package-dir";

/** The migration tool of a repo, with the folder that gave it away. */
export type FoundMigrations =
  | AlembicSettings
  | DjangoSettings
  | { type: "none" }
  | (Exclude<MigrationSettings, { type: "none" }> & { migrationsPath: string });

export type FindMigrations = (repoDir: string, list: ListDirEntries, isListed?: boolean) => Promise<string | null>;

interface Tool {
  /** Whose config says where its command runs. */
  command: MigrationTool;
  find: FindMigrations;
  /** The folder that `find` gives, for the one that a person named. */
  pathOf?(named: string): string;
  /** Whether it ran on a database. For one that can be in the repo for another program: then it only counts beside another tool when it did. */
  hasRun?(connector: PgConnector, dbName: string): Promise<boolean>;
  label: string;
  /** The files that it is told by, as patterns for git below any folder. */
  telltales: string[];
}

/**
 * The first that a repo has is the one that is checked. What else a new one needs: an adapter in core with its table in `data-diff.ts`, a place in
 * `migration-factory.ts` and `package-dir.ts` of node, and here its settings in `detectMigration` and its tables in `migration-logs.ts`.
 */
const ALL = {
  prisma8: { command: "prisma", find: findPrisma8MigrationsPath, label: "Prisma 8", telltales: ["migration.json"] },
  prisma7: {
    command: "prisma",
    find: findPrismaMigrationsPath,
    label: "Prisma",
    telltales: ["migration_lock.toml", "migration.sql"],
  },
  // Its journal, or its snapshots since 1.0.
  drizzle: {
    command: "drizzle",
    find: findDrizzleMigrationsPath,
    label: "Drizzle",
    telltales: ["_journal.json", "snapshot.json"],
  },
  alembic: {
    command: "alembic",
    find: findAlembicPath,
    pathOf: (named) => named.replace(/\/versions$/, ""),
    hasRun: hasAlembicTable,
    label: "Alembic",
    telltales: [ALEMBIC_TEMPLATE, "versions/*.py"],
  },
  // Last: the folder of its program has the whole project in it, also what is another tool's.
  django: { command: "django", find: findDjangoPath, hasRun: hasDjangoTable, label: "Django", telltales: [DJANGO_PROGRAM] },
} satisfies Record<string, Tool>;

export type FolderTool = keyof typeof ALL;

export const TOOLS: Record<FolderTool, Tool> = ALL;

/** How a message names all of them. */
export const TOOL_NAMES = "Prisma, Drizzle, Alembic or Django";

export const FOLDER_TOOLS = Object.keys(TOOLS) as FolderTool[];

/** The tool of the migrations that were found. */
export function toolOf(migration: Exclude<FoundMigrations, { type: "none" }>): FolderTool {
  if (migration.type !== "prisma") {
    return migration.type;
  }

  return migration.version === 8 ? "prisma8" : "prisma7";
}

/** How a migration folder names the database that it is for: in Prisma's lock file, or in Drizzle's journal or snapshots. */
const DATABASE = /(?:^\s*provider\s*=|"dialect"\s*:)\s*"([^"]+)"/m;

/** What Prisma, Drizzle and SQLAlchemy call Postgres. */
const POSTGRES = new Set(["pg", "postgres", "postgresql"]);

/** The database that the config of Alembic for the folder at `path` names. A new one has `driver://`, which is none, and most projects say it in Python. */
async function alembicDatabase(root: string, path: string): Promise<string | undefined> {
  const { dir } = commandDir(root, relative(root, path), "alembic");
  const config = await readFile(join(root, dir, ALEMBIC_CONFIG), "utf8").catch(() => "");

  return /^sqlalchemy\.url\s*=\s*(?!driver:)(\w+)(?:\+\w+)?:/m.exec(config)?.[1];
}

/** Whether the folder at `path`, with `entries`, says that its migrations are for another database than Postgres, such as SQLite. */
async function isForOtherDatabase(root: string, path: string, entries: DirEntry[]): Promise<boolean> {
  const files = entries.filter(({ isDirectory, name }) => !isDirectory && ["_journal.json", "migration_lock.toml"].includes(name));
  // Since 1.0, Drizzle has it in the snapshot of each migration. They are all for the same one.
  const migration = entries.find(({ isDirectory, name }) => isDirectory && /^\d{14}_/.test(name));

  if (entries.some(({ name }) => name === ALEMBIC_TEMPLATE)) {
    const script = await readFile(join(path, "env.py"), "utf8").catch(() => "");

    // What the config says can be a placeholder then.
    if (/\b(?:environ|getenv|set_main_option)\b/.test(script)) {
      return false;
    }

    return !POSTGRES.has((await alembicDatabase(root, path)) ?? "postgresql");
  }

  for (const file of [...files.map(({ name }) => name), ...(migration ? [`${migration.name}/snapshot.json`] : [])]) {
    // One that can't be read says nothing.
    const database = DATABASE.exec(await readFile(join(path, file), "utf8").catch(() => ""))?.[1];

    if (database !== undefined && !POSTGRES.has(database)) {
      return true;
    }
  }

  return false;
}

/** `list` for a search after migrations in the checkout at `root`: a folder of them that is for another database than Postgres looks empty. `projects`: what is known already of Django, to share between lists. */
export const listForPostgres =
  (root: string, list: ListDirEntries, projects = new Map<string, Promise<boolean>>()): ListDirEntries =>
  async (path) => {
    const entries = await list(path);

    if (await isForOtherDatabase(root, path, entries)) {
      return [];
    }

    if (!entries.some(({ name }) => name === DJANGO_PROGRAM)) {
      return entries;
    }

    const isProject = projects.get(path) ?? isDjangoProject(root, relative(root, path) || ".");

    projects.set(path, isProject);

    // The folder of Django's program has other things in it, so only that one goes.
    return (await isProject) ? entries : entries.filter(({ name }) => name !== DJANGO_PROGRAM);
  };
