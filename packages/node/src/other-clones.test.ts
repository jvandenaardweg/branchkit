import { execFileSync } from "node:child_process";
import { mkdtempSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { NoneAdapter } from "@branchkit/core/adapters/none";
import { listWorktreeDbsWithMeta } from "@branchkit/core/db-catalog";
import { FakePg } from "@branchkit/core/testing/fake-pg";
import type { WorktreeOpsContext } from "@branchkit/core/worktree-ops";
import { afterEach, beforeEach, expect, it } from "vitest";

import { settleCheckout } from "./checkout";
import { findOtherUse } from "./other-clones";
import { recordBranchDb, worktreeLinkAt } from "./worktree-link";

const DB = "app_dev_feat";

let dir: string;
let ours: string;
let theirs: string;
let pg: FakePg;
let ctx: WorktreeOpsContext;

const git = (cwd: string, ...args: string[]): string => execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8" });

beforeEach(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), "bk-clones-")));
  ours = join(dir, "ours");
  theirs = join(dir, "theirs");
  execFileSync("git", ["init", "-q", "-b", "main", ours]);
  git(ours, "-c", "user.email=t@t", "-c", "user.name=t", "commit", "-q", "--allow-empty", "-m", "init");
  git(dir, "clone", "-q", ours, theirs);
  pg = new FakePg();

  ctx = {
    connector: pg,
    migrations: new NoneAdapter(),
    naming: { backupInfix: "_bak_", baseDbName: "app_development", devDbPrefix: "app_dev_", snapshotDbName: "app_snapshot" },
    onEvent: () => undefined,
    tools: pg,
  };
});

afterEach(() => {
  rmSync(dir, { force: true, recursive: true });
});

const otherUse = async (from: string, dbName: string) =>
  findOtherUse(from, ctx.naming, await listWorktreeDbsWithMeta(pg, ctx.naming), dbName);

/** The worktree of `clone` on the branch feat. */
const feat = (clone: string): string => `${clone}-feat`;

const addFeat = (clone: string, isNew = true): string =>
  git(clone, "worktree", "add", "-q", ...(isNew ? ["-b", "feat", feat(clone)] : [feat(clone), "feat"]));

/** Theirs made the database, ours went on with it when their worktree was gone, and that is there again. */
async function shared(): Promise<void> {
  addFeat(theirs);
  pg.dbs.add(DB);
  pg.comments.set(DB, { clonedFrom: "app_snapshot", ...(await worktreeLinkAt(feat(theirs), [], DB)) });
  git(theirs, "worktree", "remove", feat(theirs));
  addFeat(ours);
  await settleCheckout(ctx, feat(ours));
  addFeat(theirs, false);
}

it("finds the worktree of another clone, whichever of the two used it last", async () => {
  await shared();
  const [here, there] = [ours, theirs].map((clone) => ({ branch: "feat", path: feat(clone) }));

  for (const last of [ours, theirs]) {
    await settleCheckout(ctx, feat(last));
    expect(await otherUse(ours, DB)).toEqual(there);
    expect(await otherUse(feat(theirs), DB)).toEqual(here);
  }
});

it("finds none when that clone has no worktree on it, or is gone, and none for a database that is not there", async () => {
  await shared();
  git(theirs, "worktree", "remove", feat(theirs));
  expect(await otherUse(ours, DB)).toBeNull();
  addFeat(theirs, false);
  expect(await otherUse(ours, DB)).not.toBeNull();
  renameSync(theirs, `${theirs}-gone`);
  expect(await otherUse(ours, DB)).toBeNull();
  expect(await otherUse(ours, "app_dev_x")).toBeNull();
});

it("finds the branch of its primary checkout, also while that is on another one", async () => {
  git(theirs, "switch", "-q", "-c", "feat");
  await recordBranchDb(theirs, "feat", [], DB);
  pg.dbs.add(DB);
  pg.comments.set(DB, { clonedFrom: "app_snapshot", ...(await worktreeLinkAt(theirs, [], DB)) });
  expect(await otherUse(ours, DB)).toEqual({ branch: "feat", path: theirs });
  git(theirs, "switch", "-q", "main");
  expect(await otherUse(ours, DB)).toEqual({ branch: "feat", path: theirs });
});

it("finds the worktree that it was made in, also while that is on another branch or on none", async () => {
  await shared();
  await settleCheckout(ctx, feat(theirs));
  // As `rm` does before it asks.
  await settleCheckout(ctx, feat(ours));

  for (const [branch, ...argv] of [
    ["other", "-c", "other"],
    [null, "--detach"],
  ] as const) {
    git(feat(theirs), "switch", "-q", ...argv);
    expect(await otherUse(ours, DB)).toEqual({ branch, path: feat(theirs) });
  }
});

it("is not sure when nothing says which clones used it, or git can't read one of them", async () => {
  await shared();
  writeFileSync(join(theirs, ".git", "HEAD"), "");
  expect(await otherUse(ours, DB)).toBe("unsure");
  const { worktreeClones: _, ...older } = pg.comments.get(DB) ?? {};

  pg.comments.set(DB, older);
  expect(await otherUse(ours, DB)).toBe("unsure");
});

it("is not sure of a worktree whose folder is missing, until git has no record of it", async () => {
  await shared();
  const move = (from: string, to: string) => renameSync(feat(theirs) + from, feat(theirs) + to);

  // By its branch, when no command ran there yet.
  move("", "-away");
  expect(await otherUse(ours, DB)).toBe("unsure");
  move("-away", "");
  await settleCheckout(ctx, feat(theirs));
  git(feat(theirs), "switch", "-q", "-c", "other");
  move("", "-away");
  expect(await otherUse(ours, DB)).toBe("unsure");
  git(theirs, "worktree", "prune");
  expect(await otherUse(ours, DB)).toBeNull();
});

it("finds a clone that was moved, once a command ran there", async () => {
  await shared();
  await settleCheckout(ctx, feat(theirs));
  renameSync(theirs, `${theirs}-2`);
  git(`${theirs}-2`, "worktree", "repair", feat(theirs));
  await settleCheckout(ctx, feat(theirs));
  expect(await otherUse(ours, DB)).toEqual({ branch: "feat", path: feat(theirs) });
});
