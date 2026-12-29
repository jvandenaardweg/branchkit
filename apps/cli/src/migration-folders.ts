/**
 * The migration folders of a repo that Branchkit does not check. It goes by one, and Prisma 8 together with the Prisma 7 that
 * a project comes from. What is in any other says nothing in `status`, and must not go unnoticed at a promote.
 */
import { existsSync } from "node:fs";
import { basename, dirname, join, relative } from "node:path";

import type { DirEntry, ListDirEntries } from "@branchkit/core/adapters/adapter";
import { findDrizzleMigrationsPath } from "@branchkit/core/adapters/drizzle";
import { findPrismaMigrationsPath } from "@branchkit/core/adapters/prisma";
import { findPrisma8MigrationsPath } from "@branchkit/core/adapters/prisma-8";
import { askGit } from "@branchkit/node/git";

import { type CliContext, listForPostgres } from "./context";

/** What the tools are told by: Prisma's lock file and migrations, Prisma 8's migrations, and Drizzle's journal, or its snapshots since 1.0. */
const TELLTALES = ["migration_lock.toml", "migration.sql", "migration.json", "_journal.json", "snapshot.json"];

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

/** Every migration folder for Postgres in the checkout at `root` that git does not ignore. Git doesn't look into another worktree inside it either. */
async function foldersIn(
  root: string,
  finds = [findPrisma8MigrationsPath, findPrismaMigrationsPath, findDrizzleMigrationsPath]
): Promise<string[]> {
  const patterns = TELLTALES.map((name) => `:(glob)**/${name}`);
  const listed = await askGit(root, "ls-files", "-z", "--cached", "--others", "--exclude-standard", "--", ...patterns);
  // Without those in a hidden folder, and those that were deleted: git lists them until that is committed.
  let files = (listed ?? "").split("\0").filter((file) => file !== "" && !/(^|[/])[.]/.test(file) && existsSync(join(root, file)));
  const folders: string[] = [];
  const list = (): ListDirEntries => listForPostgres(listing(root, files));

  for (const find of finds) {
    // Each finds the first one only: look again without that, until there is none left.
    for (let found = await find(root, list(), true); found !== null; found = await find(root, list(), true)) {
      const inside = `${found}/`;

      folders.push(found);
      files = files.filter((file) => !file.startsWith(inside));
    }
  }

  return folders;
}

interface MigrationFolders {
  checked: string;
  unchecked: string[];
}

/** The folder whose migrations are checked, and those that are not: in the primary checkout, or in the one at `worktreePath`. */
export async function migrationFolders(
  { mainWorktreeRoot, migration }: Pick<CliContext, "mainWorktreeRoot" | "migration">,
  worktreePath: string
): Promise<MigrationFolders | null> {
  if (migration.type === "none") {
    return null;
  }

  const checked = new Set([migration.migrationsPath, "prisma7MigrationsPath" in migration ? migration.prisma7MigrationsPath : undefined]);
  const found = await Promise.all([...new Set([mainWorktreeRoot, worktreePath])].map((root) => foldersIn(root)));

  return {
    checked: migration.migrationsPath,
    unchecked: [...new Set(found.flat())].filter((folder) => !checked.has(folder)).toSorted(),
  };
}

/** The folders of Drizzle in the checkouts at `dirs` that Branchkit does not check. */
export async function uncheckedDrizzle({ migration }: Pick<CliContext, "migration">, dirs: readonly string[]): Promise<string[]> {
  const found = await Promise.all(dirs.map((dir) => foldersIn(dir, [findDrizzleMigrationsPath])));

  return [...new Set(found.flat())].filter((folder) => migration.type === "none" || folder !== migration.migrationsPath).toSorted();
}
