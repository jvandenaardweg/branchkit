import { execFileSync } from "node:child_process";
import { cpSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { type DbWithMeta, SEVERAL_REPOS } from "@branchkit/core/worktree-link";
import { defaultNamingForBase } from "@branchkit/core/worktree-naming";
import { afterEach, beforeEach, expect, it } from "vitest";

import { judgeBranchDbs, leftOverDbs } from "./left-over";
import { worktreeLinkAt } from "./worktree-link";

const naming = defaultNamingForBase("shop_development");
let dir: string;
let repo: string;

const git = (cwd: string, ...args: string[]): string => execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8" });

/** The database of a new worktree of `from`, as it is linked to it. */
async function worktreeDb(from: string, branch: string): Promise<DbWithMeta> {
  const path = join(dir, branch);

  git(from, "worktree", "add", "-q", "-b", branch, path);

  return { meta: (await worktreeLinkAt(path, [], `shop_dev_${branch}`)) ?? {}, name: `shop_dev_${branch}` };
}

beforeEach(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), "bk-left-over-")));
  repo = join(dir, "repo");
  execFileSync("git", ["init", "-q", "-b", "main", repo]);
  git(repo, "-c", "user.email=t@t", "-c", "user.name=t", "commit", "-q", "--allow-empty", "-m", "init");
});

afterEach(() => {
  rmSync(dir, { force: true, recursive: true });
});

it("tells a database whose worktree is gone from another clone's, and leaves out the ones in use here", async () => {
  const clone = join(dir, "clone");

  git(dir, "clone", "-q", repo, clone);

  const [live, gone, pinned, theirs] = [
    await worktreeDb(repo, "live"),
    await worktreeDb(repo, "gone"),
    await worktreeDb(repo, "pinned"),
    await worktreeDb(clone, "theirs"),
  ];

  pinned.meta.protectedAt = "2026-12-01T00:00:00.000Z";
  git(repo, "worktree", "remove", join(dir, "gone"));
  git(repo, "worktree", "remove", join(dir, "pinned"));
  // A shadow without its parent, and one that goes with it.
  const shadows: DbWithMeta[] = ["dropped", "gone"].map((of) => ({ meta: { shadowOf: `shop_dev_${of}` }, name: `shop_dev_${of}_shadow` }));

  const found = await leftOverDbs(repo, naming, [live, gone, pinned, theirs, ...shadows], (path) => path.replace(dir, "~"));

  expect(Object.fromEntries(found)).toEqual({
    shop_dev_dropped_shadow: null,
    shop_dev_gone: null,
    shop_dev_pinned: null,
    shop_dev_theirs: { message: "made for a worktree of another clone: ~/theirs", reason: "clone" },
  });
});

it("keeps what the folder of a worktree says, though git has no record of it here any more", async () => {
  const moved = await worktreeDb(repo, "moved");
  const copy = join(dir, "copy");

  cpSync(repo, copy, { recursive: true });
  // `repair` says on stderr what it did.
  execFileSync("git", ["-C", copy, "worktree", "repair", join(dir, "moved")], { stdio: "ignore" });
  rmSync(join(repo, ".git", "worktrees", "moved"), { recursive: true });
  const [cut, reused, emptied] = [await worktreeDb(repo, "cut"), await worktreeDb(repo, "reused"), await worktreeDb(repo, "emptied")];

  rmSync(join(repo, ".git", "worktrees", "cut"), { recursive: true });
  git(repo, "worktree", "remove", join(dir, "reused"));
  git(repo, "worktree", "add", "-q", "-b", "other", join(dir, "reused"));
  git(repo, "worktree", "remove", join(dir, "emptied"));
  // Without what says where it was, or for which worktree it was made.
  const { worktreePath: _, ...nowhere } = { ...emptied.meta };
  const { worktreeToken: __, ...unlinked } = { ...cut.meta };
  const dbs = [moved, cut, reused, emptied, { meta: nowhere, name: "shop_dev_nowhere" }, { meta: unlinked, name: "shop_dev_unlinked" }];

  const found = await leftOverDbs(repo, naming, dbs);

  const nothing = { message: "nothing records which worktree it was made for", reason: "unlinked" };

  expect(Object.fromEntries(found)).toEqual({
    shop_dev_cut: { message: `git can't read what is in the folder of its worktree: ${join(dir, "cut")}`, reason: "unreadable" },
    shop_dev_emptied: null,
    shop_dev_moved: { message: `made for a worktree of another clone: ${join(dir, "moved")}`, reason: "clone" },
    shop_dev_nowhere: nothing,
    shop_dev_reused: null,
    shop_dev_unlinked: nothing,
  });
});

it("asks git nothing about the folder of another clone's database, nor of one that is in use here", async () => {
  const live = await worktreeDb(repo, "live");
  const foreign = await worktreeDb(repo, "foreign");

  rmSync(join(repo, ".git", "worktrees", "foreign"), { recursive: true });
  foreign.meta.worktreeRepo = SEVERAL_REPOS;

  const { orphans, skipped } = await judgeBranchDbs(repo, naming, [live, foreign], new Set());

  expect(orphans).toEqual([]);
  expect(skipped).toEqual([{ db: expect.objectContaining(foreign), detail: null, reason: "clone" }]);
});

it("does not take one for left over that somebody has open", async () => {
  const gone = await worktreeDb(repo, "gone");

  git(repo, "worktree", "remove", join(dir, "gone"));

  expect(await judgeBranchDbs(repo, naming, [gone], new Set(["shop_dev_gone"]))).toMatchObject({
    orphans: [],
    skipped: [{ reason: "in-use" }],
  });

  expect(await judgeBranchDbs(repo, naming, [gone], new Set(["shop_dev_other"]))).toMatchObject({ orphans: [gone], skipped: [] });
});

it("calls nothing left over when git can't list the worktrees", async () => {
  const found = await leftOverDbs(join(dir, "nowhere"), naming, [{ meta: {}, name: "shop_dev_a" }]);

  expect(found.get("shop_dev_a")).toMatchObject({ reason: "unknown" });
});
