/**
 * What the migration tools of a project ran, by the tables in which they note that. Several folders with migrations can share one, a
 * folder can be for another database, and a branch can move one. So what a table says is compared as a whole, and the folders only tell
 * the names, the SQL and where to run a command.
 */
import { existsSync } from "node:fs";
import { join } from "node:path";

import { AlembicMigrationAdapter } from "@branchkit/core/adapters/alembic";
import { DJANGO_MIGRATIONS_TABLE, DjangoMigrationAdapter, hasDjangoTable } from "@branchkit/core/adapters/django";
import { type DrizzleLog, type DrizzleLogs, DrizzleMigrationAdapter, findDrizzleLogs } from "@branchkit/core/adapters/drizzle";
import { PRISMA_MIGRATIONS_TABLE, PrismaMigrationAdapter, rankPrismaFolders, readPrismaLogs } from "@branchkit/core/adapters/prisma";
import { findPrisma8Folder, Prisma8MigrationAdapter } from "@branchkit/core/adapters/prisma-8";
import type { DataDiffTableRef } from "@branchkit/core/data-diff";
import { askGit } from "@branchkit/node/git";
import type { MigrationHistory } from "@branchkit/node/merge/start-schema";
import { prismaSchemaOf } from "@branchkit/node/migration-factory";
import { alembicCommand, checkoutWith, commandDir, djangoCommand, packageDir } from "@branchkit/node/package-dir";

import type { CliContext } from "./context";
import { foldersIn, type MigrationFolder, withoutUnused } from "./migration-folders";
import { FOLDER_TOOLS, type FolderTool, toolOf } from "./migration-tools";

export interface MigrationLogs extends DrizzleLogs {
  /** Every folder with migrations. */
  folders: MigrationFolder[];
  /** One for each table. */
  histories: MigrationHistory[];
  /** Whether the project has more than one folder with migrations. The Prisma 7 that it came from doesn't count. */
  severalFolders: boolean;
}

/** Whether one of the checkouts at `dirs` has a config of Drizzle. */
async function hasDrizzleConfig(dirs: string[]): Promise<boolean> {
  const listed = await Promise.all(
    dirs.map((dir) => askGit(dir, "ls-files", "--cached", "--others", "--exclude-standard", "--", ":(glob)**/drizzle*.config.*"))
  );

  return listed.some(Boolean);
}

/** Whether both folders are in the same package, in the first of the checkouts `dirs` that has them. */
function areInOnePackage(one: string, other: string, dirs: string[]): boolean {
  const root = dirs.find((dir) => [one, other].every((folder) => existsSync(join(dir, folder))));

  return root === undefined || packageDir(root, one) === packageDir(root, other);
}

/** Whether the command of Prisma 8 for the folder `own` can take the config of another one of `folders`, which is beside its own. */
function sharesConfigs(own: string, folders: string[], dirs: string[]): boolean {
  const root = checkoutWith(dirs, own) as string;
  const { configs, dir } = commandDir(root, own, "prisma");

  return configs > 1 && folders.some((folder) => folder !== own && commandDir(root, folder, "prisma").dir === dir);
}

/** What Prisma ran on `databases`: one for each table of Prisma 7, and one for Prisma 8. */
async function prismaHistories(
  { connectionStringForDb, ctx: { connector }, naming }: CliContext,
  databases: string[],
  folders: Record<"prisma7" | "prisma8", string[]>,
  dirs: string[]
): Promise<MigrationHistory[]> {
  const read = folders.prisma7.length > 0 ? databases.map((database) => readPrismaLogs(connector, database)) : [];
  const found = (await Promise.all(read)).flat();
  const namesSchema = prismaSchemaOf(connectionStringForDb(naming.baseDbName)) !== undefined;

  const tables = await Promise.all(
    [...new Set(found.map(({ schema }) => schema))].map(async (schema) => {
      const logs = found.filter((log) => log.schema === schema);
      const rows = logs.flatMap((log) => log.rows);

      return {
        folders: await rankPrismaFolders(folders.prisma7, rows, dirs),
        inBoth: logs.length === databases.length,
        name: `${schema}.${PRISMA_MIGRATIONS_TABLE}`,
        // Without a schema where the connection string names none, so that a migration runs with the search_path of the project.
        schema: !namesSchema && logs.some(({ isDefault }) => isDefault) ? undefined : schema,
      };
    })
  );

  const prisma8 = await findPrisma8Folder(connector, databases, folders.prisma8, dirs);

  // A database that Prisma 8 made itself lacks the table of the Prisma 7 that its package comes from. Its adapter knows what that means.
  const old = tables.find(({ folders: [first], inBoth }) => prisma8 !== null && !inBoth && areInOnePackage(prisma8, first, dirs));

  return [
    ...(prisma8 === null
      ? []
      : [
          {
            adapter: new Prisma8MigrationAdapter(prisma8, old?.folders[0], old?.schema),
            needsConfig: sharesConfigs(prisma8, folders.prisma8, dirs),
            table: "prisma.ledger",
          },
        ]),
    ...tables
      .filter((table) => table !== old)
      .map(({ folders: [first, ...beside], name, schema }) => ({
        adapter: new PrismaMigrationAdapter(first, undefined, schema, beside),
        table: name,
      })),
  ];
}

/** What Drizzle ran: one for each of its tables. */
const drizzleHistories = (logs: DrizzleLog[], folders: string[]): MigrationHistory[] =>
  folders.length === 0
    ? []
    : logs.map(({ folder, ...tables }) => ({
        adapter: new DrizzleMigrationAdapter(folders[folder], undefined, {
          beside: folders.filter((_, index) => index !== folder),
          tables,
        }),
        table: tables.own[0],
      }));

/** The first of the checkouts `dirs` that has `folder`. Git can have left it out of all of them. */
const rootOf = (dirs: string[], folder: string): string => checkoutWith(dirs, folder) ?? dirs[0];

/** What Alembic ran on `databases`: one for each of `folders` with a migration that ran there. With a single folder there is no doubt. */
async function alembicHistories(
  { ctx: { connector } }: CliContext,
  databases: string[],
  folders: string[],
  dirs: string[]
): Promise<Array<{ history: MigrationHistory; tables: DataDiffTableRef[] }>> {
  const found = await Promise.all(
    folders.map(async (folder) => {
      const root = rootOf(dirs, folder);
      const beside = folders.filter((path) => path !== folder);
      const adapter = new AlembicMigrationAdapter(folder, alembicCommand(root, folder), beside);
      const tables = (await Promise.all(databases.map((database) => adapter.findTables(connector, database, dirs)))).flat();

      return { history: { adapter, table: `${folder} (Alembic)` }, tables };
    })
  );

  return found.filter(({ tables }) => folders.length === 1 || tables.length > 0);
}

/**
 * What Django ran on `databases`. All of it is in one table, and no other project in the repo can use another one in the same database. So the
 * first of `folders` stands for all of them.
 */
async function djangoHistories(
  { ctx: { connector } }: CliContext,
  databases: string[],
  [folder]: string[],
  dirs: string[]
): Promise<MigrationHistory[]> {
  if (folder === undefined || !(await Promise.all(databases.map((database) => hasDjangoTable(connector, database)))).includes(true)) {
    return [];
  }

  const command = djangoCommand(rootOf(dirs, folder), folder);

  return [{ adapter: new DjangoMigrationAdapter(folder, command), table: DJANGO_MIGRATIONS_TABLE }];
}

const checkedFolder = (migration: CliContext["migration"]): MigrationFolder[] =>
  migration.type === "none" ? [] : [{ path: migration.migrationsPath, tool: toolOf(migration) }];

/** Whether the project came from Prisma 7 to Prisma 8, and `prisma7` is all that is left of that: then it still has a single history. */
const isUpgraded = (migration: CliContext["migration"], prisma7: string[], dirs: string[]): boolean =>
  migration.type === "prisma" &&
  migration.version === 8 &&
  prisma7.length === 1 &&
  areInOnePackage(migration.migrationsPath, prisma7[0], dirs);

/** The folders with migrations in the checkouts `dirs`, and those of each tool. */
async function readFolders({ ctx, migration }: CliContext, databases: string[], dirs: string[]) {
  // The one that is checked can be in none of them: git can ignore it.
  const found = [...checkedFolder(migration), ...(await withoutUnused({ ctx, migration }, await foldersIn(dirs), databases))];
  const folders = [...new Map(found.map((folder) => [folder.path, folder])).values()];

  const byTool = Object.fromEntries(
    FOLDER_TOOLS.map((tool) => [tool, folders.filter((folder) => folder.tool === tool).map(({ path }) => path)])
  ) as Record<FolderTool, string[]>;

  return { ...byTool, folders, severalFolders: folders.length > (isUpgraded(migration, byTool.prisma7, dirs) ? 2 : 1) };
}

/** What was run on the base and on the database `name`. `dirs`: the checkouts to read migrations from. */
export async function findMigrationLogs(context: CliContext, name: string, dirs: string[]): Promise<MigrationLogs> {
  const { ctx, migration, naming } = context;
  const databases = [name, naming.baseDbName];
  // At the same time as the databases, as git takes a while in a big repo.
  const reading = readFolders(context, databases, dirs);

  const [{ drizzle, folders, prisma7, prisma8, severalFolders }, { all, logs, unsure }, ranAlembic, ranDjango] = await Promise.all([
    reading,
    findDrizzleLogs(ctx.connector, databases, async () =>
      Promise.all((await reading).drizzle.map((folder) => new DrizzleMigrationAdapter(folder).readLocal(dirs)))
    ),
    reading.then((found) => alembicHistories(context, databases, found.alembic, dirs)),
    reading.then((found) => djangoHistories(context, databases, found.django, dirs)),
  ]);

  // In a project without Drizzle, it is one of the project itself.
  const usesDrizzle = unsure.length > 0 && (drizzle.length > 0 || (await hasDrizzleConfig(dirs)));

  const histories =
    severalFolders || migration.type === "none"
      ? [
          ...(await prismaHistories(context, databases, { prisma7, prisma8 }, dirs)),
          ...drizzleHistories(all, drizzle),
          ...ranAlembic.map(({ history }) => history),
          ...ranDjango,
        ]
      : [{ adapter: ctx.migrations }];

  return {
    folders,
    histories,
    logs: [...logs, ...ranAlembic.flatMap(({ tables }) => tables)],
    severalFolders,
    unsure: usesDrizzle ? unsure : [],
  };
}
