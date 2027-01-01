import { describe, expect, it } from "vitest";

import { branchById, branchNow, branchOfPrimary, holdersOf, isBranchId, isOfPrimary, type LocalBranches, ownBranchId } from "./branch-id";
import type { DbMeta } from "./db-meta";
import { isRefusalError } from "./errors";
import {
  assignWorktreeDbs,
  dbNameOfBranch,
  type LinkContext,
  detachedDbNameFor,
  hasWorktreeLink,
  isRepoId,
  isWorktreeToken,
  leftOverIn,
  linkContextOf,
  linkedRepo,
  matchWorktreeDb,
  recordedLink,
  type SeenDb,
  clonesOf,
  SEVERAL_REPOS,
  type WorktreeIdentity,
  worktreeLinkFor,
} from "./worktree-link";
import { cutDbNameFor, devDbNameForBranch, findOrphanDbNames, MAX_IDENTIFIER_LENGTH, type NamingConfig } from "./worktree-naming";

const NAMING: NamingConfig = {
  backupInfix: "_bak_",
  baseDbName: "app_development",
  devDbPrefix: "app_dev_",
  snapshotDbName: "app_snapshot",
};

const T1 = "wt_aaaaaaaaaaaa";
const T2 = "wt_bbbbbbbbbbbb";

function wt(branch: string | null, token: string | null = T1, path = "/w/feat"): WorktreeIdentity {
  return { branch, path, token };
}

function db(name: string, meta: DbMeta = {}): SeenDb {
  return { branchDeleted: false, madeElsewhere: false, meta, name, usedElsewhere: false };
}

/** All that an old record can say. */
const MADE: DbMeta = { clonedFrom: NAMING.snapshotDbName };

/** Local branches with their ids, and the database one has in the primary checkout: recorded for `feature/a`. */
const records = (branches: Array<[name: string, ids: string[], dbName?: string]>): LocalBranches =>
  new Map(branches.map(([name, ids, dbName = null]) => [name, { dbName, ids, recordedAs: dbName && "feature/a" }]));

/** Local branches without an id. */
const named = (...names: string[]): LocalBranches => records(names.map((name) => [name, []]));

describe("a long branch whose database an older version made, with a name that was only cut", () => {
  const [CSV, PDF] = ["csv", "pdf"].map((end) => `feature/${"checkout-".repeat(8)}${end}`);
  const CUT = cutDbNameFor(CSV, NAMING.devDbPrefix);
  const live: LinkContext = { liveWorktrees: new Map(), localBranches: named(CSV, PDF) };

  it("still has it: by its link, by its record, or when that doesn't say whose it is", () => {
    expect(cutDbNameFor(PDF, NAMING.devDbPrefix)).toBe(CUT);

    expect(matchWorktreeDb(wt(CSV), [db(CUT, { ...MADE, worktreeBranch: CSV, worktreeToken: T1 })], live, NAMING)).toMatchObject({
      dbName: CUT,
      kind: "linked",
    });

    for (const meta of [{ ...MADE, worktreeBranch: CSV, worktreeToken: T2 }, { ...MADE, worktreeBranch: CSV }, MADE]) {
      expect(matchWorktreeDb(wt(CSV), [db(CUT, meta)], live, NAMING)).toEqual({ dbName: CUT, kind: "adopted" });
    }

    // With an explicit branch as well.
    expect(matchWorktreeDb(wt("other"), [db(CUT, MADE)], live, NAMING, CSV)).toEqual({ dbName: CUT, kind: "adopted" });
  });

  it("gets a new one when that is another branch's, or not made by Branchkit, or when it has one with its own name", () => {
    const own = devDbNameForBranch(PDF, NAMING);

    for (const meta of [{ ...MADE, worktreeBranch: CSV, worktreeToken: T1 }, { ...MADE, worktreeBranch: CSV }, {}]) {
      expect(matchWorktreeDb(wt(PDF, T2), [db(CUT, meta)], live, NAMING)).toEqual({ dbName: own, kind: "new" });
    }

    expect(dbNameOfBranch(PDF, [db(CUT, MADE), db(own, MADE)], NAMING)).toBe(own);
    expect(dbNameOfBranch("short", [], NAMING)).toBe("app_dev_short");
  });
});

describe("isWorktreeToken / isRepoId / isBranchId", () => {
  it.each([
    [isWorktreeToken, "wt_"],
    [isRepoId, "repo_"],
    [isBranchId, "br_"],
  ])("accepts only the generated shape: %o", (isId, prefix) => {
    const id = `${prefix}a1b2c3d4e5f6`;

    expect(isId(id)).toBe(true);

    for (const other of [`x${id}`, `${id}x`, id.slice(0, -1), id.toUpperCase(), `${prefix}a1b2c3d4e5f-`, `${id}\n${id}`, ""]) {
      expect(isId(other), other).toBe(false);
    }
  });

  it("tells a token from what else can be in the file", () => {
    expect(isWorktreeToken("wt_AAAAAAAAAAAA")).toBe(false);
  });
});

describe("worktreeLinkFor / hasWorktreeLink", () => {
  it("omits the branch for a detached worktree", () => {
    expect(worktreeLinkFor({ branch: null, path: "/w/x", token: T1 })).toEqual({ worktreePath: "/w/x", worktreeToken: T1 });

    expect(worktreeLinkFor({ branch: "feat", path: "/w/x", token: T1 })).toEqual({
      worktreeBranch: "feat",
      worktreePath: "/w/x",
      worktreeToken: T1,
    });
  });

  it("has the id of the branch, which is the token in the primary checkout, and none without a branch", () => {
    const id = "br_aaaaaaaaaaaa";

    const linked = (identity: Partial<WorktreeIdentity & { token: string }>, branchId?: string) =>
      worktreeLinkFor({ branch: "feat", path: "/w/x", token: T1, ...identity }, branchId).worktreeBranchId;

    expect(linked({}, id)).toBe(id);
    expect(linked({}, "")).toBeUndefined();
    expect(linked({ isPrimary: true, token: id }, "br_bbbbbbbbbbbb")).toBe(id);
    expect(linked({ branch: null }, id)).toBeUndefined();
  });

  it("compares every field, and the clone only when it is known", () => {
    const link = worktreeLinkFor({ branch: "feat", path: "/w/x", token: T1 });

    expect(hasWorktreeLink({ ...link, clonedFrom: "app_snapshot" }, link)).toBe(true);
    expect(hasWorktreeLink({ ...link, worktreeBranch: "old" }, link)).toBe(false);
    expect(hasWorktreeLink({ ...link, worktreePath: "/w/moved" }, link)).toBe(false);
    expect(hasWorktreeLink({ ...link, worktreeToken: T2 }, link)).toBe(false);
    expect(hasWorktreeLink({}, link)).toBe(false);

    const withId = worktreeLinkFor({ branch: "feat", path: "/w/x", token: T1 }, "br_aaaaaaaaaaaa");

    expect(withId).toEqual({ ...link, worktreeBranchId: "br_aaaaaaaaaaaa" });
    expect(hasWorktreeLink(withId, withId)).toBe(true);
    expect(hasWorktreeLink(link, withId)).toBe(false);
    expect(hasWorktreeLink(withId, link)).toBe(true);

    expect(worktreeLinkFor({ branch: "feat", path: "/w/x", repo: null, token: T1 })).toEqual(link);
    const withRepo = worktreeLinkFor({ branch: "feat", path: "/w/x", repo: "repo_aaaaaaaaaaaa", token: T1 });

    expect(withRepo).toEqual({ ...link, worktreeRepo: "repo_aaaaaaaaaaaa" });
    expect(hasWorktreeLink(link, withRepo)).toBe(false);
    expect(hasWorktreeLink(withRepo, link)).toBe(true);
    // Also for good, instead of written again on every run.
    expect(hasWorktreeLink({ ...withRepo, worktreeRepo: SEVERAL_REPOS }, withRepo)).toBe(true);
  });

  it("keeps a database one clone's only while no other one can have used it", () => {
    const link = (repo: string | undefined, token = T1) => ({ worktreePath: "/w/x", worktreeRepo: repo, worktreeToken: token });

    // New, made by hand, or this worktree's since before the clone was recorded.
    expect(linkedRepo({}, link("a"))).toBe("a");
    expect(linkedRepo(link(undefined), link("a"))).toBe("a");
    // The repo was moved. When its id can't be read, what is known stays.
    expect(linkedRepo(link("a"), link("b"))).toBe("b");
    expect(linkedRepo(link("a"), link(undefined))).toBe("a");
    // What another worktree left.
    expect(linkedRepo(link("a", T2), link("a"))).toBe("a");
    expect(linkedRepo(link("b", T2), link("a"))).toBe(SEVERAL_REPOS);
    expect(linkedRepo(link(undefined, T2), link("a"))).toBe(SEVERAL_REPOS);
    expect(linkedRepo(link(undefined, T2), link(undefined))).toBe(SEVERAL_REPOS);
    expect(linkedRepo(link(SEVERAL_REPOS), link("a"))).toBe(SEVERAL_REPOS);
  });

  it("records which clones have used a database, each with its last worktree, unless one of them is not known", () => {
    const link = (repo: string | undefined, token = T1) => ({ worktreePath: "/w/x", worktreeRepo: repo, worktreeToken: token });
    const two = recordedLink(link("b", T2), link("a"));
    const clones = (meta: DbMeta) => Object.fromEntries(clonesOf(meta) ?? []);

    expect(clones(link("a"))).toEqual({ a: T1 });
    expect(recordedLink(link("a", T2), link("a")).worktreeClones).toBeUndefined();
    expect(clones(two)).toEqual({ a: T1, b: T2 });
    expect(clones(recordedLink(two, link("b", "wt_c")))).toEqual({ a: T1, b: "wt_c" });
    expect(clones(recordedLink(two, link("c", T2)))).toEqual({ a: T1, b: T2, c: T2 });
    expect(clonesOf(link(undefined))).toBeNull();
    // An older version, or someone by hand, wrote that there are several.
    expect(clonesOf(recordedLink(link(SEVERAL_REPOS, T2), link("a")))).toBeNull();
    expect(clonesOf({ ...two, worktreeClones: "null" })).toBeNull();
    expect(clonesOf(recordedLink(two, link(undefined)))).toBeNull();
    // A clone that was moved has another id, and is recorded again.
    expect(hasWorktreeLink(two, link("a"))).toBe(true);
    expect(hasWorktreeLink(two, link("moved"))).toBe(false);
  });
});

describe("detachedDbNameFor", () => {
  it("names the database after the worktree directory", () => {
    expect(detachedDbNameFor("/Users/me/.grok/worktrees/app/Feat-1/", T1, NAMING)).toBe("app_dev_wt_feat_1");
    expect(detachedDbNameFor("C:\\wt\\fix", null, NAMING)).toBe("app_dev_wt_fix");
  });

  it("stays within the identifier limit", () => {
    expect(detachedDbNameFor(`/w/${"x".repeat(100)}`, T1, NAMING)).toHaveLength(MAX_IDENTIFIER_LENGTH);
  });

  it("falls back to the token, and refuses without one", () => {
    expect(detachedDbNameFor("/w/---", T1, NAMING)).toBe(`app_dev_${T1}`);
    expect(() => detachedDbNameFor("/", null, NAMING)).toThrow(/no letters or digits/);
    expect(detachedDbNameFor("/w/---", T1, { ...NAMING, devDbPrefix: `${"p".repeat(55)}_` })).toHaveLength(MAX_IDENTIFIER_LENGTH);
  });
});

describe("matchWorktreeDb", () => {
  // Live worktrees by token → current branch; no local-branch list, so every link is followed.
  const live: LinkContext = {
    liveWorktrees: new Map([
      [T1, "x"],
      [T2, "feat"],
    ]),
  };

  it("finds the linked database after a branch rename", () => {
    const dbs = [db("app_dev_jordy_abc", { worktreeBranch: "jordy/abc", worktreeToken: T1 })];

    expect(matchWorktreeDb(wt("jordy/eng-42-fix"), dbs, live, NAMING)).toEqual({
      dbName: "app_dev_jordy_abc",
      kind: "linked",
      renamedFrom: "jordy/abc",
    });
  });

  it("reports no rename when the branch is unchanged, unknown, or detached", () => {
    expect(matchWorktreeDb(wt("feat"), [db("app_dev_feat", { worktreeBranch: "feat", worktreeToken: T1 })], live, NAMING)).toMatchObject({
      renamedFrom: null,
    });

    expect(matchWorktreeDb(wt("feat"), [db("app_dev_x", { worktreeToken: T1 })], live, NAMING)).toMatchObject({ renamedFrom: null });

    expect(matchWorktreeDb(wt(null), [db("app_dev_x", { worktreeBranch: "a", worktreeToken: T1 })], live, NAMING)).toMatchObject({
      renamedFrom: null,
    });
  });

  it("adopts an unlinked database by its derived name when its record says that Branchkit made it", () => {
    for (const meta of [{ clonedFrom: NAMING.snapshotDbName }, { clonedAt: "2026-01-01T00:00:00.000Z" }]) {
      expect(matchWorktreeDb(wt("feat"), [db("app_dev_feat", meta)], live, NAMING)).toEqual({ dbName: "app_dev_feat", kind: "adopted" });
    }
  });

  it("never takes the shadow database of another branch, which Prisma empties", () => {
    expect(() => matchWorktreeDb(wt("x-shadow"), [db("app_dev_x_shadow", { shadowOf: "app_dev_x" })], live, NAMING)).toThrow(
      'refusing to use "app_dev_x_shadow": it is the shadow database of "app_dev_x" — rename this branch'
    );
  });

  it("never takes one that another clone still uses, by its name or by a token that a copy of the repo has as well", () => {
    const meta = { clonedFrom: "app_snapshot", worktreeBranch: "feat", worktreePath: "/other/wt", worktreeToken: T1 };
    const theirs = (name: string, fields: DbMeta = {}) => [{ ...db(name, { ...meta, ...fields }), usedElsewhere: true }];
    const refusal = 'refusing to use "app_dev_feat": it belongs to /other/wt (feat), in another clone or project — rename this branch';

    expect(() => matchWorktreeDb(wt("feat"), theirs("app_dev_feat"), live, NAMING)).toThrow(refusal);
    expect(() => matchWorktreeDb(wt("feat", null), theirs("app_dev_feat"), live, NAMING)).toThrow(refusal);
    expect(() => matchWorktreeDb(wt("x"), theirs("app_dev_feat"), live, NAMING, "feat")).toThrow(refusal);
    expect(matchWorktreeDb(wt("login"), theirs("app_dev_feat"), live, NAMING)).toEqual({ dbName: "app_dev_login", kind: "new" });

    const folder = theirs("app_dev_wt_feat", { worktreeBranch: undefined });

    expect(matchWorktreeDb(wt(null), folder, live, NAMING)).toEqual({ dbName: `app_dev_${T1}`, kind: "new" });

    expect(() => matchWorktreeDb(wt(null, null), folder, live, NAMING)).toThrow(
      "(no branch), in another clone or project — check out a branch"
    );

    expect(() => matchWorktreeDb(wt(null), [...folder, ...theirs(`app_dev_${T1}`)], live, NAMING)).toThrow(
      `refusing to use "app_dev_${T1}": it belongs to`
    );
  });

  it("gives what a deleted branch left to no other branch, by its link or its name, but to the same one and a detached HEAD", () => {
    const meta = { ...MADE, worktreeBranch: "feat", worktreeBranchId: "br_a", worktreeToken: T1 };
    const left = [{ ...db("app_dev_feat", meta), branchDeleted: true }];

    expect(matchWorktreeDb(wt("next"), left, live, NAMING)).toEqual({ dbName: "app_dev_next", kind: "new" });
    expect(leftOverIn(wt("next"), left)).toEqual(left);

    for (const branch of ["feat", null]) {
      expect(matchWorktreeDb(wt(branch), left, live, NAMING)).toEqual({ dbName: "app_dev_feat", kind: "linked", renamedFrom: null });
      expect(leftOverIn(wt(branch), left)).toEqual([]);
    }

    expect(leftOverIn(wt("next", null), left)).toEqual([]);
    expect(leftOverIn(wt("next"), [{ ...left[0], usedElsewhere: true }])).toEqual([]);

    const refusal =
      'refusing to use "app_dev_feat": it is left over from the branch feat, which was deleted — prune it, or rename this branch';

    expect(() => matchWorktreeDb(wt("Feat"), left, live, NAMING)).toThrow(refusal);
    expect(() => matchWorktreeDb(wt("Feat", null), left, live, NAMING)).toThrow(refusal);
    // Named on the command line it is meant.
    expect(matchWorktreeDb(wt("x", null), left, live, NAMING, "Feat")).toEqual({ dbName: "app_dev_feat", kind: "adopted" });
  });

  it("gives what was made in another clone only to a branch of the same name", () => {
    const theirs = [
      {
        ...db("app_dev_feat", { ...MADE, worktreeBranch: "feat", worktreeBranchId: "br_a", worktreeToken: "wt_cccccccccccc" }),
        madeElsewhere: true,
      },
    ];

    expect(matchWorktreeDb(wt("feat"), theirs, live, NAMING)).toEqual({ dbName: "app_dev_feat", kind: "adopted" });
    expect(matchWorktreeDb(wt("x"), theirs, live, NAMING, "Feat")).toEqual({ dbName: "app_dev_feat", kind: "adopted" });

    expect(() => matchWorktreeDb(wt("Feat"), theirs, live, NAMING)).toThrow(
      'refusing to use "app_dev_feat": it was made for the branch feat of another clone'
    );
  });

  it("never takes one that nothing says it made, whatever its name", () => {
    const refusal = 'refusing to use "app_dev_test": nothing records that Branchkit made it, so it can hold something of yours';
    const protectedAt = "2026-12-01T00:00:00.000Z";
    const others: DbMeta[] = [{}, { kind: "base", promotedFrom: "app_dev_test_dev_x" }, { checkpointOf: "app_dev_x", kind: "checkpoint" }];

    // What a pin left on it, now or with 0.3.0, says nothing of who made it.
    for (const meta of [...others, { protectedAt }, { kind: "branch", protectedAt }, { kind: "branch" }] satisfies DbMeta[]) {
      const dbs = [db("app_dev_test", meta)];

      expect(() => matchWorktreeDb(wt("test"), dbs, live, NAMING)).toThrow(refusal);
      expect(() => matchWorktreeDb(wt("test", null), dbs, live, NAMING)).toThrow(refusal);
      expect(() => matchWorktreeDb({ ...wt("test", "br_a"), isPrimary: true }, dbs, live, NAMING)).toThrow(refusal);
      // Also when the branch is named on the command line.
      expect(() => matchWorktreeDb(wt("x"), dbs, live, NAMING, "test")).toThrow(refusal);
    }

    // On a detached HEAD, there is another name to take.
    const folder = [db("app_dev_wt_feat")];

    expect(matchWorktreeDb(wt(null), folder, live, NAMING)).toEqual({ dbName: `app_dev_${T1}`, kind: "new" });
    expect(() => matchWorktreeDb(wt(null, null), folder, live, NAMING)).toThrow('refusing to use "app_dev_wt_feat"');
  });

  it("adopts a database whose worktree is gone", () => {
    const dbs = [db("app_dev_feat", { worktreeToken: "wt_deaddeaddead" })];

    expect(matchWorktreeDb(wt("feat"), dbs, live, NAMING)).toEqual({ dbName: "app_dev_feat", kind: "adopted" });
  });

  it("creates the derived name when nothing exists", () => {
    expect(matchWorktreeDb(wt("feat", null), [], live, NAMING)).toEqual({ dbName: "app_dev_feat", kind: "new" });
    expect(matchWorktreeDb(wt(null, T1, "/w/grok-1"), [], live, NAMING)).toEqual({ dbName: "app_dev_wt_grok_1", kind: "new" });
  });

  it("refuses a derived name another live worktree holds", () => {
    const dbs = [db("app_dev_feat", { worktreeBranch: "feat", worktreePath: "/w/other", worktreeToken: T2 })];
    let error: unknown;

    try {
      matchWorktreeDb(wt("feat"), dbs, live, NAMING);
    } catch (caught) {
      error = caught;
    }

    expect(isRefusalError(error)).toBe(true);
    expect(String(error)).toMatch(/belongs to the worktree at \/w\/other \(feat\)/);
  });

  it("names the owner generically when its provenance lacks branch and path", () => {
    expect(() => matchWorktreeDb(wt("feat"), [db("app_dev_feat", { worktreeToken: T2 })], live, NAMING)).toThrow(
      /at \? \(another branch\)/
    );
  });

  it("gives a detached worktree the token name when its directory name is taken", () => {
    const dbs = [db("app_dev_wt_feat", { worktreeToken: T2 })];

    expect(matchWorktreeDb(wt(null), dbs, live, NAMING)).toEqual({ dbName: `app_dev_${T1}`, kind: "new" });
    expect(matchWorktreeDb(wt(null), [...dbs, db(`app_dev_${T1}`)], live, NAMING)).toEqual({ dbName: `app_dev_${T1}`, kind: "adopted" });
  });

  it("treats a branch switch as a new branch, not a rename: the old branch keeps its database", () => {
    const dbs = [db("app_dev_feat", { worktreeBranch: "feat", worktreeToken: T1 })];
    const context: LinkContext = { liveWorktrees: new Map([[T1, "other"]]), localBranches: named("feat", "other") };

    expect(matchWorktreeDb(wt("other"), dbs, context, NAMING)).toEqual({ dbName: "app_dev_other", kind: "new" });
    // …and a second worktree on that old branch may take its database.
    expect(matchWorktreeDb(wt("feat", T2), dbs, context, NAMING)).toEqual({ dbName: "app_dev_feat", kind: "adopted" });
  });

  it("follows the link once the recorded branch is gone, and prefers the database of the current branch", () => {
    const dbs = [
      db("app_dev_feat", { worktreeBranch: "feat", worktreeToken: T1 }),
      db("app_dev_other", { worktreeBranch: "other", worktreeToken: T1 }),
    ];

    const context: LinkContext = { liveWorktrees: new Map([[T1, "other"]]), localBranches: named("other") };

    expect(matchWorktreeDb(wt("other"), dbs, context, NAMING)).toMatchObject({ dbName: "app_dev_other", renamedFrom: null });
    expect(matchWorktreeDb(wt("renamed"), [dbs[0]], context, NAMING)).toMatchObject({ dbName: "app_dev_feat", renamedFrom: "feat" });
  });

  it("keeps a detached worktree on its linked database (mid-rebase)", () => {
    const dbs = [db("app_dev_feat", { worktreeBranch: "feat", worktreeToken: T1 })];
    const context: LinkContext = { liveWorktrees: new Map([[T1, null]]), localBranches: named("feat") };

    expect(matchWorktreeDb(wt(null), dbs, context, NAMING)).toMatchObject({ dbName: "app_dev_feat", kind: "linked" });
  });

  it("refuses to pick between the databases of several branches on a detached HEAD, unless one was made detached", () => {
    const dbs = [db("app_dev_a", { worktreeBranch: "a", worktreeToken: T1 }), db("app_dev_b", { worktreeBranch: "b", worktreeToken: T1 })];
    const context: LinkContext = { liveWorktrees: new Map([[T1, null]]), localBranches: named("a", "b") };

    expect(() => matchWorktreeDb(wt(null), dbs, context, NAMING)).toThrow(
      /detached HEAD and has several databases \(app_dev_a, app_dev_b\)/
    );

    const own = db("app_dev_wt_feat", { worktreeToken: T1 });

    expect(matchWorktreeDb(wt(null), [...dbs, own], context, NAMING)).toMatchObject({ dbName: "app_dev_wt_feat", kind: "linked" });
  });

  it("lets a branch override name the database explicitly", () => {
    const dbs = [db("app_dev_jordy_abc", { worktreeToken: T1 }), db("app_dev_other", { worktreeToken: T2 })];

    expect(matchWorktreeDb(wt("x"), dbs, live, NAMING, "other")).toEqual({ dbName: "app_dev_other", kind: "adopted" });
    expect(matchWorktreeDb(wt("x"), dbs, live, NAMING, "new-one")).toEqual({ dbName: "app_dev_new_one", kind: "new" });
  });
});

describe("matchWorktreeDb, between several databases", () => {
  const ID = "br_aaaaaaaaaaaa";
  const none: LinkContext = { liveWorktrees: new Map() };

  it("prefers the one linked under the branch's current name over the one from before the rename", () => {
    const dbs = [
      db("app_dev_old", { worktreeBranch: "old", worktreeBranchId: ID, worktreeToken: T1 }),
      db("app_dev_feat", { worktreeBranch: "feat", worktreeToken: T1 }),
    ];

    const context = { ...none, localBranches: records([["feat", [ID]]]) };

    expect(matchWorktreeDb(wt("feat"), dbs, context, NAMING)).toEqual({ dbName: "app_dev_feat", kind: "linked", renamedFrom: null });

    expect(matchWorktreeDb(wt("feat"), dbs.slice(0, 1), context, NAMING)).toEqual({
      dbName: "app_dev_old",
      kind: "linked",
      renamedFrom: "old",
    });
  });

  it("makes a new one for a branch it switched to, however many it had", () => {
    const dbs = ["a", "b"].map((name) => db(`app_dev_${name}`, { worktreeBranch: name, worktreeToken: T1 }));
    const context = { ...none, localBranches: named("a", "b", "c") };

    expect(matchWorktreeDb(wt("c"), dbs, context, NAMING)).toEqual({ dbName: "app_dev_c", kind: "new" });
  });

  it("finds a renamed branch's by its id in a worktree without a token, but not in the primary checkout, which works on base", () => {
    const dbs = [db("app_dev_old", { worktreeBranch: "old", worktreeBranchId: ID, worktreeToken: T2 })];
    const context = { ...none, localBranches: records([["feat", [ID]]]) };

    expect(matchWorktreeDb(wt("feat", null), dbs, context, NAMING)).toEqual({ dbName: "app_dev_old", kind: "adopted", renamedFrom: "old" });

    expect(matchWorktreeDb({ ...wt("feat", null), isPrimary: true }, dbs, context, NAMING)).toEqual({
      dbName: "app_dev_feat",
      kind: "new",
    });
  });

  it("takes the branch that is named explicitly at its word, whatever the ids say", () => {
    const dbs = [db("app_dev_old", { worktreeBranch: "old", worktreeBranchId: ID, worktreeToken: T1 })];
    const context = { ...none, localBranches: records([["feat", [ID]]]) };

    expect(matchWorktreeDb(wt("feat"), dbs, context, NAMING, "old")).toEqual({ dbName: "app_dev_old", kind: "adopted" });
    expect(matchWorktreeDb(wt("feat"), dbs, context, NAMING, "other")).toEqual({ dbName: "app_dev_other", kind: "new" });
  });

  it("refuses a detached worktree without a token a name that another one has", () => {
    const dbs = [db("app_dev_wt_feat", { worktreePath: "/other/feat", worktreeToken: T2 })];

    expect(() => matchWorktreeDb(wt(null, null), dbs, { liveWorktrees: new Map([[T2, null]]) }, NAMING)).toThrow(
      'refusing to use "app_dev_wt_feat": it belongs to the worktree at /other/feat (another branch)'
    );
  });

  it("says who has the name: the worktree that is on it, or the branch that only has it by its id", () => {
    const dbs = [db("app_dev_old", { worktreeBranch: "old", worktreeBranchId: ID, worktreePath: "/w/other", worktreeToken: T2 })];

    const localBranches = records([
      ["old", []],
      ["feat", [ID]],
    ]);

    const live = new Map([[T2, "feat"]]);
    const renamed = 'refusing to use "app_dev_old": it is the database of the branch feat, which was called old before';

    expect(() => matchWorktreeDb(wt("old"), dbs, { liveWorktrees: live, localBranches }, NAMING)).toThrow(renamed);
    expect(() => matchWorktreeDb(wt("old"), dbs, { ...none, localBranches }, NAMING)).toThrow(renamed);

    // `Old!` and `old` give one name, and the worktree on `old` has it.
    const both = records([
      ["old", [ID]],
      ["Old!", []],
    ]);

    expect(() => matchWorktreeDb(wt("Old!"), dbs, { liveWorktrees: new Map([[T2, "old"]]), localBranches: both }, NAMING)).toThrow(
      'refusing to use "app_dev_old": it belongs to the worktree at /w/other (old), whose branch derives the same name'
    );

    expect(() => matchWorktreeDb(wt("Old!"), dbs, { ...none, localBranches: both }, NAMING)).toThrow(
      /it is the database of the branch old — rename this branch$/
    );
  });
});

describe("linkContextOf", () => {
  const worktrees = [
    { ...wt("main", null, "/w"), isMain: true },
    { ...wt("feat", T1), isMain: false },
    { ...wt(null, T2), isMain: false },
  ];

  it("has the worktrees with a token, and the local branches when they are known", () => {
    const liveWorktrees = new Map([
      [T1, "feat"],
      [T2, null],
    ]);

    expect(linkContextOf(worktrees)).toStrictEqual({ liveWorktrees });
    const localBranches = named("main", "feat");

    expect(linkContextOf(worktrees, localBranches)).toStrictEqual({ liveWorktrees, localBranches });
  });
});

describe("ownBranchId", () => {
  const [ID, OTHER] = ["br_aaaaaaaaaaaa", "br_bbbbbbbbbbbb"];
  const linked = (name: string, id?: string) => db(name, { worktreeBranchId: id });

  it("is the id that only this branch carries, or the one its database was made with", () => {
    const branches = records([
      ["feat", [ID, OTHER]],
      ["copy", [ID]],
      ["none", []],
    ]);

    // `copy` was made from `feat` with `git branch -c`: the id says nothing about it.
    expect(ownBranchId("copy", branches, [], "app_dev_copy")).toBeUndefined();
    expect(ownBranchId("feat", branches, [], "app_dev_feat")).toBe(OTHER);
    expect(ownBranchId("feat", branches, [linked("app_dev_x", OTHER), linked("app_dev_feat", ID)], "app_dev_feat")).toBe(ID);
    // A database that says nothing, or that has an id the branch lost.
    expect(ownBranchId("feat", branches, [linked("app_dev_feat")], "app_dev_feat")).toBe(OTHER);
    expect(ownBranchId("copy", branches, [linked("app_dev_copy", OTHER)], "app_dev_copy")).toBeUndefined();
    expect(ownBranchId("none", branches, [], "app_dev_none")).toBeUndefined();
    expect(ownBranchId("deleted", branches, [], "app_dev_deleted")).toBeUndefined();
  });
});

describe("another project whose names begin like this one's", () => {
  // Its base is `app_dev_tools`.
  const theirs = [
    db("app_dev_tools"),
    db("app_dev_tools_snapshot", { clonedFrom: "app_dev_tools", kind: "snapshot" }),
    db("app_dev_tools_dev_x", { clonedFrom: "app_dev_tools_snapshot", kind: "branch", worktreeToken: T2 }),
  ];

  const context: LinkContext = { liveWorktrees: new Map([[T1, "tools"]]) };

  it.each(["tools", "tools-snapshot", "tools-dev-x"])("keeps its databases from the branch %s", (branch) => {
    expect(() => matchWorktreeDb(wt(branch), theirs, context, NAMING)).toThrow("it is of another project, whose base is app_dev_tools");
  });

  it("gives a detached worktree another name", () => {
    expect(matchWorktreeDb(wt(null, T1, "/w/tools"), [db("app_dev_wt_tools", MADE), ...theirs], context, NAMING).kind).toBe("adopted");
    const base = db("app_dev_wt_tools_snapshot", { clonedFrom: "app_dev_wt_tools", kind: "snapshot" });

    expect(matchWorktreeDb(wt(null, T1, "/w/tools"), [db("app_dev_wt_tools", MADE), base], context, NAMING)).toMatchObject({
      dbName: expect.not.stringMatching(/^app_dev_wt_tools$/),
      kind: "new",
    });
  });

  it("names their snapshot when that does not say what its base is", () => {
    const snapshot = db("app_dev_tools_snapshot", { kind: "snapshot" });

    expect(() => matchWorktreeDb(wt("tools-snapshot"), [snapshot], context, NAMING)).toThrow("whose base is app_dev_tools_snapshot");
  });

  it("does not take this project's own snapshot for theirs", () => {
    const own = db(NAMING.snapshotDbName, { clonedFrom: NAMING.baseDbName, kind: "snapshot" });
    const mine = db("app_dev_feature_x", { clonedFrom: NAMING.snapshotDbName, kind: "branch" });

    expect(matchWorktreeDb(wt("feature/x"), [own, mine], context, NAMING).kind).toBe("adopted");
  });

  it("takes no database for theirs when no snapshot says so", () => {
    const noBase = db("app_dev_other_snapshot", { snapshotAt: "2026-01-01T00:00:00.000Z" });

    expect(matchWorktreeDb(wt("feature/x"), [db("app_dev_feature_x", MADE), noBase], context, NAMING)).toEqual({
      dbName: "app_dev_feature_x",
      kind: "adopted",
    });
  });
});

describe("a branch's id", () => {
  const ID = "br_aaaaaaaaaaaa";

  /** Made on feature/a in a worktree that is gone, or in the one with token T1. */
  const old = (meta: DbMeta = {}): SeenDb =>
    db("app_dev_feature_a", { worktreeBranch: "feature/a", worktreeBranchId: ID, worktreePath: "/w/a", worktreeToken: T1, ...meta });

  const context = (branches: Array<[string, string[]]>, live: Array<[string, string | null]> = []): LinkContext => ({
    liveWorktrees: new Map(live),
    localBranches: records(branches),
  });

  const renamed: Array<[string, string[]]> = [
    ["feature/a", []],
    ["feature/login", [ID]],
  ];

  it("says what the recorded branch is called now", () => {
    const { meta } = old();

    expect(branchNow(meta, records(renamed))).toBe("feature/login");

    // `git branch -c` copies the id: the recorded name goes first, and of several others none is the one.
    const copies: Array<[string, string[]]> = [
      ["copy", [ID]],
      ["feature/login", [ID]],
    ];

    expect(branchNow(meta, records([...copies, ["feature/a", [ID]]]))).toBe("feature/a");
    expect([branchNow(meta, records(copies)), branchById(meta, records(copies))]).toEqual(["feature/a", undefined]);
    // `git branch -M` over another branch leaves it the ids of both.
    expect(branchNow(meta, records([["feature/login", ["br_bbbbbbbbbbbb", ID]]]))).toBe("feature/login");
    // Deleted, unknown, or made before there were ids.
    expect(branchNow(meta, named("feature/a"))).toBe("feature/a");
    expect(branchNow(meta, undefined)).toBe("feature/a");
    expect(branchNow({ worktreeBranch: "feature/a" }, records(renamed))).toBe("feature/a");
    expect(branchNow({}, records(renamed))).toBeUndefined();
  });

  it("is the link of a branch's database in the primary checkout, which goes from branch to branch", () => {
    const primary = (branch: string, token: string | null): WorktreeIdentity => ({ branch, isPrimary: true, path: "/repo", token });
    const made = old({ worktreePath: "/repo", worktreeToken: ID });

    expect(matchWorktreeDb(primary("feature/a", ID), [made], context([["feature/a", [ID]]]), NAMING)).toEqual({
      dbName: "app_dev_feature_a",
      kind: "linked",
      renamedFrom: null,
    });

    expect(matchWorktreeDb(primary("feature/login", ID), [made], context(renamed), NAMING)).toMatchObject({ renamedFrom: "feature/a" });

    // `git branch -c` copies the id, and the database stays the first one's.
    const copied = context([
      ["copy", [ID]],
      ["feature/a", [ID]],
    ]);

    expect(matchWorktreeDb(primary("copy", ID), [made], copied, NAMING)).toEqual({ dbName: "app_dev_copy", kind: "new" });

    // One that was made in a worktree goes along to the primary checkout, and back.
    expect(matchWorktreeDb(primary("feature/a", ID), [old()], context([["feature/a", [ID]]]), NAMING)).toMatchObject({
      dbName: "app_dev_feature_a",
      kind: "adopted",
    });

    expect(matchWorktreeDb(wt("feature/a", T2), [made], context([["feature/a", [ID]]], [[T2, "feature/a"]]), NAMING)).toMatchObject({
      dbName: "app_dev_feature_a",
      kind: "adopted",
    });

    expect(isOfPrimary(made.meta)).toBe(true);
    expect([isOfPrimary(old().meta), isOfPrimary({})]).toEqual([false, false]);
  });

  it("says which branch has a database in the primary checkout, by what the config has on the branch", () => {
    const { meta, name } = old();

    expect(branchOfPrimary(name, meta, records([["feature/login", [ID], name]]))).toBe("feature/login");

    // Of two with the same record, one is a copy: the database goes with the branch it was recorded for.
    const copies: Array<[string, string[], string]> = [
      ["copy", [ID], name],
      ["feature/a", [ID], name],
    ];

    expect(holdersOf(name, records(copies))).toEqual(["feature/a"]);
    expect(branchOfPrimary(name, meta, records(copies))).toBe("feature/a");
    // That one was renamed before: nothing tells which one it is.
    const both = records([copies[0], ["feature/login", [ID], name]]);

    expect(holdersOf(name, both)).toEqual(["copy", "feature/login"]);
    expect(branchOfPrimary(name, meta, both)).toBe("copy");
    expect(branchOfPrimary(name, { ...meta, worktreeBranch: "feature/login" }, both)).toBe("feature/login");
    expect([branchOfPrimary(name, meta, records(renamed)), branchOfPrimary(name, meta, undefined)]).toEqual([undefined, undefined]);
  });

  it("finds the database of a renamed branch in a new worktree, whatever its name", () => {
    expect(matchWorktreeDb(wt("feature/login", T2), [old()], context(renamed, [[T2, "feature/login"]]), NAMING)).toEqual({
      dbName: "app_dev_feature_a",
      kind: "adopted",
      renamedFrom: "feature/a",
    });

    // Also in one that would go on with what a deleted branch left.
    const left = db("app_dev_gone", { worktreeBranch: "gone", worktreeToken: T2 });

    expect(matchWorktreeDb(wt("feature/login", T2), [left, old()], context(renamed), NAMING).dbName).toBe("app_dev_feature_a");
    // One that was made for the branch under its own name goes first.
    const own = db("app_dev_feature_login", { worktreeBranch: "feature/login", worktreeBranchId: ID });

    expect(matchWorktreeDb(wt("feature/login", T2), [old(), own], context([["feature/login", [ID]]]), NAMING)).toEqual({
      dbName: "app_dev_feature_login",
      kind: "adopted",
    });
  });

  it("keeps a branch on its own database when it gets the name of one that was deleted, in the same worktree", () => {
    const left = db("app_dev_feature_login", {
      ...MADE,
      worktreeBranch: "feature/login",
      worktreeBranchId: "br_dddddddddddd",
      worktreeToken: T1,
    });

    expect(matchWorktreeDb(wt("feature/login"), [left, old()], context(renamed, [[T1, "feature/login"]]), NAMING)).toEqual({
      dbName: "app_dev_feature_a",
      kind: "linked",
      renamedFrom: "feature/a",
    });
  });

  it("keeps a renamed worktree on its database although the old name is another branch now", () => {
    const now = context(renamed, [
      [T1, "feature/login"],
      [T2, "feature/a"],
    ]);

    expect(matchWorktreeDb(wt("feature/login"), [old()], now, NAMING)).toEqual({
      dbName: "app_dev_feature_a",
      kind: "linked",
      renamedFrom: "feature/a",
    });
  });

  it("refuses a new branch with the old name the database of the renamed one", () => {
    const refusal = /it is the database of the branch feature\/login, which was called feature\/a before — rename this branch/;
    const live: Array<[string, string]> = [[T1, "feature/login"]];

    expect(() => matchWorktreeDb(wt("feature/a", T2), [old()], context(renamed, live), NAMING)).toThrow(refusal);
    expect(() => matchWorktreeDb(wt("feature/a", T2), [old()], context(renamed), NAMING)).toThrow(refusal);
    // Made in the very worktree.
    expect(() => matchWorktreeDb(wt("feature/a"), [old()], context(renamed, [[T1, "feature/a"]]), NAMING)).toThrow(refusal);

    // Also once the new name is recorded.
    expect(() => matchWorktreeDb(wt("feature/a", T2), [old({ worktreeBranch: "feature/login" })], context(renamed, live), NAMING)).toThrow(
      /it is the database of the branch feature\/login — rename this branch/
    );

    // A detached worktree whose folder makes the same name gets another one.
    const detached = { ...old(), name: "app_dev_wt_feat" };

    expect(matchWorktreeDb(wt(null, T2), [detached], context(renamed), NAMING)).toEqual({ dbName: `app_dev_${T2}`, kind: "new" });
  });

  it("gives a branch that was deleted and made again the database, as without ids", () => {
    for (const ids of [[], ["br_bbbbbbbbbbbb"]]) {
      expect(matchWorktreeDb(wt("feature/a", T2), [old()], context([["feature/a", ids]]), NAMING)).toEqual({
        dbName: "app_dev_feature_a",
        kind: "adopted",
      });
    }
  });

  it("is kept in a link that does not know it, while the branch is the same", () => {
    const { meta } = old();
    const linkOf = (branch: string, id?: string) => worktreeLinkFor({ ...wt(branch), token: T1 }, id);
    const link = linkOf("feature/a");

    expect(recordedLink(meta, link).worktreeBranchId).toBe(ID);
    expect(recordedLink(meta, linkOf("feature/login")).worktreeBranchId).toBeUndefined();
    expect(recordedLink(meta, linkOf("feature/a", "br_bbbbbbbbbbbb")).worktreeBranchId).toBe("br_bbbbbbbbbbbb");
    const same = { ...meta, worktreePath: "/w/feat" };

    expect(hasWorktreeLink(same, link)).toBe(true);
    expect(hasWorktreeLink(same, linkOf("feature/a", "br_bbbbbbbbbbbb"))).toBe(false);
  });
});

describe("findOrphanDbNames with links", () => {
  it("keeps the database a live branch had under an earlier name", () => {
    const names = ["app_dev_feature_a", "app_dev_feature_a_shadow"];

    const links = {
      liveTokens: new Set<string>(),
      localBranches: records([["feature/login", ["br_aaaaaaaaaaaa"]]]),
      metas: new Map<string, DbMeta>([["app_dev_feature_a", { worktreeBranch: "feature/a", worktreeBranchId: "br_aaaaaaaaaaaa" }]]),
    };

    expect(findOrphanDbNames(names, ["feature/login"], NAMING, links)).toEqual([]);
    expect(findOrphanDbNames(names, ["main"], NAMING, links)).toEqual(names);
  });

  it("keeps a renamed branch's database while its worktree lives, and orphans it once gone", () => {
    const metas = new Map<string, DbMeta>([["app_dev_jordy_abc", { worktreeToken: T1 }]]);
    const names = ["app_dev_jordy_abc", "app_dev_jordy_abc_shadow"];

    expect(findOrphanDbNames(names, ["jordy/eng-42"], NAMING, { liveTokens: new Set([T1]), metas })).toEqual([]);
    expect(findOrphanDbNames(names, ["jordy/eng-42"], NAMING, { liveTokens: new Set(), metas })).toEqual(names);
  });
});

describe("assignWorktreeDbs", () => {
  it("maps each live worktree to its existing database, by token first", () => {
    const worktrees = [
      { branch: "main", isMain: true, path: "/repo", token: null },
      { branch: "jordy/eng-42", isMain: false, path: "/w/a", token: T1 },
      { branch: "legacy", isMain: false, path: "/w/b", token: null },
      { branch: "fresh", isMain: false, path: "/w/c", token: T2 },
      { branch: "jordy/abc", isMain: false, path: "/w/d", token: "wt_cccccccccccc" },
    ];

    const dbs = [db("app_dev_main"), db("app_dev_jordy_abc", { worktreeToken: T1 }), db("app_dev_legacy", MADE)];
    const byDb = assignWorktreeDbs(worktrees, dbs, NAMING);

    expect([...byDb].map(([name, w]) => [name, w.path])).toEqual([
      ["app_dev_jordy_abc", "/w/a"],
      ["app_dev_legacy", "/w/b"],
    ]);
  });

  it("gives the primary checkout one only while it is on a branch that has its own there", () => {
    const main = { branch: "feature/a", isMain: true, path: "/repo" };
    const dbs = [db("app_dev_feature_a", { worktreeBranch: "feature/a", worktreeBranchId: "br_a", worktreeToken: "br_a" })];

    expect([...assignWorktreeDbs([{ ...main, token: null }], dbs, NAMING).keys()]).toEqual([]);
    expect([...assignWorktreeDbs([{ ...main, token: "br_a" }], dbs, NAMING).keys()]).toEqual(["app_dev_feature_a"]);
  });
});
