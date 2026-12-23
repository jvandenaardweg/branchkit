import { execFileSync } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { DbWithMeta } from "@branchkit/core/worktree-link";
import { defaultNamingForBase } from "@branchkit/core/worktree-naming";
import { afterEach, beforeEach, expect, it } from "vitest";

import { leftOverDbs } from "./left-over";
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

it("calls nothing left over when git can't list the worktrees", async () => {
  const found = await leftOverDbs(join(dir, "nowhere"), naming, [{ meta: {}, name: "shop_dev_a" }]);

  expect(found.get("shop_dev_a")).toMatchObject({ reason: "unknown" });
});
