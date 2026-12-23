import { describe, expect, it } from "vitest";

import { branchById, branchNow, branchOfPrimary, holdersOf, isOfPrimary, type LocalBranches } from "./branch-id";
import type { DbMeta } from "./db-meta";
import { isRefusalError } from "./errors";
import {
  assignWorktreeDbs,
  type LinkContext,
  type DbWithMeta,
  detachedDbNameFor,
  hasWorktreeLink,
  isWorktreeToken,
  linkedRepo,
  matchWorktreeDb,
  recordedLink,
  SEVERAL_REPOS,
  type WorktreeIdentity,
  worktreeLinkFor,
} from "./worktree-link";
import { findOrphanDbNames, MAX_IDENTIFIER_LENGTH, type NamingConfig } from "./worktree-naming";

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

function db(name: string, meta: DbMeta = {}): DbWithMeta {
  return { meta, name };
}

/** Local branches with their ids, and the database one has in the primary checkout: recorded for `feature/a`. */
const records = (branches: Array<[name: string, ids: string[], dbName?: string]>): LocalBranches =>
  new Map(branches.map(([name, ids, dbName = null]) => [name, { dbName, ids, recordedAs: dbName && "feature/a" }]));
/** Local branches without an id. */
const named = (...names: string[]): LocalBranches => records(names.map((name) => [name, []]));

describe("isWorktreeToken", () => {
  it("accepts only the generated shape", () => {
    expect(isWorktreeToken(T1)).toBe(true);
    expect(isWorktreeToken("wt_AAAAAAAAAAAA")).toBe(false);
    expect(isWorktreeToken("wt_short")).toBe(false);
    expect(isWorktreeToken("")).toBe(false);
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

  it("compares every field, and the clone only when it is known", () => {
    const link = worktreeLinkFor({ branch: "feat", path: "/w/x", token: T1 });
    expect(hasWorktreeLink({ ...link, clonedFrom: "app_snapshot" }, link)).toBe(true);
    expect(hasWorktreeLink({ ...link, worktreeBranch: "old" }, link)).toBe(false);
    expect(hasWorktreeLink({}, link)).toBe(false);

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

  it("adopts an unlinked database by its derived name (existing databases)", () => {
    expect(matchWorktreeDb(wt("feat"), [db("app_dev_feat")], live, NAMING)).toEqual({ dbName: "app_dev_feat", kind: "adopted" });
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
    expect(matchWorktreeDb(wt(null, T1, "/w/tools"), [db("app_dev_wt_tools"), ...theirs], context, NAMING).kind).toBe("adopted");
    const base = db("app_dev_wt_tools_snapshot", { clonedFrom: "app_dev_wt_tools", kind: "snapshot" });
    expect(matchWorktreeDb(wt(null, T1, "/w/tools"), [db("app_dev_wt_tools"), base], context, NAMING)).toMatchObject({
      dbName: expect.not.stringMatching(/^app_dev_wt_tools$/),
      kind: "new",
    });
  });

  it("does not take this project's own snapshot for theirs", () => {
    const own = db(NAMING.snapshotDbName, { clonedFrom: NAMING.baseDbName, kind: "snapshot" });
    const mine = db("app_dev_feature_x", { clonedFrom: NAMING.snapshotDbName, kind: "branch" });
    expect(matchWorktreeDb(wt("feature/x"), [own, mine], context, NAMING).kind).toBe("adopted");
  });

  it("takes no database for theirs that has no record", () => {
    const noBase = db("app_dev_other_snapshot", { snapshotAt: "2026-01-01T00:00:00.000Z" });
    expect(matchWorktreeDb(wt("feature/x"), [db("app_dev_feature_x"), noBase], context, NAMING)).toEqual({
      dbName: "app_dev_feature_x",
      kind: "adopted",
    });
  });
});

describe("a branch's id", () => {
  const ID = "br_aaaaaaaaaaaa";
  /** Made on feature/a in a worktree that is gone, or in the one with token T1. */
  const old = (meta: DbMeta = {}): DbWithMeta =>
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
    // The primary checkout works on the base.
    expect(matchWorktreeDb({ ...wt("feature/login", null), isPrimary: true }, [old()], context(renamed), NAMING)).toEqual({
      dbName: "app_dev_feature_login",
      kind: "new",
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

  it("still claims by derived name without link info", () => {
    expect(findOrphanDbNames(["app_dev_feat", "app_dev_gone"], ["feat"], NAMING)).toEqual(["app_dev_gone"]);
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
    const dbs = [db("app_dev_main"), db("app_dev_jordy_abc", { worktreeToken: T1 }), db("app_dev_legacy")];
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
