import { execFileSync } from "node:child_process";
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { holdersOf, type LocalBranches, NO_RECORD } from "@branchkit/core/branch-id";
import type { DbMeta } from "@branchkit/core/db-meta";
import type { PgConnector, SqlClient } from "@branchkit/core/pg-ports";
import type { NamingConfig } from "@branchkit/core/worktree-naming";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { getMainWorktreeRoot } from "./git";
import {
  ensureWorktreeToken,
  forgetBranchDb,
  linkContextAt,
  linkedDbFor,
  listedWorktreeDb,
  listLocalBranches,
  worktreeLinkAt,
  worktreeLinkState,
  listWorktreesWithTokens,
  liveWorktreeAdminDirs,
  liveWorktreeTokens,
  newWorktreeToken,
  readWorktreeIdentity,
  recordBranchDb,
  recordedBranchDbs,
  releaseBranchDb,
  resolveWorktreeDb,
} from "./worktree-link";

const NAMING: NamingConfig = {
  backupInfix: "_bak_",
  baseDbName: "app_development",
  devDbPrefix: "app_dev_",
  snapshotDbName: "app_snapshot",
};

let dir: string;
let repo: string;

/** The local branches as they are listed, with these ids and no database in the primary checkout. */
const withIds = (branches: Record<string, string[]>): LocalBranches =>
  new Map(Object.entries(branches).map(([name, ids]) => [name, { ...NO_RECORD, ids }]));

function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8" }).trim();
}

/** A connector answering only the catalog query resolveWorktreeDb runs. */
function catalog(dbs: Array<{ meta: DbMeta; name: string }>): PgConnector {
  return {
    withClient: (_db, fn) => {
      const client: SqlClient = {
        query: () => Promise.resolve({ rows: dbs.map((db) => ({ comment: JSON.stringify(db.meta), name: db.name })) }) as never,
      };
      return fn(client);
    },
  };
}

beforeEach(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), "bk-link-")));
  repo = join(dir, "repo");
  execFileSync("git", ["init", "-q", "-b", "main", repo]);
  git(repo, "-c", "user.email=t@t", "-c", "user.name=t", "commit", "-q", "--allow-empty", "-m", "init");
});

afterEach(() => {
  rmSync(dir, { force: true, recursive: true });
});

describe("worktree tokens", () => {
  it("generates the token shape", () => {
    expect(newWorktreeToken()).toMatch(/^wt_[a-z2-7]{12}$/);
  });

  it("never gives the primary checkout a token", async () => {
    const identity = await ensureWorktreeToken(await readWorktreeIdentity(repo));
    expect(identity).toMatchObject({ branch: "main", isPrimary: true, path: repo, token: null });
  });

  it("keeps a linked worktree's token across a branch rename and a move, and drops it on removal", async () => {
    const wt = join(dir, "wt");
    git(repo, "worktree", "add", "-q", wt, "-b", "jordy/abc");
    const first = await ensureWorktreeToken(await readWorktreeIdentity(wt));
    expect(first.token).not.toBeNull();
    expect(await liveWorktreeTokens(repo)).toEqual(new Map([[wt, first.token]]));
    expect(await liveWorktreeAdminDirs(repo)).toEqual(new Map([[wt, dirname(first.tokenFile)]]));

    git(wt, "branch", "-m", "jordy/abc", "jordy/eng-42");
    const moved = join(dir, "moved");
    git(repo, "worktree", "move", wt, moved);
    const after = await readWorktreeIdentity(moved);
    expect(after).toMatchObject({ branch: "jordy/eng-42", isPrimary: false, path: moved, token: first.token });
    expect(await ensureWorktreeToken(after)).toBe(after);

    rmSync(moved, { force: true, recursive: true });
    expect(await liveWorktreeTokens(repo)).toEqual(new Map());
    git(repo, "worktree", "prune");
    expect(await liveWorktreeTokens(repo)).toEqual(new Map());
  });

  it("ignores a token file with foreign content", async () => {
    const wt = join(dir, "wt");
    git(repo, "worktree", "add", "-q", wt, "-b", "feat");
    const identity = await readWorktreeIdentity(wt);
    writeFileSync(identity.tokenFile, "not-a-token\n");
    expect((await readWorktreeIdentity(wt)).token).toBeNull();
    expect(await liveWorktreeTokens(repo)).toEqual(new Map());
  });

  it("lists worktrees with their tokens", async () => {
    const wt = join(dir, "wt");
    git(repo, "worktree", "add", "-q", wt, "-b", "feat");
    const { token } = await ensureWorktreeToken(await readWorktreeIdentity(wt));
    expect(await listWorktreesWithTokens(repo)).toEqual([
      expect.objectContaining({ branch: "main", isMain: true, path: repo, token: null }),
      expect.objectContaining({ branch: "feat", isMain: false, path: wt, token }),
    ]);
  });

  it("reports no live tokens outside a repo", async () => {
    expect(await liveWorktreeTokens(dir)).toEqual(new Map());
  });
});

describe("resolveWorktreeDb", () => {
  it("finds a renamed worktree's database by its token", async () => {
    const wt = join(dir, "wt");
    git(repo, "worktree", "add", "-q", wt, "-b", "jordy/abc");
    const created = await resolveWorktreeDb({ connector: catalog([]), naming: NAMING, worktreePath: wt });
    expect(created.match).toEqual({ dbName: "app_dev_jordy_abc", kind: "new" });
    expect(created.link).toEqual({
      worktreeBranch: "jordy/abc",
      worktreePath: wt,
      worktreeRepo: created.identity.repo,
      worktreeToken: created.identity.token,
    });
    expect(created.identity.repo).toBe(`${readFileSync(join(repo, ".git", "branchkit-repo-id"), "utf8").trim()}@${join(repo, ".git")}`);
    expect(readFileSync(created.identity.tokenFile, "utf8").trim()).toBe(created.identity.token);

    git(wt, "branch", "-m", "jordy/eng-42");
    const dbs = [{ meta: { ...created.link } as DbMeta, name: "app_dev_jordy_abc" }];
    const again = await resolveWorktreeDb({ connector: catalog(dbs), naming: NAMING, worktreePath: wt });
    expect(again.match).toEqual({ dbName: "app_dev_jordy_abc", kind: "linked", renamedFrom: "jordy/abc" });
  });

  it("names a detached worktree after its directory", async () => {
    const wt = join(dir, "grok-7");
    git(repo, "worktree", "add", "-q", "--detach", wt);
    const resolved = await resolveWorktreeDb({ connector: catalog([]), naming: NAMING, worktreePath: wt });
    expect(resolved.match).toEqual({ dbName: "app_dev_wt_grok_7", kind: "new" });
    expect(resolved.link).not.toHaveProperty("worktreeBranch");
  });

  it("keeps a worktree on the database of the branch it is rebasing", async () => {
    const wt = join(dir, "wt");
    const commit = (file: string): void => {
      writeFileSync(join(wt, file), file);
      git(wt, "add", "-A");
      git(wt, "-c", "user.email=t@t", "-c", "user.name=t", "commit", "-q", "-m", file);
    };
    git(repo, "worktree", "add", "-q", wt, "-b", "feat/a");
    git(wt, "switch", "-q", "-c", "feat/b");
    commit("one");
    const { token } = await ensureWorktreeToken(await readWorktreeIdentity(wt));
    // Stops after replaying the commit: HEAD is detached while the rebase is in progress.
    expect(() =>
      execFileSync(
        "git",
        ["-C", wt, "-c", "user.email=t@t", "-c", "user.name=t", "rebase", "-q", "--force-rebase", "-x", "false", "main"],
        {
          stdio: "ignore",
        }
      )
    ).toThrow();
    expect(git(wt, "rev-parse", "--abbrev-ref", "HEAD")).toBe("HEAD");

    const dbs = ["feat/a", "feat/b"].map((branch) => ({
      meta: { worktreeBranch: branch, worktreeToken: token ?? "" },
      name: `app_dev_${branch.replace("/", "_")}`,
    }));
    const resolved = await resolveWorktreeDb({ connector: catalog(dbs), naming: NAMING, worktreePath: wt });
    expect(resolved.match).toMatchObject({ dbName: "app_dev_feat_b", kind: "linked" });
    expect((await linkContextAt(repo)).liveWorktrees.get(token ?? "")).toBe("feat/b");
    expect((await listWorktreesWithTokens(repo)).find((worktree) => worktree.path === wt)?.branch).toBe("feat/b");
  });

  it("reads the branch when a tag has the same name, and before its first commit", async () => {
    const wt = join(dir, "wt");
    git(repo, "worktree", "add", "-q", wt, "-b", "rel");
    git(repo, "tag", "rel");
    expect((await readWorktreeIdentity(wt)).branch).toBe("rel");
    expect(await listLocalBranches(repo)).toEqual(withIds({ main: [], rel: [] }));
    git(wt, "switch", "-q", "--orphan", "empty");
    expect((await readWorktreeIdentity(wt)).branch).toBe("empty");
  });

  it("returns no link in the primary checkout", async () => {
    const resolved = await resolveWorktreeDb({ connector: catalog([]), naming: NAMING, worktreePath: repo });
    expect(resolved.link).toBeNull();
    expect(resolved.match.dbName).toBe("app_dev_main");
  });
});

describe("link robustness", () => {
  it("keeps a token another process wrote first, and stays unlinked when the admin dir is read-only", async () => {
    const wt = join(dir, "wt");
    git(repo, "worktree", "add", "-q", wt, "-b", "feat");
    const identity = await readWorktreeIdentity(wt);
    writeFileSync(identity.tokenFile, "wt_bbbbbbbbbbbb\n");
    expect((await ensureWorktreeToken({ ...identity, token: null })).token).toBe("wt_bbbbbbbbbbbb");

    rmSync(identity.tokenFile);
    const adminDir = join(identity.tokenFile, "..");
    chmodSync(adminDir, 0o500);
    try {
      expect((await ensureWorktreeToken(identity)).token).toBeNull();
    } finally {
      chmodSync(adminDir, 0o700);
    }
  });

  it("waits for the id that another process is still writing", async () => {
    const wt = join(dir, "wt");
    git(repo, "worktree", "add", "-q", wt, "-b", "feat");
    const file = join(repo, ".git", "branchkit-repo-id");
    writeFileSync(file, "");
    const linked = ensureWorktreeToken(await readWorktreeIdentity(wt));
    setTimeout(() => writeFileSync(file, "repo_aaaaaaaaaaaa\n"), 15);

    expect((await linked).repo).toBe(`repo_aaaaaaaaaaaa@${join(repo, ".git")}`);
  });

  it("reads live worktrees and their branches, with relative gitdir paths too", async () => {
    const wt = join(dir, "wt");
    git(repo, "-c", "worktree.useRelativePaths=true", "worktree", "add", "-q", wt, "-b", "feat");
    const { token } = await ensureWorktreeToken(await readWorktreeIdentity(wt));
    const context = await linkContextAt(repo);
    expect([...context.liveWorktrees]).toEqual([[token, "feat"]]);
    expect(context.localBranches).toEqual(withIds({ feat: [], main: [] }));
  });

  it("listedWorktreeDb follows the link of a listed worktree, and has none when another holds its name", async () => {
    const a = join(dir, "a");
    const b = join(dir, "b");
    git(repo, "worktree", "add", "-q", a, "-b", "renamed");
    git(repo, "worktree", "add", "-q", b, "-b", "feat");
    const ta = (await ensureWorktreeToken(await readWorktreeIdentity(a))).token;
    const tb = (await ensureWorktreeToken(await readWorktreeIdentity(b))).token;
    const listed = await listWorktreesWithTokens(repo);
    const dbs = [
      { meta: { worktreeBranch: "gone", worktreeToken: ta as string }, name: "app_dev_feat" },
      { meta: { worktreeBranch: "feat", worktreeToken: tb as string }, name: "app_dev_other" },
    ];
    const target = (path: string) => listed.find((w) => w.path === path) as (typeof listed)[number];
    expect(await listedWorktreeDb(catalog(dbs), NAMING, listed, target(a))).toBe("app_dev_feat");
    expect(await listedWorktreeDb(catalog(dbs), NAMING, listed, target(b))).toBe("app_dev_other");
    expect(
      await listedWorktreeDb(
        catalog([]),
        NAMING,
        listed.map((w) => ({ ...w, token: null })),
        target(b)
      )
    ).toBe("app_dev_feat");
  });
});

describe("branch ids", () => {
  const ID = /^br_[a-z2-7]{12}@.+\/repo\/\.git$/;
  const idsOf = async (branch: string): Promise<readonly string[] | undefined> => (await listLocalBranches(repo))?.get(branch)?.ids;
  const config = (): string => readFileSync(join(repo, ".git", "config"), "utf8");

  it("gives a branch an id once, which git moves on a rename and removes with the branch", async () => {
    const wt = join(dir, "wt");
    git(repo, "worktree", "add", "-q", wt, "-b", "Feat/x.y");
    expect(await idsOf("Feat/x.y")).toEqual([]);
    const id = (await worktreeLinkAt(wt, [], "app_dev_feat"))?.worktreeBranchId as string;
    expect(id).toMatch(ID);
    expect((await worktreeLinkAt(wt, [], "app_dev_feat"))?.worktreeBranchId).toBe(id);

    git(wt, "branch", "-m", "login");
    expect(await listLocalBranches(repo)).toEqual(withIds({ login: [id], main: [] }));
    expect((await worktreeLinkAt(wt, [], "app_dev_feat"))?.worktreeBranchId).toBe(id);
    git(wt, "switch", "-q", "--detach");
    expect(await worktreeLinkAt(wt, [], "app_dev_feat")).not.toHaveProperty("worktreeBranchId");
    git(repo, "branch", "-q", "-D", "login");
    git(repo, "branch", "login");
    expect(await idsOf("login")).toEqual([]);
  });

  it("gives one to every branch when several worktrees are linked at once", async () => {
    const branches = Array.from({ length: 6 }, (_, index) => `b${index}`);
    for (const branch of branches) {
      git(repo, "worktree", "add", "-q", join(dir, branch), "-b", branch);
    }
    const links = await Promise.all([...branches, "b0"].map((branch) => worktreeLinkAt(join(dir, branch), [], `app_dev_${branch}`)));
    const now = await listLocalBranches(repo);
    for (const link of links) {
      expect(now?.get(link?.worktreeBranch ?? "")?.ids).toContain(link?.worktreeBranchId);
    }
  });

  it("gives a branch made with `git branch -c` its own, unless the one it was made from was renamed since", async () => {
    git(repo, "branch", "feat");
    const wt = join(dir, "wt");
    git(repo, "worktree", "add", "-q", wt, "feat");
    const meta = (await worktreeLinkAt(wt, [], "app_dev_feat")) as DbMeta;
    const dbs = [{ meta, name: "app_dev_feat" }];
    git(repo, "branch", "-c", "feat", "copy");
    const copy = join(dir, "copy");
    git(repo, "worktree", "add", "-q", copy, "copy");
    const id = meta.worktreeBranchId as string;
    expect(await idsOf("copy")).toEqual([id]);

    git(repo, "branch", "-m", "feat", "login");
    // Either can be the renamed one: both keep the id.
    expect(await worktreeLinkAt(copy, dbs, "app_dev_copy")).not.toHaveProperty("worktreeBranchId");
    expect([await idsOf("copy"), await idsOf("login")]).toEqual([[id], [id]]);

    git(repo, "branch", "-m", "login", "feat");
    const own = (await worktreeLinkAt(copy, dbs, "app_dev_copy"))?.worktreeBranchId as string;
    expect(own).toMatch(ID);
    expect(own).not.toBe(id);
    expect([await idsOf("copy"), await idsOf("feat")]).toEqual([[own], [id]]);
  });

  it("has other ids in a copy of the repository", async () => {
    const wt = join(dir, "wt");
    git(repo, "worktree", "add", "-q", wt, "-b", "feat");
    const id = (await worktreeLinkAt(wt, [], "app_dev_feat"))?.worktreeBranchId as string;
    const copy = join(dir, "copied");
    cpSync(repo, copy, { recursive: true });
    const [copied] = (await listLocalBranches(copy))?.get("feat")?.ids ?? [];
    expect(copied.split("@")[0]).toBe(id.split("@")[0]);
    expect(copied).not.toBe(id);
  });

  it("listedWorktreeDb finds a renamed branch's database while no worktree has a token", async () => {
    const wt = join(dir, "wt");
    git(repo, "worktree", "add", "-q", wt, "-b", "feat");
    const dbs = [{ meta: (await worktreeLinkAt(wt, [], "app_dev_feat")) as DbMeta, name: "app_dev_feat" }];
    git(repo, "worktree", "remove", wt);
    git(repo, "branch", "-m", "feat", "login");
    git(repo, "worktree", "add", "-q", wt, "login");
    const listed = await listWorktreesWithTokens(repo);
    const target = listed.find((worktree) => worktree.path === wt) as (typeof listed)[number];
    expect(await listedWorktreeDb(catalog(dbs), NAMING, listed, target)).toBe("app_dev_feat");
  });

  it("goes on without one while the config can't be written", async () => {
    const wt = join(dir, "wt");
    git(repo, "worktree", "add", "-q", wt, "-b", "feat");
    writeFileSync(join(repo, ".git", "config.lock"), "");
    const link = await worktreeLinkAt(wt, [], "app_dev_feat");
    expect(link).toMatchObject({ worktreeBranch: "feat", worktreeToken: expect.stringMatching(/^wt_/) });
    expect(link).not.toHaveProperty("worktreeBranchId");
    rmSync(join(repo, ".git", "config.lock"));

    chmodSync(join(repo, ".git"), 0o500);
    try {
      expect(await worktreeLinkAt(wt, [], "app_dev_feat")).not.toHaveProperty("worktreeBranchId");
    } finally {
      chmodSync(join(repo, ".git"), 0o700);
    }
  });

  it("resolveWorktreeDb gives one only to a branch that has a database, and says when that lacks it", async () => {
    const wt = join(dir, "wt");
    git(repo, "worktree", "add", "-q", wt, "-b", "feat");
    const resolve = (meta?: DbMeta) =>
      resolveWorktreeDb({ connector: catalog(meta ? [{ meta, name: "app_dev_feat" }] : []), naming: NAMING, worktreePath: wt });

    const { link } = await resolve();
    expect(link).not.toHaveProperty("worktreeBranchId");
    expect(config()).not.toContain("branchkitid");
    // Linked on a detached HEAD: it goes with the worktree, whatever branch that is on.
    expect(await resolve({ worktreeToken: link?.worktreeToken })).toMatchObject({ lacksBranchId: false, match: { kind: "linked" } });
    expect(config()).not.toContain("branchkitid");

    // Made by an older version.
    const older = await resolve({ ...link });
    expect(older).toMatchObject({ lacksBranchId: true, link: { worktreeBranchId: expect.stringMatching(ID) } });
    expect(await resolve({ ...older.link })).toMatchObject({ lacksBranchId: false, link: older.link });
  });
});

describe("a branch with a database of its own in the primary checkout", () => {
  const ID = /^br_[a-z2-7]{12}@.+\/repo\/\.git$/;
  const A = "app_dev_feature_a";

  it("is known by its id there, also after a rename, until it is forgotten or the branch is deleted", async () => {
    git(repo, "switch", "-q", "-c", "feature/a");
    expect(await readWorktreeIdentity(repo)).toMatchObject({ branchDb: null, token: null });
    await recordBranchDb(repo, "feature/a", [], A);

    const identity = await readWorktreeIdentity(repo);
    expect(identity).toMatchObject({ branch: "feature/a", branchDb: A, isPrimary: true, token: expect.stringMatching(ID) });
    expect(await worktreeLinkAt(repo, [], A)).toEqual({
      worktreeBranch: "feature/a",
      worktreeBranchId: identity.token,
      worktreePath: repo,
      worktreeRepo: expect.stringMatching(/^repo_/),
      worktreeToken: identity.token,
    });
    expect(await listWorktreesWithTokens(repo)).toEqual([expect.objectContaining({ branch: "feature/a", token: identity.token })]);

    git(repo, "branch", "-m", "feature/login");
    expect(await readWorktreeIdentity(repo)).toMatchObject({ branch: "feature/login", branchDb: A, token: identity.token });
    git(repo, "switch", "-q", "main");
    expect(await readWorktreeIdentity(repo)).toMatchObject({ branchDb: null, token: null });
    expect(await recordedBranchDbs(repo)).toEqual(new Map([["feature/login", A]]));
    expect((await listLocalBranches(repo))?.get("feature/login")).toEqual({
      dbName: A,
      ids: [identity.token],
      recordedAs: "feature/a",
    });

    await forgetBranchDb(repo, "feature/login");
    expect(await recordedBranchDbs(repo)).toEqual(new Map());
    await recordBranchDb(repo, "feature/login", [], A);
    git(repo, "branch", "-q", "-D", "feature/login");
    expect(await recordedBranchDbs(repo)).toEqual(new Map());
  });

  it("goes by the capitals that git stored the branch with, where the disk ignores them", async () => {
    git(repo, "branch", "feat/other");
    git(repo, "switch", "-q", "-c", "Feat/a");
    const stored = git(repo, "for-each-ref", "--ignore-case", "--format=%(refname:lstrip=2)", "refs/heads/feat/a");
    await recordBranchDb(repo, "Feat/a", [], A);
    expect(await readWorktreeIdentity(repo)).toMatchObject({ branch: stored });

    await forgetBranchDb(repo, "Feat/a");
    await recordBranchDb(repo, stored, [], A);
    expect(await readWorktreeIdentity(repo)).toMatchObject({ branch: stored, branchDb: A });
    git(repo, "switch", "-q", "main");
    expect((await listLocalBranches(repo))?.get(stored)).toMatchObject({ dbName: A, ids: [expect.any(String)] });
    expect((await listWorktreesWithTokens(repo)).map(({ branch }) => branch)).toEqual(["main"]);
  });

  it("does not take a branch without commits for another one, where capitals count", async () => {
    git(repo, "branch", "feat");
    git(repo, "symbolic-ref", "HEAD", "refs/heads/Feat");
    const isSame = existsSync(join(repo, ".git", "refs", "heads", "Feat"));
    expect((await readWorktreeIdentity(repo)).branch).toBe(isSame ? "feat" : "Feat");
  });

  it("keeps its link during a rebase, and has none on a detached HEAD", async () => {
    git(repo, "switch", "-q", "-c", "feature/a");
    await recordBranchDb(repo, "feature/a", [], A);
    const { token } = await readWorktreeIdentity(repo);
    git(repo, "switch", "-q", "--detach");
    expect(await readWorktreeIdentity(repo)).toMatchObject({ branch: null, branchDb: null, token: null });
    expect(await listWorktreesWithTokens(repo)).toEqual([expect.objectContaining({ branch: null, token: null })]);

    mkdirSync(join(repo, ".git", "rebase-merge"));
    writeFileSync(join(repo, ".git", "rebase-merge", "head-name"), "refs/heads/feature/a\n");
    expect(await readWorktreeIdentity(repo)).toMatchObject({ branch: "feature/a", branchDb: A, token });
    expect(await listWorktreesWithTokens(repo)).toEqual([expect.objectContaining({ branch: "feature/a", token })]);
  });

  it("does not share it with a copy of the branch that gets its own", async () => {
    git(repo, "switch", "-q", "-c", "feature/a");
    await recordBranchDb(repo, "feature/a", [], A);
    const link = await worktreeLinkAt(repo, [], A);
    git(repo, "branch", "-c", "copy");
    git(repo, "switch", "-q", "copy");
    const dbs = [{ meta: { ...link }, name: A }];
    expect(await readWorktreeIdentity(repo)).toMatchObject({ branch: "copy", branchDb: null, token: null });

    await recordBranchDb(repo, "copy", dbs, "app_dev_copy");
    const { branchDb, token } = await readWorktreeIdentity(repo);
    expect(branchDb).toBe("app_dev_copy");
    expect(token).toMatch(ID);
    expect(token).not.toBe(link?.worktreeToken);
  });

  it("goes with a renamed branch, and not with a copy of that, from the first command on either", async () => {
    git(repo, "switch", "-q", "-c", "feature/a");
    await recordBranchDb(repo, "feature/a", [], A);
    const dbs = [{ meta: { ...(await worktreeLinkAt(repo, [], A)) }, name: A }];
    git(repo, "branch", "-m", "feature/login");
    git(repo, "branch", "-c", "copy");
    const holders = async (): Promise<string[]> => holdersOf(A, (await readWorktreeIdentity(repo)).records);
    expect(await holders()).toEqual(["feature/login", "copy"]);

    const { link, match } = await resolveWorktreeDb({ connector: catalog(dbs), naming: NAMING, worktreePath: repo });
    expect(match).toMatchObject({ dbName: A, renamedFrom: "feature/a" });
    expect(link).toMatchObject({ worktreeBranch: "feature/login", worktreeBranchId: link?.worktreeToken });
    expect(await holders()).toEqual(["feature/login"]);
    expect(git(repo, "config", "--get-regexp", "branchkitdb")).toBe(`branch.feature/login.branchkitdb ${A} feature/login`);
  });

  it("is the owner's alone once its copies are released, and nobody's when it was dropped", async () => {
    git(repo, "branch", "feature/a");
    await recordBranchDb(repo, "feature/a", [], A);
    git(repo, "branch", "-c", "feature/a", "copy");
    git(repo, "branch", "other");
    await recordBranchDb(repo, "other", [], "app_dev_other");
    expect((await recordedBranchDbs(repo)).get("copy")).toBe(A);

    await releaseBranchDb(repo, A, "feature/a");
    expect(Object.fromEntries(await recordedBranchDbs(repo))).toEqual({ "feature/a": A, other: "app_dev_other" });
    await releaseBranchDb(repo, A);
    expect(Object.fromEntries(await recordedBranchDbs(repo))).toEqual({ other: "app_dev_other" });
  });

  it("goes by the folder that a submodule is checked out in, which git lists as its git dir", async () => {
    git(repo, "-c", "protocol.file.allow=always", "submodule", "add", "-q", repo, "sub");
    const sub = join(repo, "sub");
    git(sub, "switch", "-q", "-c", "feature/a");
    await recordBranchDb(sub, "feature/a", [], A);
    const { path, token } = await readWorktreeIdentity(sub);
    expect(path).toBe(sub);
    expect(await listWorktreesWithTokens(sub)).toEqual([expect.objectContaining({ branch: "feature/a", isMain: true, token })]);
  });

  it("says so when it can't be recorded", async () => {
    writeFileSync(join(repo, ".git", "config.lock"), "");
    await expect(recordBranchDb(repo, "main", [], A)).rejects.toThrow("could not record the database of main in the git config");
  });
});

describe("link helpers", () => {
  it("reads a bare repository, whose worktrees keep theirs", async () => {
    const bare = join(dir, "bare.git");
    git(dir, "clone", "-q", "--bare", repo, bare);
    const wt = join(dir, "wt");
    git(bare, "worktree", "add", "-q", wt, "-b", "feat");
    const { token } = await ensureWorktreeToken(await readWorktreeIdentity(wt));

    expect(await readWorktreeIdentity(bare)).toMatchObject({ branch: null, commonDir: bare, isPrimary: true, path: bare, token: null });
    expect((await listWorktreesWithTokens(bare)).map((worktree) => [worktree.path, worktree.branch, worktree.token])).toEqual([
      [bare, null, null],
      [wt, "feat", token],
    ]);
  });

  it("knows the folder of a submodule, which git lists as its git dir", async () => {
    git(repo, "-c", "protocol.file.allow=always", "submodule", "add", "-q", repo, "sub");
    const wt = join(dir, "sub-wt");
    git(join(repo, "sub"), "worktree", "add", "-q", wt);
    expect(await getMainWorktreeRoot(wt)).toBe(join(repo, "sub"));
    expect((await listWorktreesWithTokens(wt)).map(({ path }) => path)).toEqual([join(repo, "sub"), wt]);
  });

  it("worktreeLinkAt links a worktree and nothing in the primary checkout", async () => {
    const wt = join(dir, "wt");
    git(repo, "worktree", "add", "-q", wt, "-b", "feat");
    expect(await worktreeLinkAt(wt, [], "app_dev_feat")).toMatchObject({
      worktreeBranch: "feat",
      worktreePath: wt,
      worktreeToken: expect.stringMatching(/^wt_/),
    });
    expect(await worktreeLinkAt(repo, [], "app_dev_feat")).toBeNull();
  });

  it("worktreeLinkState never throws, and reports no token outside a repo", async () => {
    const state = await worktreeLinkState(join(dir, "nope"));
    expect(state.identity.token).toBeNull();
    expect(state.context.liveWorktrees.size).toBe(0);
    expect(await listLocalBranches(join(dir, "nope"))).toBeUndefined();
  });

  it("linkedDbFor records the link, but not for an explicit branch override", async () => {
    const wt = join(dir, "wt");
    git(repo, "worktree", "add", "-q", wt, "-b", "feat");
    const state = await worktreeLinkState(wt);
    expect(linkedDbFor(state, [], "feat", NAMING).link).toMatchObject({ worktreeBranch: "feat" });
    expect(linkedDbFor(state, [], "feat", NAMING, "other")).toMatchObject({ dbName: "app_dev_other", link: null });
  });

  it("skips admin dirs whose worktree is gone or whose records are unreadable", async () => {
    const wt = join(dir, "wt");
    const gone = join(dir, "gone");
    git(repo, "worktree", "add", "-q", wt, "-b", "feat");
    git(repo, "worktree", "add", "-q", "--detach", gone);
    await ensureWorktreeToken(await readWorktreeIdentity(wt));
    await ensureWorktreeToken(await readWorktreeIdentity(gone));
    rmSync(gone, { force: true, recursive: true });
    rmSync(join(repo, ".git", "worktrees", "wt", "HEAD"));
    expect((await linkContextAt(repo)).liveWorktrees.size).toBe(0);
  });

  it("listedWorktreeDb returns null for a detached worktree while nothing is linked", async () => {
    const target = { branch: null, head: "x", isMain: false, path: "/w/d" };
    expect(await listedWorktreeDb(catalog([]), NAMING, [target], target)).toBeNull();
  });
});
