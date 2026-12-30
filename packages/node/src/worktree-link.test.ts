import { execFileSync } from "node:child_process";
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { type LocalBranches, NO_RECORD } from "@branchkit/core/branch-id";
import type { DbMeta } from "@branchkit/core/db-meta";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  ensureWorktreeToken,
  forgetBaseChoice,
  forgetBranchDb,
  forgetClone,
  linkContextAt,
  listLocalBranches,
  worktreeLinkAt,
  listWorktreesWithTokens,
  newWorktreeToken,
  readCloneRecords,
  readWorktreeIdentity,
  recordBaseChoice,
  recordBranchDb,
  recordedBranchDbs,
  releaseBranchDb,
  writeConfig,
} from "./worktree-link";

let dir: string;
let repo: string;
const { PATH } = process.env;

/**
 * Put a `git` first on the PATH that runs `script` and then the real one, for what only another git or disk answers.
 * `$*` has its arguments, `$HERE` is a folder it can write to.
 */
function wrapGit(script: string): void {
  const here = join(dir, "bin");
  const real = execFileSync("which", ["git"], { encoding: "utf8" }).trim();

  mkdirSync(here);
  writeFileSync(join(here, "git"), `#!/bin/sh\nHERE='${here}'\n${script}\nexec '${real}' "$@"\n`, { mode: 0o755 });
  process.env.PATH = `${here}:${PATH}`;
}

/** The local branches as they are listed, with these ids and no database in the primary checkout. */
const withIds = (branches: Record<string, string[]>): LocalBranches =>
  new Map(Object.entries(branches).map(([name, ids]) => [name, { ...NO_RECORD, ids }]));

function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8" }).trim();
}

beforeEach(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), "bk-link-")));
  repo = join(dir, "repo");
  execFileSync("git", ["init", "-q", "-b", "main", repo]);
  git(repo, "-c", "user.email=t@t", "-c", "user.name=t", "commit", "-q", "--allow-empty", "-m", "init");
});

afterEach(() => {
  process.env.PATH = PATH;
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
    expect((await linkContextAt(repo)).liveWorktrees).toEqual(new Map([[first.token, "jordy/abc"]]));

    git(wt, "branch", "-m", "jordy/abc", "jordy/eng-42");
    const moved = join(dir, "moved");

    git(repo, "worktree", "move", wt, moved);
    const after = await readWorktreeIdentity(moved);

    expect(after).toMatchObject({ branch: "jordy/eng-42", isPrimary: false, path: moved, token: first.token });
    expect(await ensureWorktreeToken(after)).toBe(after);

    rmSync(moved, { force: true, recursive: true });
    expect((await linkContextAt(repo)).liveWorktrees).toEqual(new Map());
    git(repo, "worktree", "prune");
    expect((await linkContextAt(repo)).liveWorktrees).toEqual(new Map());
  });

  it("ignores a token file with foreign content", async () => {
    const wt = join(dir, "wt");

    git(repo, "worktree", "add", "-q", wt, "-b", "feat");
    const identity = await readWorktreeIdentity(wt);

    writeFileSync(identity.tokenFile, "not-a-token\n");
    expect((await readWorktreeIdentity(wt)).token).toBeNull();
    expect((await linkContextAt(repo)).liveWorktrees).toEqual(new Map());
    expect((await ensureWorktreeToken(identity)).token).toBeNull();
    expect(readFileSync(identity.tokenFile, "utf8")).toBe("not-a-token\n");
  });

  it("reports no live tokens outside a repo", async () => {
    expect((await linkContextAt(dir)).liveWorktrees).toEqual(new Map());
  });
});

describe("a worktree's branch", () => {
  it("is the one it is rebasing", async () => {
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

    expect((await readWorktreeIdentity(wt)).branch).toBe("feat/b");
    expect((await linkContextAt(repo)).liveWorktrees.get(token ?? "")).toBe("feat/b");
    expect((await listWorktreesWithTokens(repo)).find((worktree) => worktree.path === wt)?.branch).toBe("feat/b");
  });

  it("is read when a tag has the same name, and before its first commit", async () => {
    const wt = join(dir, "wt");

    git(repo, "worktree", "add", "-q", wt, "-b", "rel");
    git(repo, "tag", "rel");
    expect((await readWorktreeIdentity(wt)).branch).toBe("rel");
    expect(await listLocalBranches(repo)).toEqual(withIds({ main: [], rel: [] }));
    git(wt, "switch", "-q", "--orphan", "empty");
    expect((await readWorktreeIdentity(wt)).branch).toBe("empty");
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
});

describe("branch ids", () => {
  const ID = /^br_[a-z2-7]{12}@.+\/repo\/\.git$/;
  const idsOf = async (branch: string): Promise<readonly string[] | undefined> => (await listLocalBranches(repo))?.get(branch)?.ids;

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
    expect(git(repo, "config", "--get-regexp", "branchkitid").split("\n")).toHaveLength(1);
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

  it("takes nothing else that is in the config for an id", async () => {
    git(repo, "config", "branch.main.branchkitid", "mine");
    git(repo, "config", "branch.main.branchkitdb", "app_dev_main main");
    expect((await listLocalBranches(repo))?.get("main")).toEqual({ dbName: "app_dev_main", ids: [], recordedAs: "main" });
    // Without one nothing ties the database to the branch, so that works on the base.
    expect(await readWorktreeIdentity(repo)).toMatchObject({ branchDb: null, token: null, worksOnBase: true });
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
    // Neither when git can't say.
    expect(await recordedBranchDbs(join(repo, "nowhere"))).toEqual(new Map());
  });

  it("remembers per branch that it stays on the base, until that is forgotten or it has a database", async () => {
    const choseBase = async (): Promise<boolean> => (await readWorktreeIdentity(repo)).choseBase;

    git(repo, "switch", "-q", "-c", "feature/a");
    expect(await choseBase()).toBe(false);
    await recordBaseChoice(repo);
    expect(await choseBase()).toBe(true);
    git(repo, "branch", "-m", "feature/login");
    expect(await choseBase()).toBe(true);
    await recordBranchDb(repo, "feature/login", [], A);
    expect(await choseBase()).toBe(false);
    await forgetBranchDb(repo, "feature/login");
    await forgetBaseChoice(repo);
    expect(await choseBase()).toBe(false);

    // Another branch, and none at all, have no choice of their own.
    await recordBaseChoice(repo);
    git(repo, "switch", "-q", "main");
    expect(await choseBase()).toBe(false);
    git(repo, "switch", "-q", "--detach");
    await recordBaseChoice(repo);
    await forgetBaseChoice(repo);
    expect(await choseBase()).toBe(false);
  });

  it("goes on without a record when it can't remember that", async () => {
    git(repo, "switch", "-q", "-c", "feature/a");
    chmodSync(join(repo, ".git"), 0o500);

    try {
      expect(await recordBaseChoice(repo)).toBe(false);
    } finally {
      chmodSync(join(repo, ".git"), 0o700);
    }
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
    // Packed, they count on every disk.
    git(repo, "pack-refs", "--all");
    expect((await readWorktreeIdentity(repo)).branch).toBe("Feat");
  });

  it("takes a branch for the one git lists, on a disk that ignores capitals", async () => {
    git(repo, "branch", "feat");
    git(repo, "symbolic-ref", "HEAD", "refs/heads/Feat");
    wrapGit('case "$*" in *"rev-parse --verify --quiet refs/heads/Feat"*) exit 0;; esac');
    expect((await readWorktreeIdentity(repo)).branch).toBe("feat");
  });

  it("tells two branches apart of which only the capitals differ", async () => {
    git(repo, "branch", "feat");
    git(repo, "pack-refs", "--all");
    git(repo, "branch", "Feat");

    for (const branch of ["feat", "Feat"]) {
      git(repo, "symbolic-ref", "HEAD", `refs/heads/${branch}`);
      expect((await readWorktreeIdentity(repo)).branch).toBe(branch);
    }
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

  it("waits while another process has the config, also with a git that gives up at once and speaks another language", async () => {
    wrapGit(`
case "$*" in *branchkitid*|*branchkitdb*) ;; *) exec '${execFileSync("which", ["git"], { encoding: "utf8" }).trim()}' "$@";; esac
case "$*" in *--get-regexp*) ;; *)
  if [ "$(ls "$HERE" | wc -l)" -lt 4 ]; then
    touch "$HERE/try$(ls "$HERE" | wc -l | tr -d ' ')"
    [ "$LC_ALL" = C ] && echo 'could not lock config file .git/config: File exists' >&2 || echo 'Datei existiert bereits' >&2
    exit 255
  fi;;
esac`);

    await recordBranchDb(repo, "main", [], A);
    expect(await recordedBranchDbs(repo)).toEqual(new Map([["main", A]]));
    expect(existsSync(join(dir, "bin", "try3"))).toBe(true);
  });

  it("writeConfig says whether it did, and does not wait for what will not change", async () => {
    expect(await writeConfig(repo, ["branchkit.a", "1"])).toBe(true);
    expect(git(repo, "config", "branchkit.a")).toBe("1");
    const start = Date.now();

    expect(await writeConfig(repo, ["not-a-key", "1"])).toBe(false);
    expect(Date.now() - start).toBeLessThan(900);
    writeFileSync(join(repo, ".git", "config.lock"), "");
    expect(await writeConfig(repo, ["branchkit.a", "2"])).toBe(false);
    expect(git(repo, "config", "branchkit.a")).toBe("1");
  });

  it("says so when it can't be recorded", async () => {
    writeFileSync(join(repo, ".git", "config.lock"), "");

    await expect(recordBranchDb(repo, "main", [], A)).rejects.toMatchObject({
      code: "GIT_CONFIG",
      message: expect.stringContaining("could not record the database of main in the git config"),
    });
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
    expect((await listWorktreesWithTokens(wt)).map(({ path }) => path)).toEqual([join(repo, "sub"), wt]);
    // Its worktree is still there when that folder is not.
    const { token } = await ensureWorktreeToken(await readWorktreeIdentity(wt));

    rmSync(join(repo, "sub"), { recursive: true });

    expect((await listWorktreesWithTokens(wt)).map((worktree) => [worktree.branch, worktree.choseBase, worktree.token])).toEqual([
      [expect.anything(), false, null],
      ["sub-wt", false, token],
    ]);
  });

  it("worktreeLinkAt links a worktree and nothing in the primary checkout", async () => {
    expect(await worktreeLinkAt(repo, [], "app_dev_feat")).toBeNull();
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
});

describe("all records of a clone", () => {
  it("are found and forgotten, and nothing else is", async () => {
    expect(await readCloneRecords(repo)).toEqual({ files: [], variables: [] });

    const linked = join(dir, "add-sale");

    git(repo, "worktree", "add", "-q", "-b", "add-sale", linked);
    git(repo, "config", "branch.main.description", "the main one");
    await ensureWorktreeToken(await readWorktreeIdentity(linked));
    await recordBranchDb(repo, "main", [], "app_dev_main");
    await recordBaseChoice(linked);
    const records = await readCloneRecords(linked);

    expect(records.files.length).toBeGreaterThan(0);
    expect(records.variables.length).toBeGreaterThan(0);
    await forgetClone(linked, records);
    expect(await readCloneRecords(repo)).toEqual({ files: [], variables: [] });
    expect(git(repo, "config", "branch.main.description")).toBe("the main one");
  });

  it("says so when git's config can't be written", async () => {
    await recordBranchDb(repo, "main", [], "app_dev_main");
    const records = await readCloneRecords(repo);

    writeFileSync(join(repo, ".git", "config.lock"), "");
    await expect(forgetClone(repo, records)).rejects.toMatchObject({ code: "GIT_CONFIG" });
  });
});
