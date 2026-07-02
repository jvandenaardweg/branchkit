/**
 * Pure inspection of a user-picked repository directory (first-run setup).
 * The fs probe is injected so tests never touch the real filesystem.
 */
import { existsSync } from "node:fs";
import { basename, join } from "node:path";
import type { RepoDirPick } from "../shared/domain";

export type PathExists = (path: string) => boolean;

export function inspectRepoDir(dir: string, exists: PathExists = existsSync): RepoDirPick {
  return {
    path: dir,
    defaultName: basename(dir),
    // `.git` is a directory in a normal checkout and a file in a linked worktree — both count.
    isGitRepo: exists(join(dir, ".git")),
    hasPrismaMigrations: exists(join(dir, "prisma", "migrations")),
  };
}
