import { execFileSync } from "node:child_process";
import {
  chmodSync,
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { DbWithMeta } from "@branchkit/core/worktree-link";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { readWorktreeIdentity, recordBranchDb, worktreeLinkAt } from "./worktree-link";
import { listWorktreeRecords, seenFromClone, worktreeStillAt } from "./worktree-records";

let dir: string;
let repo: string;

const git = (cwd: string, ...args: string[]): string => execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8" }).trim();

function makeRepo(path: string): void {
  execFileSync("git", ["init", "-q", "-b", "main", path]);
  git(path, "-c", "user.email=t@t", "-c", "user.name=t", "commit", "-q", "--allow-empty", "-m", "init");
}

/** A linked worktree with a token, which it returns. */
async function addWorktree(from: string, name: string): Promise<{ path: string; token: string }> {
  const path = join(dir, name);

  git(from, "worktree", "add", "-q", "-b", name, path);

  return { path, token: (await worktreeLinkAt(path, [], "app_dev_feat"))?.worktreeToken ?? "" };
}

beforeEach(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), "bk-records-")));
  repo = join(dir, "repo");
  makeRepo(repo);
});

afterEach(() => {
  rmSync(dir, { force: true, recursive: true });
});

describe("listWorktreeRecords", () => {
  it("has every worktree with its token, also when its folder was deleted, moved by hand or is locked away", async () => {
    const [there, deleted, moved, locked] = [
      await addWorktree(repo, "there"),
      await addWorktree(repo, "deleted"),
      await addWorktree(repo, "moved"),
      await addWorktree(repo, "locked"),
    ];

    rmSync(deleted.path, { recursive: true });
    renameSync(moved.path, join(dir, "elsewhere"));
    git(repo, "worktree", "lock", locked.path);
    rmSync(locked.path, { recursive: true });

    const { repo: id, worktrees: records } = await listWorktreeRecords(repo);

    expect(id).toMatch(/^repo_[a-z2-7]{12}@.+\/repo\/\.git$/);
    expect(records[0]).toEqual({ branch: "main", folder: "there", isMain: true, path: repo, token: null });

    expect(Object.fromEntries(records.slice(1).map(({ branch, folder, token }) => [branch, [folder, token]]))).toEqual({
      deleted: ["gone", deleted.token],
      locked: ["absent", locked.token],
      moved: ["gone", moved.token],
      there: ["there", there.token],
    });

    // Pruning is what makes git forget one.
    git(repo, "worktree", "prune");
    expect((await listWorktreeRecords(repo)).worktrees.map(({ branch }) => branch).toSorted()).toEqual(["locked", "main", "there"]);
  });

  it("has one that git does not list at the path its record names, so its database is kept", async () => {
    const { token } = await addWorktree(repo, "feature");

    rmSync(join(repo, ".git", "worktrees", "feature", "gitdir"));

    const { worktrees } = await listWorktreeRecords(repo);

    expect(worktrees.find((worktree) => worktree.token === token)).toMatchObject({ folder: "gone", isMain: false });
  });

  it("gives a worktree in the middle of a rebase the branch it returns to", async () => {
    const { path } = await addWorktree(repo, "feature");

    git(path, "switch", "-q", "--detach");
    mkdirSync(join(repo, ".git", "worktrees", "feature", "rebase-merge"));
    writeFileSync(join(repo, ".git", "worktrees", "feature", "rebase-merge", "head-name"), "refs/heads/feature\n");

    expect((await listWorktreeRecords(repo)).worktrees[1]).toMatchObject({ branch: "feature", folder: "there" });

    // What git writes for a rebase that did not start on a branch.
    writeFileSync(join(repo, ".git", "worktrees", "feature", "rebase-merge", "head-name"), "detached HEAD\n");
    expect((await listWorktreeRecords(repo)).worktrees[1]).toMatchObject({ branch: null, folder: "there" });
  });

  it("has only the primary checkout in a clone that never had a worktree", async () => {
    expect(await listWorktreeRecords(repo)).toEqual({
      repo: null,
      worktrees: [{ branch: "main", folder: "there", isMain: true, path: repo, token: null }],
    });
  });

  it("has the primary checkout with the id of a branch that has a database of its own there", async () => {
    git(repo, "switch", "-q", "-c", "feature");
    await recordBranchDb(repo, "feature", [], "app_dev_feature");
    const { token } = await readWorktreeIdentity(repo);

    expect((await listWorktreeRecords(repo)).worktrees).toEqual([{ branch: "feature", folder: "there", isMain: true, path: repo, token }]);
  });

  it("follows a record with a relative path", async () => {
    const { path, token } = await addWorktree(repo, "feature");

    writeFileSync(join(repo, ".git", "worktrees", "feature", "gitdir"), "../../../../feature/.git\n");

    expect((await listWorktreeRecords(repo)).worktrees[1]).toEqual({ branch: "feature", folder: "there", isMain: false, path, token });
  });

  it("has a worktree both under the path git lists and the one in its record, when a link makes them differ", async () => {
    const { path, token } = await addWorktree(repo, "feature");

    symlinkSync(path, join(dir, "link"));
    writeFileSync(join(repo, ".git", "worktrees", "feature", "gitdir"), "../../../../link/.git\n");

    expect((await listWorktreeRecords(repo)).worktrees.slice(1)).toEqual([
      { branch: "feature", folder: "there", isMain: false, path, token: null },
      { branch: null, folder: "gone", isMain: false, path: join(dir, "link"), token },
    ]);
  });

  it("works for a bare repository", async () => {
    const bare = join(dir, "bare.git");

    execFileSync("git", ["clone", "-q", "--bare", repo, bare]);
    const { token } = await addWorktree(bare, "feature");

    const { worktrees: records } = await listWorktreeRecords(bare);

    expect(records.map(({ branch, isMain, token: own }) => [branch, isMain, own])).toEqual([
      [null, true, null],
      ["feature", false, token],
    ]);
  });

  it("throws instead of leaving a worktree out", async () => {
    await expect(listWorktreeRecords(dir)).rejects.toThrow("not a git repository");
    await addWorktree(repo, "feature");
    const tokenFile = join(repo, ".git", "worktrees", "feature", "branchkit-id");

    chmodSync(tokenFile, 0o000);
    await expect(listWorktreeRecords(repo)).rejects.toThrow("EACCES");
    // Something else than a token in the file is none.
    chmodSync(tokenFile, 0o600);
    writeFileSync(tokenFile, "x\n");
    expect((await listWorktreeRecords(repo)).worktrees[1]).toMatchObject({ branch: "feature", token: null });
  });
});

describe("the id of a copied repository", () => {
  it("is another one, although the file with it was copied too", async () => {
    await addWorktree(repo, "feature");
    const copy = join(dir, "copy");

    cpSync(repo, copy, { recursive: true });

    const [original, copied] = await Promise.all([listWorktreeRecords(repo), listWorktreeRecords(copy)]);

    expect(readFileSync(join(copy, ".git", "branchkit-repo-id"), "utf8")).toBe(
      readFileSync(join(repo, ".git", "branchkit-repo-id"), "utf8")
    );

    expect(copied.repo).not.toBe(original.repo);
  });
});

describe("worktreeStillAt", () => {
  it("finds the worktree that a copied repository still has there, and no other one", async () => {
    const { path, token } = await addWorktree(repo, "feature");

    mkdirSync(join(repo, "leftover"));

    expect(await worktreeStillAt(path, token)).toBe("clone");
    expect(await worktreeStillAt(path, "wt_bbbbbbbbbbbb")).toBeNull();
    // A leftover folder inside a checkout: git would answer for the checkout around it.
    expect(await worktreeStillAt(join(repo, "leftover"), token)).toBeNull();
    expect(await worktreeStillAt(join(dir, "nowhere"), token)).toBeNull();
  });

  it("says so when git can't read what is there", async () => {
    const path = join(dir, "cut-off");

    mkdirSync(path);
    writeFileSync(join(path, ".git"), `gitdir: ${join(dir, "deleted-repo", ".git", "worktrees", "x")}\n`);

    expect(await worktreeStillAt(path, "wt_aaaaaaaaaaaa")).toBe("unreadable");
  });
});

describe("seenFromClone", () => {
  /** Whether the database of the worktree at `path` is seen as one that a deleted branch left. */
  const isDeleted = async (path: string): Promise<boolean> => (await seenFromClone([await linked(path)], repo))[0].branchDeleted === true;
  const metas = new Map<string, DbWithMeta>();

  async function linked(path: string): Promise<DbWithMeta> {
    const known = metas.get(path) ?? { meta: (await worktreeLinkAt(path, [], "app_dev_feat")) ?? {}, name: "app_dev_feat" };

    metas.set(path, known);

    return known;
  }

  it("knows that a branch was deleted, and not only renamed or without commits", async () => {
    const { path } = await addWorktree(repo, "feat");

    expect(await isDeleted(path)).toBe(false);
    git(path, "branch", "-m", "login");
    expect(await isDeleted(path)).toBe(false);
    git(path, "switch", "-q", "--detach");
    git(repo, "branch", "-q", "-D", "login");
    expect(await isDeleted(path)).toBe(true);
    git(repo, "branch", "feat");
    expect(await isDeleted(path)).toBe(false);

    const unborn = await addWorktree(repo, "unborn");

    git(unborn.path, "switch", "-q", "--orphan", "empty");
    metas.delete(unborn.path);
    expect((await linked(unborn.path)).meta).toMatchObject({ worktreeBranch: "empty", worktreeBranchId: expect.any(String) });
    expect(await isDeleted(unborn.path)).toBe(false);
  });

  it("does not say so when the config can't be read, the id is from another place, or nothing is a repository", async () => {
    const { path } = await addWorktree(repo, "feat");
    const db = await linked(path);

    git(path, "switch", "-q", "--detach");
    git(repo, "branch", "-q", "-D", "feat");
    const elsewhere = { ...db, meta: { ...db.meta, worktreeBranchId: "br_aaaaaaaaaaaa@/gone/.git" } };
    const unmarked = { branchDeleted: false, madeElsewhere: false, usedElsewhere: false };

    expect(await seenFromClone([elsewhere], repo)).toEqual([{ ...elsewhere, ...unmarked, madeElsewhere: true }]);
    expect(await seenFromClone([db], dir)).toEqual([{ ...db, ...unmarked }]);
    writeFileSync(join(repo, ".git", "config"), "[branch\n");
    expect(await seenFromClone([db], repo)).toEqual([{ ...db, ...unmarked }]);
  });
});
