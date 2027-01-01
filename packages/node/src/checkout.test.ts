import { execFileSync } from "node:child_process";
import { chmodSync, cpSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { NoneAdapter } from "@branchkit/core/adapters/none";
import { holdersOf } from "@branchkit/core/branch-id";
import { listWorktreeDbsWithMeta } from "@branchkit/core/db-catalog";
import type { DbMeta } from "@branchkit/core/db-meta";
import { FakePg } from "@branchkit/core/testing/fake-pg";
import type { NamingConfig } from "@branchkit/core/worktree-naming";
import type { WorktreeOpsContext } from "@branchkit/core/worktree-ops";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  type Checkout,
  findBranchDb,
  judgeCheckout,
  listedWorktreeDb,
  listHolders,
  readCheckout,
  refusalAt,
  settleCheckout,
  usedDb,
  worktreeDbAt,
  worktreeLinkState,
} from "./checkout";
import {
  ensureWorktreeToken,
  forgetBaseChoice,
  forgetBranchDb,
  linkContextAt,
  listLocalBranches,
  listWorktreesWithTokens,
  readWorktreeIdentity,
  recordBaseChoice,
  recordBranchDb,
  worktreeLinkAt,
} from "./worktree-link";

const NAMING: NamingConfig = {
  backupInfix: "_bak_",
  baseDbName: "app_development",
  devDbPrefix: "app_dev_",
  snapshotDbName: "app_snapshot",
};

let dir: string;
let repo: string;
let pg: FakePg;
let ctx: WorktreeOpsContext;

function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8" }).trim();
}

/** A linked worktree of `repo`, on a new branch unless `args` say otherwise. */
function worktree(name: string, ...args: string[]): string {
  const path = join(dir, name);

  git(repo, "worktree", "add", "-q", path, ...(args.length > 0 ? args : ["-b", name]));

  return path;
}

/** A database on the server that Branchkit made, with this provenance; without any it is something else's. */
function database(name: string, meta?: DbMeta): void {
  pg.dbs.add(name);
  pg.comments.set(name, meta === undefined ? {} : { clonedFrom: "app_snapshot", ...meta });
}

/** What `new` leaves behind in the checkout at `path`. */
async function give(path: string, name: string): Promise<void> {
  database(name, (await worktreeLinkAt(path, [], name)) ?? {});
}

/** What a command that only looks says of it, without the identity. */
async function judged(path: string): Promise<Omit<Checkout, "identity">> {
  const { identity: _, ...checkout } = await readCheckout(ctx, path);

  return checkout;
}

/** The same of a command that acts on it, which is the same. */
async function settled(path: string): Promise<Omit<Checkout, "identity">> {
  const { identity: _, ...checkout } = await settleCheckout(ctx, path);

  expect(await judged(path)).toEqual(checkout);

  return checkout;
}

const config = (): string => readFileSync(join(repo, ".git", "config"), "utf8");

beforeEach(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), "bk-checkout-")));
  repo = join(dir, "repo");
  execFileSync("git", ["init", "-q", "-b", "main", repo]);
  git(repo, "-c", "user.email=t@t", "-c", "user.name=t", "commit", "-q", "--allow-empty", "-m", "init");
  pg = new FakePg();
  ctx = { connector: pg, migrations: new NoneAdapter(), naming: NAMING, onEvent: () => undefined, tools: pg };
});

afterEach(() => {
  rmSync(dir, { force: true, recursive: true });
});

describe("a linked worktree", () => {
  it("is undecided until it has a database or chose the base, and with a database its choice counts no more", async () => {
    const wt = worktree("feat");

    expect(await settled(wt)).toEqual({ dbName: "app_dev_feat", state: "undecided" });
    await recordBaseChoice(wt);
    expect(await settled(wt)).toEqual({ dbName: "app_dev_feat", state: "base" });
    await give(wt, "app_dev_feat");
    expect(await settled(wt)).toEqual({ dbName: "app_dev_feat", renamedFrom: null, state: "own" });
    pg.dbs.clear();
    await forgetBaseChoice(wt);
    await forgetBaseChoice(wt);
    expect(await settled(wt)).toEqual({ dbName: "app_dev_feat", state: "undecided" });
  });

  it("keeps its database after a rename, and has none after a switch", async () => {
    const wt = worktree("feat");

    await give(wt, "app_dev_feat");
    git(wt, "branch", "-m", "login");
    expect(await judged(wt)).toEqual({ dbName: "app_dev_feat", renamedFrom: "feat", state: "own" });
    expect(await settleCheckout(ctx, wt)).toMatchObject({ dbName: "app_dev_feat", renamedFrom: "feat", state: "own" });
    expect(pg.comments.get("app_dev_feat")).toMatchObject({ worktreeBranch: "login" });
    expect(await settled(wt)).toEqual({ dbName: "app_dev_feat", renamedFrom: null, state: "own" });

    git(wt, "switch", "-q", "-c", "other");
    expect(await settled(wt)).toEqual({ dbName: "app_dev_other", state: "undecided" });
  });

  it("has none once the branch it was on is deleted, and says what that left", async () => {
    const wt = worktree("feat");

    await give(wt, "app_dev_feat");
    git(wt, "switch", "-q", "-c", "next");
    git(repo, "branch", "-q", "-D", "feat");
    const leftOver = [expect.objectContaining({ branchDeleted: true, name: "app_dev_feat" })];

    expect(await settled(wt)).toEqual({ dbName: "app_dev_next", leftOver, state: "undecided" });
    await recordBaseChoice(wt);
    expect(await settled(wt)).toEqual({ dbName: "app_dev_next", leftOver, state: "base" });
    // By its old name it can still be named, but it is not that of a branch that makes the same one.
    expect(await findBranchDb(ctx, repo, "feat")).toMatchObject({ dbName: "app_dev_feat", exists: true });
    git(repo, "branch", "feat!");
    expect(await findBranchDb(ctx, repo, "feat!")).toMatchObject({ dbName: "app_dev_feat", exists: false });
  });

  it("on no branch goes by its folder, and by the only database it has", async () => {
    const wt = worktree("grok-7", "--detach");

    expect(await settled(wt)).toEqual({ dbName: "app_dev_wt_grok_7", state: "undecided" });
    await give(wt, "app_dev_wt_grok_7");
    expect(await settled(wt)).toMatchObject({ dbName: "app_dev_wt_grok_7", state: "own" });
    // The database goes with the worktree to the branch that is made there, whatever the others are linked to.
    database("app_dev_a", { worktreeBranch: "a", worktreeToken: "wt_aaaaaaaaaaaa" });
    git(wt, "switch", "-q", "-c", "feat");
    expect(await settled(wt)).toMatchObject({ dbName: "app_dev_wt_grok_7", state: "own" });
    expect(config()).not.toContain("branchkitid");
  });

  it("is refused when it can't be told which database is meant", async () => {
    const wt = worktree("one");

    await give(wt, "app_dev_one");
    git(wt, "switch", "-q", "-c", "two");
    await give(wt, "app_dev_two");
    git(wt, "switch", "-q", "--detach");
    await expect(settleCheckout(ctx, wt)).rejects.toThrow("has several databases (app_dev_one, app_dev_two)");
    await expect(judged(wt)).rejects.toThrow("has several databases");
  });

  it("is refused the database of another worktree whose branch makes the same name", async () => {
    await give(worktree("a", "-b", "feat/x"), "app_dev_feat_x");
    const other = worktree("b", "-b", "feat-x");

    await expect(settleCheckout(ctx, other)).rejects.toThrow("it belongs to the worktree at");
    await expect(judged(other)).rejects.toThrow("it belongs to the worktree at");
  });

  it("is refused a database that Branchkit did not make, and writes nothing on it", async () => {
    const wt = worktree("test");

    database("app_dev_test");
    await expect(settleCheckout(ctx, wt)).rejects.toThrow('refusing to use "app_dev_test": nothing records that Branchkit made it');
    await expect(judged(wt)).rejects.toThrow("nothing records that Branchkit made it");
    expect(pg.comments.get("app_dev_test")).toEqual({});
    const detached = worktree("grok-7", "--detach");

    database("app_dev_wt_grok_7");
    const { identity } = await settleCheckout(ctx, detached);

    expect(await settled(detached)).toEqual({ dbName: `app_dev_${identity.token}`, state: "undecided" });
  });

  it("works on the base it chose, also when another worktree has the name its branch makes", async () => {
    const other = worktree("b", "-b", "feat-x");

    await recordBaseChoice(other);
    await give(worktree("a", "-b", "feat/x"), "app_dev_feat_x");
    const refusal = expect.objectContaining({ message: expect.stringContaining("it belongs to the worktree at") });

    expect(await settled(other)).toEqual({ dbName: null, refusal, state: "base" });
  });
});

describe("whether a checkout on the base could get a database of its own", () => {
  const refusal = async (path: string): Promise<string | undefined> => (await refusalAt(ctx, await readWorktreeIdentity(path)))?.message;

  it("is told without making anything, in a worktree and in the primary checkout", async () => {
    const wt = worktree("test");

    await recordBaseChoice(wt);
    git(repo, "switch", "-q", "-c", "staging");
    expect([await refusal(wt), await refusal(repo)]).toEqual([undefined, undefined]);

    database("app_dev_test");
    database("app_dev_staging");

    for (const [path, name] of [
      [wt, "app_dev_test"],
      [repo, "app_dev_staging"],
    ]) {
      expect(await refusal(path)).toContain(`refusing to use "${name}": nothing records that Branchkit made it`);
    }

    expect((await readWorktreeIdentity(repo)).worksOnBase).toBe(true);
  });
});

describe("in a repository that was moved, with a branch that was renamed before", () => {
  const move = (): void => {
    renameSync(repo, join(dir, "repo-2"));
    repo = join(dir, "repo-2");
  };

  it("keeps the database of the primary checkout, and records where it is now", async () => {
    git(repo, "switch", "-q", "-c", "aa");
    await recordBranchDb(repo, "aa", [], "app_dev_aa");
    await give(repo, "app_dev_aa");
    git(repo, "branch", "-m", "bb");
    move();
    expect(await judged(repo)).toEqual({ dbName: "app_dev_aa", renamedFrom: "aa", state: "own" });
    await settleCheckout(ctx, repo);
    expect(await settled(repo)).toEqual({ dbName: "app_dev_aa", renamedFrom: null, state: "own" });
    expect(pg.comments.get("app_dev_aa")).toMatchObject({ worktreeBranch: "bb", worktreePath: repo });
  });

  it("does not give it to another branch in the worktree", async () => {
    const wt = worktree("aa");

    await give(wt, "app_dev_aa");
    git(wt, "branch", "-m", "bb");
    move();
    git(repo, "worktree", "repair", wt);
    git(wt, "switch", "-q", "-c", "other");
    expect(await settled(wt)).toEqual({ dbName: "app_dev_other", state: "undecided" });
    git(wt, "switch", "-q", "bb");
    expect(await judged(wt)).toEqual({ dbName: "app_dev_aa", renamedFrom: "aa", state: "own" });
  });

  it("records the new place on one whose branch was not renamed", async () => {
    const wt = worktree("aa");

    await give(wt, "app_dev_aa");
    move();
    git(repo, "worktree", "repair", wt);
    expect(await settled(wt)).toEqual({ dbName: "app_dev_aa", renamedFrom: null, state: "own" });
    const { worktreeBranchId, worktreeRepo } = pg.comments.get("app_dev_aa") as DbMeta;

    expect([worktreeBranchId, worktreeRepo]).toEqual([expect.stringMatching(/repo-2\/\.git$/), expect.stringMatching(/repo-2\/\.git$/)]);
  });
});

it("knows the branch of each worktree in a repository with reftable, which keeps no branch in the HEAD file", async () => {
  repo = join(dir, "reftable");
  execFileSync("git", ["init", "-q", "-b", "main", "--ref-format=reftable", repo]);
  git(repo, "-c", "user.email=t@t", "-c", "user.name=t", "commit", "-q", "--allow-empty", "-m", "init");
  const wt = worktree("feat");

  await give(wt, "app_dev_feat");
  const branches = async () => [...(await linkContextAt(repo)).liveWorktrees.values()];

  expect(await branches()).toEqual(["feat"]);
  // Its database stays its own while it is on no branch, also for a new worktree on the one it had.
  git(wt, "switch", "-q", "--detach");
  expect(await branches()).toEqual([null]);
  const next = worktree("next", "feat");

  await expect(settleCheckout(ctx, next)).rejects.toThrow(`it belongs to the worktree at ${wt}`);
  // One whose own pointer to the repository is broken: nobody can say.
  writeFileSync(join(wt, ".git"), "gitdir: /nowhere\n");
  expect(await branches()).toEqual(expect.arrayContaining([null, "feat"]));
});

describe("run by git, in a hook of a worktree", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("goes by the folder and not by the worktree of the hook, which its own folder still gives", async () => {
    const [here, other] = [worktree("here"), worktree("other")];

    await give(here, "app_dev_here");
    await give(other, "app_dev_other");
    const gitDir = git(here, "rev-parse", "--absolute-git-dir");

    vi.stubEnv("GIT_DIR", gitDir);
    vi.stubEnv("GIT_INDEX_FILE", join(gitDir, "index"));
    vi.stubEnv("GIT_PREFIX", "sub/");
    expect(await settleCheckout(ctx, other)).toMatchObject({ dbName: "app_dev_other", identity: { branch: "other", path: other } });
    expect(await settleCheckout(ctx, repo)).toMatchObject({ identity: { branch: "main", path: repo }, state: "primary" });
    mkdirSync(join(here, "sub"));

    for (const folder of [here, join(here, "sub")]) {
      expect(await settleCheckout(ctx, folder)).toMatchObject({ dbName: "app_dev_here", identity: { branch: "here", path: here } });
    }
  });
});

describe("beside another clone of the repo", () => {
  /** A clone of its own, with a worktree on `feat` that has a database. */
  async function otherClone(): Promise<{ clone: string; theirs: string }> {
    const clone = join(dir, "clone");

    execFileSync("git", ["clone", "-q", repo, clone]);
    const theirs = join(dir, "theirs");

    git(clone, "worktree", "add", "-q", "-b", "feat", theirs);
    await give(theirs, "app_dev_feat");
    await settleCheckout(ctx, theirs);

    return { clone, theirs };
  }

  it("is refused the database of a worktree there, wherever that was moved to, and writes nothing on it", async () => {
    const { clone, theirs } = await otherClone();
    const before = { ...pg.comments.get("app_dev_feat") };
    const wt = worktree("feat");
    const refusal = `refusing to use "app_dev_feat": it belongs to ${theirs} (feat), in another clone or project`;

    await expect(settleCheckout(ctx, wt)).rejects.toThrow(refusal);
    await expect(judged(wt)).rejects.toThrow(refusal);
    await expect(worktreeDbAt(ctx, wt, "feat")).rejects.toThrow(refusal);
    await expect(worktreeDbAt(ctx, wt, "x", { override: "feat" })).rejects.toThrow(refusal);
    expect(await findBranchDb(ctx, repo, "feat")).toMatchObject({ branches: [], exists: false, path: null });
    const listed = await listWorktreesWithTokens(repo);

    expect(await listedWorktreeDb(pg, NAMING, listed, listed[1])).toBeNull();
    // Also while nothing here is linked yet.
    const unlinked = listed.map((linked) => ({ ...linked, token: null }));

    expect(await listedWorktreeDb(pg, NAMING, unlinked, unlinked[1])).toBeNull();
    git(clone, "worktree", "move", theirs, join(dir, "moved"));
    await expect(settleCheckout(ctx, wt)).rejects.toThrow("in another clone or project");
    expect(pg.comments.get("app_dev_feat")).toEqual(before);
    // Its own clone goes on with it.
    expect(await settled(join(dir, "moved"))).toMatchObject({ dbName: "app_dev_feat", state: "own" });
    await recordBaseChoice(wt);
    expect(await settled(wt)).toMatchObject({ dbName: null, state: "base" });
  });

  it("takes over what a clone that was deleted or moved left, or whose worktree is gone", async () => {
    const { clone, theirs } = await otherClone();
    const wt = worktree("feat");

    git(clone, "worktree", "remove", theirs);
    expect(await judged(wt)).toMatchObject({ dbName: "app_dev_feat", state: "own" });
    git(clone, "worktree", "add", "-q", theirs, "feat");
    database("app_dev_feat");
    await give(theirs, "app_dev_feat");
    await expect(judged(wt)).rejects.toThrow("in another clone or project");
    renameSync(clone, join(dir, "clone-2"));
    expect(await settled(wt)).toMatchObject({ dbName: "app_dev_feat", state: "own" });
  });

  it("is refused what a branch has in the primary checkout there, also while that is on another one", async () => {
    git(repo, "switch", "-q", "-c", "feature");
    await recordBranchDb(repo, "feature", [], "app_dev_feature");
    await give(repo, "app_dev_feature");
    const copy = join(dir, "copy");

    cpSync(repo, copy, { recursive: true });
    const refusal = `refusing to use "app_dev_feature": it belongs to ${repo} (feature), in another clone or project`;

    await expect(settleCheckout(ctx, copy)).rejects.toThrow(refusal);
    git(repo, "switch", "-q", "main");
    await expect(settleCheckout(ctx, copy)).rejects.toThrow(refusal);
    // The branch is gone there, or works on the base again.
    git(repo, "branch", "-q", "-D", "feature");
    expect(await judged(copy)).toMatchObject({ dbName: "app_dev_feature", state: "own" });
  });

  it("is refused what was made for another branch there whose name makes the same one, also when that is gone", async () => {
    const { clone, theirs } = await otherClone();

    git(clone, "worktree", "remove", theirs);
    git(clone, "branch", "-q", "-D", "feat");
    const before = { ...pg.comments.get("app_dev_feat") };
    const wt = worktree("ours", "-b", "Feat");

    await expect(settleCheckout(ctx, wt)).rejects.toThrow(
      'refusing to use "app_dev_feat": it was made for the branch feat of another clone'
    );

    expect(await findBranchDb(ctx, repo, "Feat")).toMatchObject({ exists: false });
    expect(await findBranchDb(ctx, repo, "app_dev_feat")).toMatchObject({ exists: true });
    expect(pg.comments.get("app_dev_feat")).toEqual(before);
    // The same name is the same work.
    git(wt, "branch", "-m", "other");
    git(wt, "branch", "-m", "feat");
    expect(await judged(wt)).toMatchObject({ dbName: "app_dev_feat", state: "own" });
  });

  it("goes on with one that several clones have used", async () => {
    await otherClone();
    database("app_dev_feat", { ...pg.comments.get("app_dev_feat"), worktreeRepo: "several" });
    expect(await judged(worktree("feat"))).toMatchObject({ dbName: "app_dev_feat", state: "own" });
  });
});

describe("the primary checkout", () => {
  it("works on the base, on whatever branch, also when a database has the name that branch would give one", async () => {
    database("app_dev_feature");
    expect(await settled(repo)).toEqual({ dbName: null, state: "primary" });
    git(repo, "switch", "-q", "-c", "feature");
    expect(await settled(repo)).toEqual({ dbName: null, state: "primary" });
    git(repo, "switch", "-q", "--detach");
    expect(await settled(repo)).toEqual({ dbName: null, state: "primary" });
    expect(config()).not.toContain("branchkit");
  });

  it("uses the database that was recorded for its branch, and is undecided when that is gone", async () => {
    git(repo, "switch", "-q", "-c", "feature");
    await recordBranchDb(repo, "feature", [], "app_dev_feature");
    expect(await settled(repo)).toEqual({ dbName: "app_dev_feature", state: "undecided" });
    await give(repo, "app_dev_feature");
    expect(await settled(repo)).toMatchObject({ dbName: "app_dev_feature", state: "own" });
    git(repo, "switch", "-q", "main");
    expect(await settled(repo)).toMatchObject({ state: "primary" });
    git(repo, "switch", "-q", "feature");
    // What the server says goes: the git hook reads the config alone.
    git(repo, "config", "branch.feature.branchkitdb", "app_dev_old feature");
    expect(await settled(repo)).toMatchObject({ dbName: "app_dev_feature", state: "own" });
    expect(git(repo, "config", "branch.feature.branchkitdb")).toBe("app_dev_feature feature");
    await forgetBranchDb(repo, "feature");
    expect(await settled(repo)).toMatchObject({ state: "primary" });
  });

  it("goes with a renamed branch, and not with a copy of that, from the first command on either", async () => {
    const A = "app_dev_feature_a";

    git(repo, "switch", "-q", "-c", "feature/a");
    await recordBranchDb(repo, "feature/a", [], A);
    await give(repo, A);
    git(repo, "branch", "-m", "feature/login");
    git(repo, "branch", "-c", "copy");
    const holders = async (): Promise<string[]> => holdersOf(A, (await readWorktreeIdentity(repo)).records);

    expect(await holders()).toEqual(["feature/login", "copy"]);

    expect(await settleCheckout(ctx, repo)).toMatchObject({ dbName: A, renamedFrom: "feature/a" });
    const { worktreeToken = "", ...link } = pg.comments.get(A) ?? {};

    expect(link).toMatchObject({ worktreeBranch: "feature/login", worktreeBranchId: worktreeToken });
    expect(await holders()).toEqual(["feature/login"]);
    expect(git(repo, "config", "--get-regexp", "branchkitdb")).toBe(`branch.feature/login.branchkitdb ${A} feature/login`);
  });
});

describe("what a command that acts on a checkout records", () => {
  const ID = /^br_[a-z2-7]{12}@.+\/repo\/\.git$/;

  it("is a token, and an id only for a branch that has a database", async () => {
    const wt = worktree("feat");
    const { identity } = await settleCheckout(ctx, wt);

    expect(readFileSync(identity.tokenFile, "utf8").trim()).toBe(identity.token);
    expect(identity.repo).toBe(`${readFileSync(join(repo, ".git", "branchkit-repo-id"), "utf8").trim()}@${join(repo, ".git")}`);
    expect(config()).not.toContain("branchkitid");

    // Linked on a detached HEAD: it goes with the worktree, whatever branch that is on.
    database("app_dev_feat", { worktreeToken: identity.token ?? "" });
    pg.sqlLog.length = 0;
    expect(await settled(wt)).toMatchObject({ state: "own" });
    expect(config()).not.toContain("branchkitid");
    expect(pg.sqlLog.filter((sql) => !sql.startsWith("SELECT"))).toEqual([]);
  });

  it("is the link of a database that a removed worktree or an older version left", async () => {
    const wt = worktree("feat");

    database("app_dev_feat", { clonedAt: "2026-01-01T00:00:00.000Z", worktreeRemovedAt: "2026-01-02T00:00:00.000Z" });
    await settled(wt);
    const { token } = await readWorktreeIdentity(wt);
    const linked = pg.comments.get("app_dev_feat") ?? {};

    expect(linked).toMatchObject({
      clonedAt: "2026-01-01T00:00:00.000Z",
      worktreeBranchId: expect.stringMatching(ID),
      worktreeToken: token,
    });

    expect(linked).not.toHaveProperty("worktreeRemovedAt");

    const { worktreeBranchId, ...older } = linked;

    database("app_dev_feat", older);
    await settled(wt);
    expect(pg.comments.get("app_dev_feat")).toMatchObject({ worktreeBranchId });
    // The branch has it in its worktree, not in the primary checkout, and what is recorded is not written again.
    expect(config()).not.toContain("branchkitdb");
    pg.sqlLog.length = 0;
    await settled(wt);
    expect(pg.sqlLog.filter((sql) => !sql.startsWith("SELECT"))).toEqual([]);
  });

  it("is nothing when the id can't be put on the database, or git's folder can't be written: the database is still found", async () => {
    const wt = worktree("feat");

    await give(wt, "app_dev_feat");
    const { worktreeBranchId: _, ...older } = pg.comments.get("app_dev_feat") ?? {};

    database("app_dev_feat", older);
    pg.failCommentDbs.add("app_dev_feat");
    expect(await settled(wt)).toMatchObject({ dbName: "app_dev_feat", state: "own" });

    const sandboxed = worktree("other");
    const made = { clonedFrom: "app_snapshot" };

    database("app_dev_other", made);
    const adminDir = join(repo, ".git", "worktrees", "other");

    chmodSync(adminDir, 0o500);

    try {
      expect(await settled(sandboxed)).toMatchObject({ dbName: "app_dev_other", state: "own" });
      expect(pg.comments.get("app_dev_other")).toEqual(made);
    } finally {
      chmodSync(adminDir, 0o700);
    }
  });
});

it("usedDb: its own database, the base when it works on that, and none while that is undecided", () => {
  expect(usedDb({ dbName: "app_dev_a", renamedFrom: null, state: "own" }, NAMING)).toBe("app_dev_a");
  expect(usedDb({ dbName: "app_dev_a", state: "base" }, NAMING)).toBe("app_development");
  expect(usedDb({ dbName: null, state: "primary" }, NAMING)).toBe("app_development");
  expect(usedDb({ dbName: "app_dev_a", state: "undecided" }, NAMING)).toBeNull();
});

describe("findBranchDb", () => {
  const find = (branch: string, own?: string) => findBranchDb(ctx, repo, branch, own);

  it("finds the database of a branch in a worktree, also under the name it had before", async () => {
    const wt = worktree("feat");

    await give(wt, "app_dev_feat");
    git(wt, "branch", "-m", "login");
    const found = { dbName: "app_dev_feat", exists: true, isElsewhere: false, isPrimary: false };

    expect(await find("login")).toEqual({ ...found, branch: "login", branches: ["login"], path: wt });
    expect(await find("login", "app_dev_feat")).toMatchObject({ branches: [] });
    expect(await find("app_dev_feat")).toMatchObject({ dbName: "app_dev_feat", exists: true, path: wt });
    // The old name of a renamed branch, used again.
    git(repo, "branch", "feat");
    expect(await find("feat")).toMatchObject({ dbName: "app_dev_feat", exists: false });
    // Made by a version that gave branches no id: the worktree is what ties them, unless that can have switched.
    git(repo, "branch", "-q", "-D", "feat");
    const { worktreeBranchId: _, ...older } = pg.comments.get("app_dev_feat") ?? {};

    database("app_dev_feat", older);
    expect(await find("login")).toMatchObject({ dbName: "app_dev_feat", exists: true, path: wt });
  });

  it("tells the databases of several worktrees apart", async () => {
    for (const name of ["one", "two"]) {
      const wt = worktree(name);

      await give(wt, `app_dev_${name}`);
      git(wt, "branch", "-m", `${name}-renamed`);
    }

    expect(await find("one-renamed")).toMatchObject({ dbName: "app_dev_one", path: join(dir, "one") });
    expect(await find("two-renamed")).toMatchObject({ dbName: "app_dev_two", path: join(dir, "two") });
  });

  it("goes by the id of a renamed branch without a worktree, also when another one gets its old name", async () => {
    database("app_dev_a", { clonedFrom: "app_snapshot" });
    const wt = worktree("feat");

    await give(wt, "app_dev_feat");
    git(repo, "worktree", "remove", wt);
    git(repo, "branch", "-m", "feat", "login");
    const found = { dbName: "app_dev_feat", exists: true, isElsewhere: false, isPrimary: false };

    expect(await find("login")).toEqual({ ...found, branch: "login", branches: [], path: null });
    // Nobody else can be meant by the old name, until there is another branch with it.
    expect(await find("feat")).toMatchObject({ branch: "login", dbName: "app_dev_feat", exists: true });
    git(repo, "branch", "feat");
    expect(await find("feat")).toMatchObject({ dbName: "app_dev_feat", exists: false });
    expect(await find("a")).toMatchObject({ dbName: "app_dev_a", exists: true });
  });

  it("finds that of a branch without a worktree, and says so of one that has none", async () => {
    git(repo, "switch", "-q", "-c", "feature");
    worktree("other");
    expect(await find("feature")).toMatchObject({ dbName: "app_dev_feature", exists: false, isPrimary: true });
    await recordBranchDb(repo, "feature", [], "app_dev_feature");
    await give(repo, "app_dev_feature");
    // Then it doesn't work on the base there any more.
    expect(await find("feature")).toMatchObject({ exists: true, isPrimary: false, path: repo });
    git(repo, "switch", "-q", "main");

    expect(await find("feature")).toEqual({
      branch: "feature",
      branches: ["feature"],
      dbName: "app_dev_feature",
      exists: true,
      isElsewhere: false,
      isPrimary: false,
      path: null,
    });

    expect(await find("nothing")).toMatchObject({ branches: ["feature"], dbName: "app_dev_nothing", exists: false });
  });

  it("does not take one for a branch's that Branchkit did not make, unless it is named itself", async () => {
    database("app_dev_test");
    expect(await find("test")).toMatchObject({ dbName: "app_dev_test", exists: false });
    expect(await find("app_dev_test")).toMatchObject({ dbName: "app_dev_test", exists: true });
  });

  it("does not take the database of a branch whose name makes the same one", async () => {
    const wt = worktree("a", "-b", "feat/x");

    await give(wt, "app_dev_feat_x");
    git(repo, "branch", "feat-x");
    expect(await find("feat-x")).toMatchObject({ dbName: "app_dev_feat_x", exists: false });
    // A worktree without a branch is there by its database's name.
    git(wt, "switch", "-q", "--detach");
    expect((await find("nothing")).branches).toEqual(["app_dev_feat_x"]);
  });
});

describe("the desktop app's lookups", () => {
  /** The server with only these databases. */
  function catalog(dbs: Array<{ meta: DbMeta; name: string }>): FakePg {
    const server = new FakePg();

    for (const { meta, name } of dbs) {
      server.dbs.add(name);
      server.comments.set(name, { clonedFrom: "app_snapshot", ...meta });
    }

    return server;
  }

  it("listHolders says which worktree has which database, also with the same name for two branches and another clone's in the list", async () => {
    const wt = worktree("feat");

    await give(wt, "app_dev_feat");
    worktree("other", "-b", "Feat!");
    const none = worktree("none");
    const clone = join(dir, "clone");

    execFileSync("git", ["clone", "-q", repo, clone]);
    const theirs = join(dir, "theirs");

    git(clone, "worktree", "add", "-q", "-b", "none", theirs);
    await give(theirs, "app_dev_none");
    await settleCheckout(ctx, theirs);

    const { dbs, holders, links, naming, worktrees } = await listHolders(repo, NAMING, listWorktreeDbsWithMeta(pg, NAMING));

    expect([...holders].map(([name, { path }]) => [name, path])).toEqual([["app_dev_feat", wt]]);
    expect(dbs.find(({ name }) => name === "app_dev_none")).toMatchObject({ usedElsewhere: true });
    expect(await findBranchDb(ctx, repo, "none")).toMatchObject({ exists: false, isElsewhere: true });
    expect(await findBranchDb(ctx, repo, "app_dev_none")).toMatchObject({ exists: true, isElsewhere: true });
    expect(new Set(worktrees.map(({ branch }) => branch))).toEqual(new Set(["main", "feat", "Feat!", "none"]));
    // It is also what a checkout is judged by.
    const identity = await readWorktreeIdentity(none);

    expect(() => judgeCheckout(identity, { dbs, links, naming })).toThrow("in another clone");
  });

  it("listHolders asks git after the databases are there, so one that is made meanwhile has its worktree", async () => {
    const listed = async () => {
      await give(worktree("late"), "app_dev_late");

      return listWorktreeDbsWithMeta(pg, NAMING);
    };

    const { dbs, holders } = await listHolders(repo, NAMING, listed());

    expect(holders.get("app_dev_late")?.branch).toBe("late");
    expect(dbs.find(({ branchDeleted }) => branchDeleted)).toBeUndefined();
    await expect(listHolders(repo, NAMING, Promise.reject(new Error("no server")))).rejects.toThrow("no server");
    await expect(listHolders(dir, NAMING, Promise.resolve([]))).rejects.toThrow();
  });

  it("listedWorktreeDb follows the link of a listed worktree, and has none when another holds its name", async () => {
    const a = join(dir, "a");
    const b = join(dir, "b");

    git(repo, "worktree", "add", "-q", a, "-b", "renamed");
    git(repo, "worktree", "add", "-q", b, "-b", "feat");
    const ta = (await ensureWorktreeToken(await readWorktreeIdentity(a))).token;
    const tb = (await ensureWorktreeToken(await readWorktreeIdentity(b))).token;
    const worktrees = await listWorktreesWithTokens(repo);

    const dbs = [
      { meta: { worktreeBranch: "gone", worktreeToken: ta as string }, name: "app_dev_feat" },
      { meta: { worktreeBranch: "feat", worktreeToken: tb as string }, name: "app_dev_other" },
    ];

    const target = (path: string) => worktrees.find((w) => w.path === path) as (typeof worktrees)[number];

    expect(await listedWorktreeDb(catalog(dbs), NAMING, worktrees, target(a))).toBe("app_dev_feat");
    expect(await listedWorktreeDb(catalog(dbs), NAMING, worktrees, target(b))).toBe("app_dev_other");
    const unlinked = worktrees.map((w) => ({ ...w, token: null }));

    expect(await listedWorktreeDb(catalog([]), NAMING, unlinked, target(b))).toBeNull();
    expect(await listedWorktreeDb(catalog([{ meta: {}, name: "app_dev_feat" }]), NAMING, unlinked, target(b))).toBe("app_dev_feat");
  });

  it("listedWorktreeDb finds a renamed branch's database while no worktree has a token", async () => {
    const wt = join(dir, "wt");

    git(repo, "worktree", "add", "-q", wt, "-b", "feat");
    const dbs = [{ meta: (await worktreeLinkAt(wt, [], "app_dev_feat")) as DbMeta, name: "app_dev_feat" }];

    git(repo, "worktree", "remove", wt);
    git(repo, "branch", "-m", "feat", "login");
    git(repo, "worktree", "add", "-q", wt, "login");
    const worktrees = await listWorktreesWithTokens(repo);
    const target = worktrees.find(({ path }) => path === wt) as (typeof worktrees)[number];

    expect(await listedWorktreeDb(catalog(dbs), NAMING, worktrees, target)).toBe("app_dev_feat");
  });

  it("worktreeLinkState never throws, and reports no token outside a repo", async () => {
    const state = await worktreeLinkState(join(dir, "nope"));

    expect(state.identity.token).toBeNull();
    expect(state.context.liveWorktrees.size).toBe(0);
    expect(await listLocalBranches(join(dir, "nope"))).toBeUndefined();
  });

  it("worktreeDbAt gives the link to record, but not for an explicit branch override", async () => {
    const wt = join(dir, "wt");

    git(repo, "worktree", "add", "-q", wt, "-b", "feat");
    const project = { connector: catalog([]), naming: NAMING };

    expect(await worktreeDbAt(project, wt, "feat")).toMatchObject({ dbName: "app_dev_feat", link: { worktreeBranch: "feat" } });
    expect(await worktreeDbAt(project, wt, "feat", { override: "other" })).toEqual({ dbName: "app_dev_other", link: null });
    // With the branch's id once it has one, and none where git can't say which worktree it is.
    expect((await worktreeDbAt(project, wt, "feat")).link).not.toHaveProperty("worktreeBranchId");
    const { worktreeBranchId } = (await worktreeLinkAt(wt, [], "app_dev_feat")) ?? {};

    expect(worktreeBranchId).toMatch(/^br_/);
    expect(await worktreeDbAt(project, wt, "feat")).toMatchObject({ dbName: "app_dev_feat", link: { worktreeBranchId } });
    expect(await worktreeDbAt(project, join(dir, "nope"), "feat")).toEqual({ dbName: "app_dev_feat", link: null });
  });

  it("tells detached worktrees in folders of the same name apart, also when a command only looks", async () => {
    const [first, second] = [worktree(join("a", "app"), "--detach"), worktree(join("b", "app"), "--detach")];

    await give(first, "app_dev_wt_app");
    expect(await judged(second)).toMatchObject({ state: "undecided" });
    expect(await settled(second)).toMatchObject({ state: "undecided" });
    expect(await settled(first)).toMatchObject({ dbName: "app_dev_wt_app", state: "own" });
  });

  it("listedWorktreeDb returns null for a detached worktree while nothing is linked", async () => {
    const target = { branch: null, head: "x", isMain: false, path: "/w/d" };

    expect(await listedWorktreeDb(catalog([]), NAMING, [target], target)).toBeNull();
    const there = { ...target, path: worktree("d", "--detach") };

    expect(await listedWorktreeDb(catalog([]), NAMING, [there], there)).toBeNull();
  });

  it("listedWorktreeDb returns null for a worktree without a database, once others are linked", async () => {
    await give(worktree("a"), "app_dev_a");
    const wt = worktree("b");
    const worktrees = await listWorktreesWithTokens(repo);
    const target = worktrees.find(({ path }) => path === wt) as (typeof worktrees)[number];

    expect(await listedWorktreeDb(pg, NAMING, worktrees, target)).toBeNull();
  });
});
