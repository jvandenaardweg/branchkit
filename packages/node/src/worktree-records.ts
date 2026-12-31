/**
 * The git side of deciding which databases may be dropped (`@branchkit/core/orphans`): every worktree git has a
 * record of, also one whose folder is gone. Unlike the listings in `./worktree-link`, which leave out what they
 * can't read, these throw or say so: a worktree that is missing here would lose its database.
 */
import { existsSync } from "node:fs";
import { lstat, readdir, readFile, realpath } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";

import { branchOfPrimary, carriersOf, isOfPrimary } from "@branchkit/core/branch-id";
import type { DbMeta } from "@branchkit/core/db-meta";
import type { WorktreeRecord } from "@branchkit/core/orphans";
import { type DbWithMeta, isWorktreeToken, type SeenDb, SEVERAL_REPOS, WORKTREE_TOKEN_FILE } from "@branchkit/core/worktree-link";

import { readCommonDir, readPorcelainWorktrees } from "./git";
import { linkContextAt, readBranches, readRepoId, readWorktreeIdentity, rebasingBranch } from "./worktree-link";

/** `value`, or null when what it reads does not exist. Any other failure is one. */
async function unlessAbsent<T>(value: Promise<T>): Promise<T | null> {
  try {
    return await value;
  } catch (error) {
    if (["ENOENT", "ENOTDIR"].includes(String((error as NodeJS.ErrnoException).code))) {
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
  const listed = await readPorcelainWorktrees(repoDir);
  const main = await readWorktreeIdentity(listed[0].path);
  const adminRoot = join(main.commonDir, "worktrees");
  const entries = (await unlessAbsent(readdir(adminRoot))) ?? [];
  const admins = await Promise.all(entries.map((entry) => readAdminDir(join(adminRoot, entry))));

  const records = listed.map(({ branch, path, prunable }, index): WorktreeRecord => {
    const isMain = index === 0;
    const admin = isMain ? main : (admins.find((candidate) => candidate.path === path) ?? { branch: null, token: null });
    const there = isMain || (!prunable && existsSync(join(path, ".git")));
    const missing = prunable ? "gone" : "absent";

    return {
      branch: branch ?? admin.branch,
      folder: there ? "there" : missing,
      isMain,
      path,
      token: admin.token,
    };
  });

  // One git does not list under that path still holds its database.
  const unlisted = admins.filter((admin) => !listed.some((record) => record.path === admin.path));
  const worktrees = [...records, ...unlisted.map((admin): WorktreeRecord => ({ ...admin, folder: "gone", isMain: false }))];

  return { repo: await readRepoId(main.commonDir), worktrees };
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

const UNMARKED = { branchDeleted: false, madeElsewhere: false, usedElsewhere: false };

/** The git dir in an id of a clone or a branch, `<id>@<shared git dir>`. */
export const gitDirIn = (id: string): string => id.slice(id.indexOf("@") + 1);

/** The git folder of the clone that a database is recorded to be of; null when that is none or several. */
export const cloneOf = ({ meta: { worktreeRepo } }: DbWithMeta): string | null =>
  worktreeRepo === undefined || worktreeRepo === SEVERAL_REPOS ? null : gitDirIn(worktreeRepo);

/**
 * `dbs`, as the clone at `repoDir` has to see them:
 *
 * - with a mark on each that another clone or project still uses: the worktree it is linked to is there, or its branch has it in
 *   the primary checkout. Without one when that clone was deleted or moved, or can't be read: then it can be taken over;
 * - with a mark on each whose branch was deleted: git took its id out of the config, and no branch has the name. One that is made
 *   again with that name goes on with it. Without one when the id is from another place;
 * - with a mark on each that was made for a branch of another clone: only a branch with the same name goes on with that;
 * - with the id its branch has here, when that was recorded before the clone was moved: an id has the place of the clone in it.
 *
 * As they are when git can't say.
 */
export async function seenFromClone<D extends DbWithMeta>(dbs: readonly D[], repoDir: string): Promise<Array<D & SeenDb>> {
  let branches: Awaited<ReturnType<typeof readBranches>>;
  let here: string;

  try {
    [branches, here] = await Promise.all([readBranches(repoDir), readCommonDir(repoDir).then((commonDir) => realpath(commonDir))]);
  } catch {
    return dbs.map((db) => ({ ...db, ...UNMARKED }));
  }

  // The records also have a branch without commits, which git does not list.
  const { localBranches, records } = branches;

  const otherClone = (db: D): string | null => {
    const clone = cloneOf(db);

    return clone === here ? null : clone;
  };

  const clones = [...new Set(dbs.map(otherClone))].filter((clone) => clone !== null);
  const contexts = new Map(await Promise.all(clones.map(async (clone) => [clone, await linkContextAt(clone)] as const)));

  const isDeleted = ({ worktreeBranch: branch, worktreeBranchId: id }: DbMeta): boolean =>
    branch !== undefined && id !== undefined && gitDirIn(id) === here && !localBranches.has(branch) && carriersOf(id, records).length === 0;

  return dbs.map((db) => {
    const { meta, name } = db;
    const { worktreeBranchId: id, worktreeToken: token } = meta;
    const there = contexts.get(otherClone(db) ?? "");

    const isUsed =
      there !== undefined &&
      ((token !== undefined && there.liveWorktrees.has(token)) ||
        (isOfPrimary(meta) && branchOfPrimary(name, meta, there.localBranches) !== undefined));

    if (isUsed) {
      return { ...db, ...UNMARKED, usedElsewhere: true };
    }

    if (isDeleted(meta)) {
      return { ...db, ...UNMARKED, branchDeleted: true };
    }

    const movedId = id === undefined || existsSync(gitDirIn(id)) ? null : `${id.split("@")[0]}@${here}`;
    const isOurs = movedId !== null && carriersOf(movedId, localBranches).length > 0;

    const madeElsewhere = id !== undefined && gitDirIn(id) !== here && !isOurs;

    return { ...db, ...UNMARKED, madeElsewhere, meta: isOurs ? { ...meta, worktreeBranchId: movedId } : meta };
  });
}
