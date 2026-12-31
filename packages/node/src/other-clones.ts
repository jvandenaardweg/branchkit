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
import { gitDirIn } from "./worktree-records";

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
  const others = [...new Set(clones.map(gitDirIn))].filter((clone) => clone !== here && existsSync(clone));
  const uses = await Promise.all(others.map((clone) => checkoutIn(clone, db, dbs, naming).catch(() => "unsure" as const)));

  return uses.find((use) => use !== null && use !== "unsure") ?? uses.find((use) => use !== null) ?? null;
}

async function checkoutIn(
  clone: string,
  { meta, name }: DbWithMeta,
  dbs: readonly DbWithMeta[],
  naming: NamingConfig
): Promise<OtherUse | null> {
  const { holders, links, worktrees } = await listHolders(clone, naming, Promise.resolve(dbs));
  // One that went on with another branch gets the database back with this one.
  const holder = holders.get(name) ?? worktrees.find(({ token }) => token !== null && token === meta.worktreeToken);

  if (holder !== undefined) {
    return { branch: holder.branch, path: holder.path };
  }

  // Its primary checkout can be on another branch now too.
  const branch = branchOfPrimary(name, meta, links.localBranches);

  return branch === undefined ? null : { branch, path: worktrees[0].path };
}
