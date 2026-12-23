/**
 * The git side of deciding which databases may be dropped (`@branchkit/core/orphans`): every worktree git has a
 * record of, also one whose folder is gone. Unlike the listings in `./worktree-link`, which leave out what they
 * can't read, these throw or say so: a worktree that is missing here would lose its database.
 */
import { existsSync } from "node:fs";
import { lstat, readdir, readFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";

import type { WorktreeRecord } from "@branchkit/core/orphans";
import { isWorktreeToken, WORKTREE_TOKEN_FILE } from "@branchkit/core/worktree-link";

import { gitCommonDir, readPorcelainWorktrees } from "./git";
import { readRepoId, readWorktreeIdentity, rebasingBranch } from "./worktree-link";

/** `value`, or null when what it reads does not exist. Any other failure is one. */
async function unlessAbsent<T>(value: Promise<T>): Promise<T | null> {
  try {
    return await value;
  } catch (error) {
    if (["ENOENT", "ENOTDIR"].includes((error as NodeJS.ErrnoException).code ?? "")) {
      return null;
    }
    throw error;
  }
}

/** What a worktree's git admin dir (`<common>/worktrees/<id>`) says about it. */
async function readAdminDir(adminDir: string): Promise<{ branch: string | null; path: string; token: string | null }> {
  const [gitdir, token] = await Promise.all([
    unlessAbsent(readFile(join(adminDir, "gitdir"), "utf8")),
    unlessAbsent(readFile(join(adminDir, WORKTREE_TOKEN_FILE), "utf8")),
  ]);
  const pointer = gitdir?.trim() ?? "";
  return {
    branch: await rebasingBranch(adminDir),
    path: pointer === "" ? adminDir : dirname(resolve(adminDir, pointer)),
    token: token !== null && isWorktreeToken(token.trim()) ? token.trim() : null,
  };
}

/**
 * Every worktree the clone at `repoDir` has a record of, the primary checkout first, and the clone's id. Throws
 * when a record can't be read. An id that can't be is null: then no database is this clone's.
 */
export async function listWorktreeRecords(repoDir: string): Promise<{ repo: string | null; worktrees: WorktreeRecord[] }> {
  const [listed, commonDir] = await Promise.all([readPorcelainWorktrees(repoDir), gitCommonDir(repoDir)]);
  if (listed.length === 0 || commonDir === null) {
    throw new Error(`git lists no worktrees for ${repoDir}, not even the primary checkout`);
  }
  const adminRoot = join(commonDir, "worktrees");
  const entries = (await unlessAbsent(readdir(adminRoot))) ?? [];
  const admins = await Promise.all(entries.map((entry) => readAdminDir(join(adminRoot, entry))));
  const main = await readWorktreeIdentity(listed[0].path);
  const records = listed.map(({ branch, path, prunable }, index): WorktreeRecord => {
    const isMain = index === 0;
    const admin = isMain ? main : (admins.find((candidate) => candidate.path === path) ?? { branch: null, token: null });
    const there = isMain || (!prunable && existsSync(join(path, ".git")));
    return {
      branch: branch ?? admin.branch,
      folder: there ? "there" : prunable ? "gone" : "absent",
      isMain,
      path,
      token: admin.token,
    };
  });
  // One git does not list under that path still holds its database.
  const unlisted = admins.filter((admin) => !listed.some((record) => record.path === admin.path));
  const worktrees = [...records, ...unlisted.map((admin): WorktreeRecord => ({ ...admin, folder: "gone", isMain: false }))];
  return { repo: await readRepoId(commonDir), worktrees };
}

/**
 * Whether the worktree with `token` is still at `path`, though this clone has no record of it: `clone` when it is,
 * as in a copied repository, `unreadable` when something is there that git can't read, else null.
 */
export async function worktreeStillAt(path: string, token: string): Promise<"clone" | "unreadable" | null> {
  try {
    // Without a .git of its own the folder is a leftover, and git would answer for the repo around it.
    const present = (await unlessAbsent(lstat(join(path, ".git")))) !== null;
    return present && (await readWorktreeIdentity(path)).token === token ? "clone" : null;
  } catch {
    return "unreadable";
  }
}
