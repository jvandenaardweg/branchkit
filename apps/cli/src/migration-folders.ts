/**
 * The migration folders of a repo. `status` and a promote go by one, and Prisma 8 together with the Prisma 7 that a project comes from.
 * What is in any other says nothing in `status`, and must not go unnoticed at a promote.
 */
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { basename, dirname, join, posix, relative } from "node:path";

import { type DirEntry, type ListDirEntries, readDirEntries } from "@branchkit/core/adapters/adapter";
import { ALEMBIC_TEMPLATE, findAlembicPath, hasAlembicTable } from "@branchkit/core/adapters/alembic";
import { findDrizzleMigrationsPath } from "@branchkit/core/adapters/drizzle";
import { findPrismaMigrationsPath } from "@branchkit/core/adapters/prisma";
import { findPrisma8MigrationsPath } from "@branchkit/core/adapters/prisma-8";
import { askGit } from "@branchkit/node/git";
import { alembicConfigs } from "@branchkit/node/package-dir";

import { type CliContext, listForPostgres } from "./context";

/**
 * What the tools are told by: Prisma's lock file and migrations, Prisma 8's migrations, Drizzle's journal, or its snapshots since 1.0, and
 * Alembic's template beside its migrations.
 */
const TELLTALES = [
  "migration_lock.toml",
  "migration.sql",
  "migration.json",
  "_journal.json",
  "snapshot.json",
  ALEMBIC_TEMPLATE,
  "versions/*.py",
];

/** The directories that `files` are in, listed as from disk. */
function listing(root: string, files: string[]): ListDirEntries {
  const dirs = new Map<string, Map<string, DirEntry>>();

  for (const file of files) {
    for (let [path, isDirectory] = [file, false]; path !== "."; [path, isDirectory] = [dirname(path), true]) {
      const entries = dirs.get(dirname(path)) ?? new Map<string, DirEntry>();

      dirs.set(dirname(path), entries.set(basename(path), { isDirectory, name: basename(path) }));
    }
  }

  return (path) => [...(dirs.get(relative(root, path) || ".")?.values() ?? [])];
}

/** A folder with migrations, relative to the top of the checkout. */
export interface MigrationFolder {
  path: string;
  tool: "alembic" | "drizzle" | "prisma7" | "prisma8";
}

const FINDS = [
  { find: findPrisma8MigrationsPath, tool: "prisma8" },
  { find: findPrismaMigrationsPath, tool: "prisma7" },
  { find: findDrizzleMigrationsPath, tool: "drizzle" },
  { find: findAlembicPath, tool: "alembic" },
] as const;

async function foldersAt(root: string): Promise<MigrationFolder[]> {
  const patterns = TELLTALES.map((name) => `:(glob)**/${name}`);
  const listed = await askGit(root, "ls-files", "-z", "--cached", "--others", "--exclude-standard", "--", ...patterns);
  // Without those in a hidden folder, and those that were deleted: git lists them until that is committed.
  let files = (listed ?? "").split("\0").filter((file) => file !== "" && !/(^|[/])[.]/.test(file) && existsSync(join(root, file)));
  const folders: MigrationFolder[] = [];
  const list = (): ListDirEntries => listForPostgres(root, listing(root, files));

  for (const { find, tool } of FINDS) {
    // Each finds the first one only: look again without that, until there is none left.
    for (let found = await find(root, list(), true); found !== null; found = await find(root, list(), true)) {
      const inside = `${found}/`;

      folders.push({ path: found, tool });
      files = files.filter((file) => !file.startsWith(inside));
    }
  }

  return folders;
}

/**
 * Every migration folder for Postgres in the checkouts at `roots` that git does not ignore. Git doesn't look into another worktree inside
 * one either.
 */
export async function foldersIn(roots: readonly string[]): Promise<MigrationFolder[]> {
  return (await Promise.all([...new Set(roots)].map(foldersAt))).flat();
}

/** The folders with migrations that Alembic's settings add to `versions` in `folder`, which are not read. */
async function alembicVersionsBeside(root: string, folder: string): Promise<string[]> {
  const own = `${folder}/versions`;

  const read = await Promise.all(
    alembicConfigs(root, folder).map(async (config) => {
      const text = (await readFile(join(root, config), "utf8").catch(() => "")).replaceAll(/^\s*[#;].*$/gm, "");
      const named = /^version_locations\s*=\s*(\[[^\]]*\]|[^\n]*(?:\n[ \t]+[^\n]*)*)/m.exec(text)?.[1] ?? "";

      const folders = named
        .replaceAll(/%+\(here\)s/g, ".")
        .split(/[\s,;:"'[\]]+/)
        .filter(Boolean)
        .map((path) => posix.join(posix.dirname(config), path));

      return { folders, isRecursive: /^recursive_version_locations\s*=\s*true/im.test(text) };
    })
  );

  const below = read.some(({ isRecursive }) => isRecursive) ? await readDirEntries(join(root, own)) : [];

  return [
    ...read.flatMap(({ folders }) => folders.filter((path) => path !== own)),
    ...below.flatMap(({ isDirectory, name }) => (isDirectory && name !== "__pycache__" ? [`${own}/${name}`] : [])),
  ];
}

interface MigrationFolders {
  checked: string;
  unchecked: string[];
}

/**
 * `folders` without those of Alembic, when the project goes by another tool and none of `databases` has a table of it: then they are for the
 * database of another program.
 */
export async function withoutUnusedAlembic(
  { ctx, migration }: Pick<CliContext, "ctx" | "migration">,
  folders: MigrationFolder[],
  databases: string[]
): Promise<MigrationFolder[]> {
  const isUnused =
    !["alembic", "none"].includes(migration.type) && folders.some(({ tool }) => tool === "alembic") && !(await usesAlembic(ctx, databases));

  return isUnused ? folders.filter(({ tool }) => tool !== "alembic") : folders;
}

/** Whether one of `databases` has a table of Alembic. One that can't be read counts as having it. */
async function usesAlembic({ connector }: CliContext["ctx"], databases: string[]): Promise<boolean> {
  const found = await Promise.all(databases.map((name) => hasAlembicTable(connector, name).catch(() => true)));

  return found.includes(true);
}

/**
 * The folder whose migrations are checked, and those that are not: in the primary checkout, or in the one at `worktreePath`. `databases`: as
 * in {@link withoutUnusedAlembic}.
 */
export async function migrationFolders(
  { ctx, mainWorktreeRoot, migration }: Pick<CliContext, "ctx" | "mainWorktreeRoot" | "migration">,
  worktreePath: string,
  databases: string[]
): Promise<MigrationFolders | null> {
  if (migration.type === "none") {
    return null;
  }

  const checked = new Set([migration.migrationsPath, "prisma7MigrationsPath" in migration ? migration.prisma7MigrationsPath : undefined]);
  const roots = [...new Set([mainWorktreeRoot, worktreePath])];
  const folders = await withoutUnusedAlembic({ ctx, migration }, await foldersIn(roots), databases);
  const alembic = [...new Set(folders.filter(({ tool }) => tool === "alembic").map(({ path }) => path))];
  const beside = await Promise.all(roots.flatMap((root) => alembic.map((folder) => alembicVersionsBeside(root, folder))));
  const found = [...folders.map(({ path }) => path), ...beside.flat()];

  return { checked: migration.migrationsPath, unchecked: [...new Set(found)].filter((folder) => !checked.has(folder)).toSorted() };
}
