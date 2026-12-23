import { execFileSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import type { DbMeta } from "@branchkit/core/db-meta";
import type { PgConnector, SqlClient } from "@branchkit/core/pg-ports";
import type { NamingConfig } from "@branchkit/core/worktree-naming";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  ensureWorktreeToken,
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
    expect(await listLocalBranches(repo)).toEqual(new Set(["main", "rel"]));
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
    expect(context.localBranches).toEqual(new Set(["feat", "main"]));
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

describe("link helpers", () => {
  it("worktreeLinkAt links a worktree and nothing in the primary checkout", async () => {
    const wt = join(dir, "wt");
    git(repo, "worktree", "add", "-q", wt, "-b", "feat");
    expect(await worktreeLinkAt(wt)).toMatchObject({
      worktreeBranch: "feat",
      worktreePath: wt,
      worktreeToken: expect.stringMatching(/^wt_/),
    });
    expect(await worktreeLinkAt(repo)).toBeNull();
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
