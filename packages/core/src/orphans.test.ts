import { describe, expect, it } from "vitest";

import { NO_RECORD } from "./branch-id";
import type { DbMeta } from "./db-meta";
import { judgeOrphans, type OrphanInput, skipMessage, type WorktreeRecord } from "./orphans";
import { type DbWithMeta, type SeenDb, SEVERAL_REPOS } from "./worktree-link";
import { cutDbNameFor, defaultNamingForBase } from "./worktree-naming";

const naming = defaultNamingForBase("shop_development");
const REPO = "repo_aaaaaaaaaaaa";
const token = (letter: string): string => `wt_${letter.repeat(12)}`;

const main: WorktreeRecord = { branch: "main", folder: "there", isMain: true, path: "/code/shop", token: null };

const worktree = (branch: string | null, fields: Partial<WorktreeRecord> = {}): WorktreeRecord => ({
  branch,
  folder: "there",
  isMain: false,
  path: `/code/${branch}`,
  token: null,
  ...fields,
});

/** A database made by `new` in a worktree on `branch`. */
const db = (branch: string, letter: string, meta: DbMeta = {}): DbWithMeta => ({
  meta: {
    clonedAt: "2026-12-01T00:00:00.000Z",
    clonedFrom: "shop_snapshot",
    worktreeBranch: branch,
    worktreePath: `/code/${branch}`,
    worktreeRepo: REPO,
    worktreeToken: token(letter),
    ...meta,
  },
  name: `shop_dev_${branch}`,
});

/** Without a mark, unless a database has one. */
function judge(dbs: Array<DbWithMeta & Partial<SeenDb>>, input: Partial<OrphanInput> = {}): { orphans: string[]; skipped: string[] } {
  const { orphans, skipped } = judgeOrphans({
    connected: new Set(),
    dbs: dbs.map((listed) => ({ branchDeleted: false, madeElsewhere: false, usedElsewhere: false, ...listed })),
    naming,
    folders: new Map(),
    localBranches: new Map(),
    repo: REPO,
    worktrees: [main],
    ...input,
  });

  return {
    orphans: orphans.map(({ name }) => name),
    skipped: skipped.map((skip) => `${skip.db.name} ${skip.reason}${skip.detail === null ? "" : ` ${skip.detail}`}`),
  };
}

describe("judgeOrphans", () => {
  it("drops a database whose worktree is gone, and a fork of it only when its own is gone too", () => {
    const old = db("old", "a");
    const fork = db("fork", "b", { clonedFrom: old.name });

    expect(judge([old, fork], { worktrees: [main, worktree("fork", { token: token("b") })] })).toEqual({
      orphans: [old.name],
      skipped: [],
    });

    expect(judge([old, fork])).toEqual({ orphans: [old.name, fork.name], skipped: [] });
  });

  it("does not mention a database that a worktree has: by its link after a rename or a switch, else by name", () => {
    const linked = [db("a", "a"), db("b", "a")];

    expect(judge(linked, { worktrees: [main, worktree("renamed", { token: token("a") })] })).toEqual({ orphans: [], skipped: [] });
    // A new worktree on the branch, where nothing has run yet.
    expect(judge([db("a", "a")], { worktrees: [main, worktree("a")] })).toEqual({ orphans: [], skipped: [] });
    // Detached, so its name comes from the folder.
    const detached = { ...db("x", "a"), name: "shop_dev_wt_feat" };

    expect(judge([detached], { worktrees: [main, worktree(null, { path: "/code/feat" })] })).toEqual({ orphans: [], skipped: [] });
  });

  it("drops what a deleted branch left, also when a branch makes its name, but not while its worktree is there on another branch", () => {
    const left = { ...db("a", "a"), branchDeleted: true };
    const next = worktree("next", { token: token("a") });

    expect(judge([left], { worktrees: [main, worktree("A")] })).toEqual({ orphans: [left.name], skipped: [] });

    for (const worktrees of [[next], [next, worktree("A")]]) {
      expect(judge([left], { worktrees: [main, ...worktrees] })).toEqual({ orphans: [], skipped: ["shop_dev_a switched /code/next"] });
    }

    // What nothing may drop is said first.
    const inUse = { connected: new Set([left.name]), worktrees: [main, next] };

    expect(judge([left], inUse).skipped).toEqual(["shop_dev_a in-use"]);
    // Not while the branch was made again, nor on no branch, which goes on with it: also when it has more of them.
    const none = { orphans: [], skipped: [] };

    expect(judge([left], { worktrees: [main, worktree("a", { token: token("a") })] })).toEqual(none);
    expect(judge([left], { worktrees: [main, worktree("a")] })).toEqual(none);
    const detached = worktree(null, { path: "/code/x", token: token("a") });

    expect(judge([left, { ...db("b", "a"), branchDeleted: true }], { worktrees: [main, detached] })).toEqual(none);
    // A worktree whose folder can't be seen now: nobody knows.
    expect(judge([left], { worktrees: [main, { ...next, folder: "absent" }] }).skipped).toEqual(["shop_dev_a absent /code/next"]);
  });

  it("never drops what an older version made for a long branch name while a worktree is on that, whatever the record says", () => {
    const branch = `feature/${"checkout-".repeat(8)}csv`;
    const made = { ...db(branch, "a"), name: cutDbNameFor(branch, naming.devDbPrefix) };
    const none = { orphans: [], skipped: [] };
    const unlinked = { meta: { clonedAt: "x", clonedFrom: "shop_snapshot" }, name: made.name };

    for (const left of [made, unlinked, { ...made, meta: { ...made.meta, worktreeBranch: "renamed" } }]) {
      expect(judge([left], { worktrees: [main, worktree(branch)] })).toEqual(none);
    }

    expect(judge([made], { worktrees: [main, worktree("renamed", { token: token("a") })] })).toEqual(none);
    expect(judge([made])).toEqual({ orphans: [made.name], skipped: [] });
  });

  it("mentions one that another clone uses, also when a branch here makes its name", () => {
    const theirs = { ...db("a", "a", { worktreeRepo: "repo_bbbbbbbbbbbb" }), usedElsewhere: true };

    expect(judge([theirs], { worktrees: [main, worktree("a")] })).toEqual({ orphans: [], skipped: ["shop_dev_a clone /code/a"] });
  });

  it("mentions one that was made for a branch of another clone, when only the name of a branch here makes the same one", () => {
    const theirs = { ...db("a", "a", { worktreeBranch: "a", worktreeRepo: "repo_bbbbbbbbbbbb" }), madeElsewhere: true };

    expect(judge([theirs], { worktrees: [main, worktree("A")] }).skipped).toEqual(["shop_dev_a clone /code/a"]);
    expect(judge([theirs], { worktrees: [main, worktree("a")] }).skipped).toEqual([]);
  });

  it("never takes the base, the snapshot, a backup or a shadow for one", () => {
    // With this base, the names of its backups start with the prefix of its branches.
    const own = defaultNamingForBase("shop_dev");
    const names = ["shop_dev", own.snapshotDbName, "shop_dev_bak_20260101000000"];

    expect(
      judge(
        names.map((name) => ({ ...db("x", "a"), name })),
        { naming: own }
      )
    ).toEqual({ orphans: [], skipped: [] });

    expect(judge([{ meta: { clonedAt: "x", shadowOf: "shop_dev_old" }, name: "shop_dev_old_shadow" }])).toEqual({
      orphans: [],
      skipped: [],
    });
  });

  it("skips a database while git has a record of its worktree, although the folder is gone", () => {
    const old = db("old", "a");
    const gone = worktree("old", { folder: "gone", token: token("a") });

    expect(judge([old], { worktrees: [main, gone] })).toEqual({ orphans: [], skipped: ["shop_dev_old unpruned /code/old"] });
    expect(judge([old], { worktrees: [main, { ...gone, token: null }] }).skipped).toEqual(["shop_dev_old unpruned /code/old"]);
    expect(judge([old], { worktrees: [main, { ...gone, folder: "absent" }] }).skipped).toEqual(["shop_dev_old absent /code/old"]);
  });

  it("skips one made in another clone, or before that was recorded, and one whose worktree is still there", () => {
    const old = db("old", "a");

    expect(judge([db("old", "a", { worktreeRepo: "repo_bbbbbbbbbbbb" })]).skipped).toEqual(["shop_dev_old clone /code/old"]);
    expect(judge([db("old", "a", { worktreeRepo: SEVERAL_REPOS })]).skipped).toEqual(["shop_dev_old clone"]);
    expect(judge([old], { repo: null }).skipped).toEqual(["shop_dev_old clone /code/old"]);
    expect(judge([db("old", "a", { worktreeRepo: undefined })]).skipped).toEqual(["shop_dev_old older"]);
    expect(judge([old], { folders: new Map([[old.name, "clone"]]) }).skipped).toEqual(["shop_dev_old clone /code/old"]);
    expect(judge([old], { folders: new Map([[old.name, "unreadable"]]) }).skipped).toEqual(["shop_dev_old unreadable /code/old"]);
  });

  it("skips what nothing shows was made for a worktree, like a database made by hand", () => {
    expect(judge([{ meta: {}, name: "shop_dev_test" }])).toEqual({ orphans: [], skipped: ["shop_dev_test unlinked"] });
    expect(judge([db("old", "a", { worktreeToken: undefined })]).skipped).toEqual(["shop_dev_old unlinked"]);
    expect(judge([db("old", "a", { worktreePath: undefined })]).skipped).toEqual(["shop_dev_old unlinked"]);

    // A name no base can have does not get in the way.
    expect(judge([{ meta: {}, name: "shop_dev_my-app" }, db("fork", "b", { clonedFrom: "shop_dev_old" })]).orphans).toEqual([
      "shop_dev_fork",
    ]);
  });

  it("skips the databases of a project whose names start with this one's prefix", () => {
    const tools = { ...db("x", "a", { clonedFrom: "shop_dev_tools_snapshot" }), name: "shop_dev_tools_dev_x" };
    const snapshot = { meta: { clonedFrom: "shop_dev_tools", snapshotAt: "2026-12-01T00:00:00.000Z" }, name: "shop_dev_tools_snapshot" };

    expect(judge([{ meta: { promotedFrom: "y" }, name: "shop_dev_tools" }, tools]).skipped).toEqual([
      "shop_dev_tools unlinked",
      "shop_dev_tools_dev_x project shop_dev_tools",
    ]);

    // Also when only its snapshot is left.
    expect(judge([snapshot, tools])).toEqual({
      orphans: [],
      skipped: ["shop_dev_tools_snapshot unlinked", "shop_dev_tools_dev_x project shop_dev_tools"],
    });

    // Its snapshot does not say what its base is, and a snapshot is no base itself.
    const { snapshotAt } = snapshot.meta;

    expect(judge([{ ...snapshot, meta: { snapshotAt }, name: "shop_dev_tools" }, tools]).orphans).toEqual(["shop_dev_tools_dev_x"]);
    // A branch of this project that is called tools/dev/x.
    const ours = { ...tools, meta: { ...tools.meta, clonedFrom: "shop_snapshot" } };

    expect(judge([{ meta: {}, name: "shop_dev_tools" }, ours]).orphans).toEqual(["shop_dev_tools_dev_x"]);
  });

  it("takes neither this project's own base nor a branch of it for another project", () => {
    const own = [
      { meta: {}, name: naming.baseDbName },
      { meta: { clonedFrom: naming.baseDbName, snapshotAt: "2026-12-01T00:00:00.000Z" }, name: naming.snapshotDbName },
    ];

    // Forks: they come from a branch and not from the snapshot, so their names have to tell.
    expect(judge([...own, db("fork", "b", { clonedFrom: "shop_dev_old" })]).orphans).toEqual(["shop_dev_fork"]);
    const branch = db("tools", "a");
    const fork = { ...db("x", "b", { clonedFrom: "shop_dev_old" }), name: "shop_dev_tools_dev_x" };

    expect(judge([...own, branch, fork]).orphans).toEqual(["shop_dev_tools", "shop_dev_tools_dev_x"]);
  });

  it("names the worktree that git has on record for it: the linked one first, else the one on its branch", () => {
    const old = db("old", "a");
    const moved = worktree("else", { folder: "gone", path: "/code/moved", token: token("a") });

    expect(judge([old], { worktrees: [{ ...main, branch: "old" }, moved] }).skipped).toEqual(["shop_dev_old unpruned /code/moved"]);
    const onStick = worktree("old", { folder: "absent", path: "/Volumes/stick/old" });

    expect(judge([old], { worktrees: [main, onStick] }).skipped).toEqual(["shop_dev_old absent /Volumes/stick/old"]);
  });

  it("skips one whose branch the primary checkout is on now", () => {
    expect(judge([db("old", "a")], { worktrees: [{ ...main, branch: "old" }] })).toEqual({
      orphans: [],
      skipped: ["shop_dev_old primary /code/shop"],
    });
  });

  it("leaves the database of a renamed branch to the worktree or the primary checkout that is on it", () => {
    const old = db("old", "a", { worktreeBranchId: "br_aaaaaaaaaaaa" });

    const localBranches = new Map([
      ["login", { ...NO_RECORD, ids: ["br_aaaaaaaaaaaa"] }],
      ["main", NO_RECORD],
    ]);

    expect(judge([old], { localBranches, worktrees: [main, worktree("login")] })).toEqual({ orphans: [], skipped: [] });
    expect(judge([old], { localBranches, worktrees: [{ ...main, branch: "login" }] }).skipped).toEqual(["shop_dev_old primary /code/shop"]);
    expect(judge([old], { localBranches }).orphans).toEqual(["shop_dev_old"]);
    // A new branch with the old name still keeps it from being dropped.
    expect(judge([old], { localBranches, worktrees: [main, worktree("old")] })).toEqual({ orphans: [], skipped: [] });
  });

  it("leaves a branch its database from the primary checkout while the branch is there, whatever is checked out", () => {
    const id = `br_aaaaaaaaaaaa@/code/shop/.git`;
    const made = db("search", "a", { worktreeBranchId: id, worktreePath: "/code/shop", worktreeToken: id });
    const record = { dbName: made.name, ids: [id], recordedAs: "search" };
    const branches = (...names: string[]) => new Map(names.map((name) => [name, name === "main" ? NO_RECORD : record]));

    expect(judge([made], { localBranches: branches("main", "search") })).toEqual({ orphans: [], skipped: [] });
    expect(judge([made], { localBranches: branches("main", "find") })).toEqual({ orphans: [], skipped: [] });
    expect(judge([made], { worktrees: [{ ...main, branch: "search", token: id }] })).toEqual({ orphans: [], skipped: [] });
    expect(judge([made], { localBranches: branches("main") })).toEqual({ orphans: [made.name], skipped: [] });
    // Two copies of a branch that is gone: one of them can be the one that uses it.
    expect(judge([made], { localBranches: branches("copy", "copy-2") })).toEqual({ orphans: [], skipped: [] });
    // Last used in a worktree that was removed: it is still what the branch has in the primary checkout.
    const used = db("search", "a", { worktreeBranchId: id });

    expect(judge([used], { localBranches: branches("main", "search") })).toEqual({ orphans: [], skipped: [] });
  });

  it("skips a pinned one and one that is in use", () => {
    expect(judge([db("a", "a", { protectedAt: "x" }), db("b", "b")], { connected: new Set(["shop_dev_b"]) })).toEqual({
      orphans: [],
      skipped: ["shop_dev_a pinned", "shop_dev_b in-use"],
    });
  });
});

describe("skipMessage", () => {
  it("says why, and where", () => {
    for (const reason of ["absent", "clone", "primary", "project", "switched", "unpruned", "unreadable"] as const) {
      expect(skipMessage(reason, "/code/old"), reason).toMatch(/\/code\/old\b/);
    }

    expect(skipMessage("clone", null)).toBe("another clone of the repo may use it too");
    expect(skipMessage("unpruned", "/code/old")).toContain("run `git worktree prune` first");

    for (const reason of ["older", "pinned", "unlinked"] as const) {
      expect(skipMessage(reason, null), reason).not.toContain("null");
    }
  });
});
