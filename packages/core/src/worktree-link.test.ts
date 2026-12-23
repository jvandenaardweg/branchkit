import { describe, expect, it } from "vitest";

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
    const context: LinkContext = { liveWorktrees: new Map([[T1, "other"]]), localBranches: new Set(["feat", "other"]) };
    expect(matchWorktreeDb(wt("other"), dbs, context, NAMING)).toEqual({ dbName: "app_dev_other", kind: "new" });
    // …and a second worktree on that old branch may take its database.
    expect(matchWorktreeDb(wt("feat", T2), dbs, context, NAMING)).toEqual({ dbName: "app_dev_feat", kind: "adopted" });
  });

  it("follows the link once the recorded branch is gone, and prefers the database of the current branch", () => {
    const dbs = [
      db("app_dev_feat", { worktreeBranch: "feat", worktreeToken: T1 }),
      db("app_dev_other", { worktreeBranch: "other", worktreeToken: T1 }),
    ];
    const context: LinkContext = { liveWorktrees: new Map([[T1, "other"]]), localBranches: new Set(["other"]) };
    expect(matchWorktreeDb(wt("other"), dbs, context, NAMING)).toMatchObject({ dbName: "app_dev_other", renamedFrom: null });
    expect(matchWorktreeDb(wt("renamed"), [dbs[0]], context, NAMING)).toMatchObject({ dbName: "app_dev_feat", renamedFrom: "feat" });
  });

  it("keeps a detached worktree on its linked database (mid-rebase)", () => {
    const dbs = [db("app_dev_feat", { worktreeBranch: "feat", worktreeToken: T1 })];
    const context: LinkContext = { liveWorktrees: new Map([[T1, null]]), localBranches: new Set(["feat"]) };
    expect(matchWorktreeDb(wt(null), dbs, context, NAMING)).toMatchObject({ dbName: "app_dev_feat", kind: "linked" });
  });

  it("refuses to pick between the databases of several branches on a detached HEAD, unless one was made detached", () => {
    const dbs = [db("app_dev_a", { worktreeBranch: "a", worktreeToken: T1 }), db("app_dev_b", { worktreeBranch: "b", worktreeToken: T1 })];
    const context: LinkContext = { liveWorktrees: new Map([[T1, null]]), localBranches: new Set(["a", "b"]) };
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

describe("findOrphanDbNames with links", () => {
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
});
