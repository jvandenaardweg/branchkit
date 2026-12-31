/**
 * Whether another clone of the repo still has a database, for who is about to drop it. Which databases a checkout may use is up to
 * `./checkout`: one that several clones have used can be used in each of them.
 */
import { existsSync } from "node:fs";
import { realpath } from "node:fs/promises";

import { branchOfPrimary } from "@branchkit/core/branch-id";
import { clonesOf, type DbWithMeta } from "@branchkit/core/worktree-link";
import type { NamingConfig } from "@branchkit/core/worktree-naming";

import { listHolders } from "./checkout";
import { readCommonDir } from "./git";
import { readLocalBranches } from "./worktree-link";
import { gitDirIn, listWorktreeRecords } from "./worktree-records";

/** The checkout in another clone that has a database. */
export interface OtherUse {
  branch: string | null;
  path: string;
}

/**
 * The checkout in another clone than the one at `repoDir` that still has the database `dbName` of `dbs`: `unsure` when nothing records
 * which clones used it, or git can't say what one of them has. Null when there is none, also when that clone was deleted.
 */
export async function findOtherUse(
  repoDir: string,
  naming: NamingConfig,
  dbs: readonly DbWithMeta[],
  dbName: string
): Promise<OtherUse | "unsure" | null> {
  const db = dbs.find(({ name }) => name === dbName);

  // Nothing is known of a database from before the clones were recorded, but that says nothing of another clone either.
  if (db?.meta.worktreeRepo === undefined) {
    return null;
  }

  const clones = clonesOf(db.meta);

  if (clones === null) {
    return "unsure";
  }

  const here = await realpath(await readCommonDir(repoDir));
  const others = [...clones].filter(([repo]) => gitDirIn(repo) !== here && existsSync(gitDirIn(repo)));

  const uses = await Promise.all(
    others.map(([repo, token]) => checkoutIn(gitDirIn(repo), token, db, dbs, naming).catch(() => "unsure" as const))
  );

  return uses.find((use) => use !== null && use !== "unsure") ?? uses.find((use) => use !== null) ?? null;
}

/** `token`: of the worktree that last used it there. Throws when git can't say what the clone has. */
async function checkoutIn(
  clone: string,
  token: string | undefined,
  { meta, name }: DbWithMeta,
  dbs: readonly DbWithMeta[],
  naming: NamingConfig
): Promise<OtherUse | "unsure" | null> {
  const [{ holders }, { worktrees }, localBranches] = await Promise.all([
    listHolders(clone, naming, Promise.resolve(dbs)),
    // Also those whose folder is missing, as on a drive that is not there now: the listing leaves them out.
    listWorktreeRecords(clone),
    readLocalBranches(clone),
  ]);

  // One that went on with another branch gets the database back with this one.
  const holder = holders.get(name) ?? worktrees.find((worktree) => worktree.folder === "there" && worktree.token === token);

  if (holder !== undefined) {
    return { branch: holder.branch, path: holder.path };
  }

  // Its primary checkout can be on another branch now too.
  const branch = branchOfPrimary(name, meta, localBranches);

  if (branch !== undefined) {
    return { branch, path: worktrees[0].path };
  }

  const isMissing = worktrees.some(
    (worktree) => worktree.folder !== "there" && (worktree.token === token || worktree.branch === meta.worktreeBranch)
  );

  return isMissing ? "unsure" : null;
}
