/**
 * The migration folders of a repo. `status` and a promote go by one, and Prisma 8 together with the Prisma 7 that a project comes from.
 * What is in any other says nothing in `status`, and must not go unnoticed at a promote.
 */
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { basename, dirname, join, posix, relative } from "node:path";

import { type DirEntry, type ListDirEntries, readDirEntries } from "@branchkit/core/adapters/adapter";
import { DJANGO_PROGRAM } from "@branchkit/core/adapters/django";
import { askGit } from "@branchkit/node/git";
import { alembicConfigs } from "@branchkit/node/package-dir";

import type { CliContext } from "./context";
import { FOLDER_TOOLS, type FolderTool, listForPostgres, toolOf, TOOLS } from "./migration-tools";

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
  tool: FolderTool;
}

async function foldersAt(root: string): Promise<MigrationFolder[]> {
  const patterns = FOLDER_TOOLS.flatMap((tool) => TOOLS[tool].telltales).map((name) => `:(glob)**/${name}`);
  const listed = await askGit(root, "ls-files", "-z", "--cached", "--others", "--exclude-standard", "--", ...patterns);
  // Without those in a hidden folder, and those that were deleted: git lists them until that is committed.
  let files = (listed ?? "").split("\0").filter((file) => file !== "" && !/(^|[/])[.]/.test(file) && existsSync(join(root, file)));
  const folders: MigrationFolder[] = [];
  const projects = new Map<string, Promise<boolean>>();
  const list = (): ListDirEntries => listForPostgres(root, listing(root, files), projects);

  for (const tool of FOLDER_TOOLS) {
    const { find } = TOOLS[tool];

    // Each finds the first one only: look again without that, until there is none left.
    for (let found = await find(root, list(), true); found !== null; found = await find(root, list(), true)) {
      const inside = tool === "django" ? posix.join(found, DJANGO_PROGRAM) : `${found}/`;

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
 * `folders` without those of a tool such as Alembic, when the project goes by another one and none of `databases` has its table: then they are
 * for the database of another program. A database that can't be read counts as having it.
 */
export async function withoutUnused(
  { ctx: { connector }, migration }: Pick<CliContext, "ctx" | "migration">,
  folders: MigrationFolder[],
  databases: string[]
): Promise<MigrationFolder[]> {
  if (migration.type === "none") {
    return folders;
  }

  const own = toolOf(migration);

  const isUnused = async (tool: FolderTool): Promise<boolean> => {
    const { hasRun } = TOOLS[tool];

    if (tool === own || hasRun === undefined) {
      return false;
    }

    const ran = await Promise.all(databases.map((name) => hasRun(connector, name).catch(() => true)));

    return !ran.includes(true);
  };

  const tools = [...new Set(folders.map(({ tool }) => tool))];
  const unused = await Promise.all(tools.map(isUnused));

  return folders.filter(({ tool }) => !unused[tools.indexOf(tool)]);
}

/**
 * The folder whose migrations are checked, and those that are not: in the primary checkout, or in the one at `worktreePath`. `databases`: as
 * in {@link withoutUnused}.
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
  const folders = await withoutUnused({ ctx, migration }, await foldersIn(roots), databases);
  const alembic = [...new Set(folders.filter(({ tool }) => tool === "alembic").map(({ path }) => path))];
  const beside = await Promise.all(roots.flatMap((root) => alembic.map((folder) => alembicVersionsBeside(root, folder))));
  const found = [...folders.map(({ path }) => path), ...beside.flat()];

  return { checked: migration.migrationsPath, unchecked: [...new Set(found)].filter((folder) => !checked.has(folder)).toSorted() };
}
