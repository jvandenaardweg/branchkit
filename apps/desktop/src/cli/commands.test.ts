import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readdir, readFile, realpath, rename, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { NO_RECORD } from "@branchkit/core/branch-id";
import { isRefusalError } from "@branchkit/core/errors";
import type { PgConnector } from "@branchkit/core/pg-ports";
import { cutDbNameFor } from "@branchkit/core/worktree-naming";
import { worktreeLinkState } from "@branchkit/node/checkout";
import { worktreeLinkAt } from "@branchkit/node/worktree-link";
import { describe, expect, it } from "vitest";

import { runCreate, runDrop, runEnsure, runList, runPromote, runRemoved, runStatus } from "./commands";
import { DEFAULT_DEPS } from "./commands-base";
import type { CliContext } from "./context";
import { collectPrint, entry, fakeDeps, seedServer, seedWorktreeDb } from "./testing";

async function tmpWorktree(): Promise<string> {
  return mkdtemp(join(tmpdir(), "branchkit-cli-cmd-"));
}

describe("runEnsure", () => {
  it("clones from the snapshot and writes the env file into the worktree", async () => {
    const { deps, pg } = fakeDeps();

    seedServer(pg);
    const wt = await tmpWorktree();
    const { print, lines } = collectPrint();

    await runEnsure({ worktree: wt, json: false }, deps, print);

    expect(pg.dbs.has("app_wt_feature_foo")).toBe(true);
    expect(pg.comments.get("app_wt_feature_foo")).toMatchObject({ clonedFrom: "app_snap" });
    expect(await readFile(join(wt, ".env.local"), "utf8")).toContain("DATABASE_URL=postgres://u@h/app_wt_feature_foo");
    expect(lines).toEqual(["database: app_wt_feature_foo", `env: ${join(wt, ".env.local")}`]);
  });

  it("provisions the shadow DB when the project opted in", async () => {
    const { deps, pg } = fakeDeps({
      entry: entry({ provisioning: { autoDrop: false, autoEnsure: false, notifyOnSuccess: true, shadowDb: true } }),
    });

    seedServer(pg);
    const wt = await tmpWorktree();

    await runEnsure({ worktree: wt, json: false }, deps, () => {});

    expect(pg.dbs.has("app_wt_feature_foo_shadow")).toBe(true);
    expect(await readFile(join(wt, ".env.local"), "utf8")).toContain("SHADOW_DATABASE_URL=");
  });

  it("emits a single JSON object with --json", async () => {
    const { deps, pg } = fakeDeps();

    seedServer(pg);
    const wt = await tmpWorktree();
    const { print, lines } = collectPrint();

    await runEnsure({ worktree: wt, json: true }, deps, print);

    expect(lines).toHaveLength(1);
    expect(JSON.parse(lines[0])).toMatchObject({ dbName: "app_wt_feature_foo" });
  });

  it("--fresh refreshes the snapshot from base before cloning", async () => {
    const { deps, pg } = fakeDeps();

    seedServer(pg);
    const wt = await tmpWorktree();

    await runEnsure({ fresh: true, json: false, worktree: wt }, deps, () => {});

    expect(pg.dumps).toEqual([{ from: "app_dev", to: "app_snap_next" }]);
    expect(pg.dbs.has("app_wt_feature_foo")).toBe(true);
  });

  it("--fresh leaves the snapshot alone when the database already exists (nothing is cloned)", async () => {
    const { deps, pg } = fakeDeps();

    seedServer(pg);
    pg.dbs.add("app_wt_feature_foo");
    pg.comments.set("app_wt_feature_foo", { clonedFrom: "app_snap" });
    const wt = await tmpWorktree();

    await runEnsure({ fresh: true, json: false, worktree: wt }, deps, () => {});

    expect(pg.dumps).toEqual([]);
  });

  it("provisions the database linked to the worktree after its branch was renamed, and records the link", async () => {
    const token = "wt_aaaaaaaaaaaa";
    const { deps, pg } = fakeDeps({ branch: "feature/renamed", link: { liveTokens: [token], token } });

    seedServer(pg);
    pg.dbs.add("app_wt_feature_foo");
    pg.comments.set("app_wt_feature_foo", { clonedFrom: "app_snap", worktreeBranch: "feature/foo", worktreeToken: token });
    const wt = await tmpWorktree();

    await runEnsure({ worktree: wt, json: false }, deps, () => {});

    expect(pg.dbs.has("app_wt_feature_renamed")).toBe(false);

    expect(pg.comments.get("app_wt_feature_foo")).toMatchObject({
      worktreeBranch: "feature/renamed",
      worktreePath: wt,
      worktreeToken: token,
    });
  });

  it("refuses a detached HEAD worktree", async () => {
    const { deps } = fakeDeps({ branch: null });

    await expect(runEnsure({ worktree: "/wt", json: false }, deps, () => {})).rejects.toThrow(/detached HEAD/);
  });

  it("resolves the branch from the single porcelain listing (no per-target lookup)", async () => {
    const wt = await tmpWorktree();

    // The porcelain names a DIFFERENT branch than the fake branch resolver —
    // the listing must win, proving no second git process resolved the branch.
    const { deps, pg } = fakeDeps({
      branch: "wrong-branch",
      gitResults: {
        "worktree list --porcelain": `worktree /repo\nbranch refs/heads/main\n\nworktree ${wt}\nbranch refs/heads/from-porcelain\n\n`,
      },
    });

    seedServer(pg);

    await runEnsure({ worktree: wt, json: false }, deps, () => {});

    expect(pg.dbs.has("app_wt_from_porcelain")).toBe(true);
  });

  it("refuses a worktree the porcelain lists as detached", async () => {
    const wt = await tmpWorktree();

    const { deps } = fakeDeps({
      gitResults: { "worktree list --porcelain": `worktree /repo\nbranch refs/heads/main\n\nworktree ${wt}\nHEAD abc\n\n` },
    });

    await expect(runEnsure({ worktree: wt, json: false }, deps, () => {})).rejects.toThrow(/detached HEAD/);
  });

  it("prints only the database name when injection is display-only (no env file written)", async () => {
    const { deps, pg } = fakeDeps({ entry: entry({ injection: { mode: "display" } }) });

    seedServer(pg);
    const wt = await tmpWorktree();
    const { print, lines } = collectPrint();

    await runEnsure({ worktree: wt, json: false }, deps, print);

    expect(lines).toEqual(["database: app_wt_feature_foo"]);
  });
});

describe("runRemoved", () => {
  it("goes by the token, not a recorded path, while the worktree directory exists", async () => {
    const { deps, pg } = fakeDeps({ branch: "feature/foo", link: { liveTokens: ["wt_bbbbbbbbbbbb"], token: null }, paths: ["/wt"] });

    seedWorktreeDb(pg);
    pg.dbs.add("app_wt_other");
    pg.comments.set("app_wt_other", { worktreePath: "/wt", worktreeToken: "wt_bbbbbbbbbbbb" });

    await runRemoved({ worktree: "/wt" }, deps);

    expect(pg.comments.get("app_wt_other")?.worktreeRemovedAt).toBeUndefined();
    expect(pg.comments.get("app_wt_feature_foo")?.worktreeRemovedAt).toBeTruthy();
  });

  it("finds the removed worktree's database by its link, whatever the branch is called now", async () => {
    const { deps, pg } = fakeDeps({
      branch: "something-else",
      link: { liveTokens: ["wt_aaaaaaaaaaaa"], token: "wt_aaaaaaaaaaaa" },
      paths: ["/wt"],
    });

    pg.dbs.add("app_wt_jordy_abc");
    pg.comments.set("app_wt_jordy_abc", { clonedAt: "2026-01-01T00:00:00.000Z", worktreePath: "/wt", worktreeToken: "wt_aaaaaaaaaaaa" });

    await runRemoved({ worktree: "/wt" }, deps);

    expect(pg.comments.get("app_wt_jordy_abc")?.worktreeRemovedAt).toBeTruthy();
  });

  it("marks (default policy) and keeps the database", async () => {
    const { deps, pg } = fakeDeps({ paths: ["/wt"] });

    seedWorktreeDb(pg);

    await runRemoved({ worktree: "/wt" }, deps);

    expect(pg.dbs.has("app_wt_feature_foo")).toBe(true);
    expect(pg.comments.get("app_wt_feature_foo")).toMatchObject({ clonedFrom: "app_snap" });
    expect(pg.comments.get("app_wt_feature_foo")?.worktreeRemovedAt).toBeTruthy();
  });

  it("--json reports what it did on stdout, and prints nothing without it", async () => {
    const { deps, pg } = fakeDeps({ paths: ["/wt"] });

    seedWorktreeDb(pg);
    const json = collectPrint();

    await runRemoved({ json: true, worktree: "/wt" }, deps, json.print);
    expect(json.lines.map((l) => JSON.parse(l))).toEqual([{ action: "marked", dbName: "app_wt_feature_foo" }]);

    const plain = collectPrint();

    await runRemoved({ worktree: "/wt" }, deps, plain.print);
    expect(plain.lines).toEqual([]);
  });

  it("drops (with its shadow) when the project opted into autoDrop", async () => {
    const { deps, pg } = fakeDeps({
      paths: ["/wt"],
      entry: entry({ provisioning: { autoDrop: true, autoEnsure: false, notifyOnSuccess: true, shadowDb: true } }),
    });

    seedWorktreeDb(pg);
    pg.dbs.add("app_wt_feature_foo_shadow");
    pg.comments.set("app_wt_feature_foo_shadow", { shadowOf: "app_wt_feature_foo" });

    await runRemoved({ worktree: "/wt" }, deps);

    expect(pg.dbs.has("app_wt_feature_foo")).toBe(false);
    expect(pg.dbs.has("app_wt_feature_foo_shadow")).toBe(false);
  });

  it("marks instead of dropping when the database is pinned", async () => {
    const { deps, pg } = fakeDeps({
      paths: ["/wt"],
      entry: entry({ provisioning: { autoDrop: true, autoEnsure: false, notifyOnSuccess: true, shadowDb: false } }),
    });

    pg.dbs.add("app_wt_feature_foo");
    pg.comments.set("app_wt_feature_foo", { clonedAt: "x", protectedAt: "2026-01-01T00:00:00.000Z" });

    await runRemoved({ worktree: "/wt" }, deps);

    expect(pg.dbs.has("app_wt_feature_foo")).toBe(true);
    expect(pg.comments.get("app_wt_feature_foo")?.worktreeRemovedAt).toBeTruthy();
  });

  it("keeps a database with rows that a merge left only there, and marks it", async () => {
    const { deps, pg } = fakeDeps({
      paths: ["/wt"],
      entry: entry({ provisioning: { autoDrop: true, autoEnsure: false, notifyOnSuccess: true, shadowDb: false } }),
    });

    pg.dbs.add("app_wt_feature_foo");
    pg.comments.set("app_wt_feature_foo", { clonedAt: "x", leftBehind: "2" });

    await runRemoved({ worktree: "/wt" }, deps);

    expect(pg.dbs.has("app_wt_feature_foo")).toBe(true);
    expect(pg.comments.get("app_wt_feature_foo")?.worktreeRemovedAt).toBeTruthy();
  });

  it("marks instead of dropping a database branchkit did not clone (no provenance)", async () => {
    const { deps, pg } = fakeDeps({
      paths: ["/wt"],
      entry: entry({ provisioning: { autoDrop: true, autoEnsure: false, notifyOnSuccess: true, shadowDb: false } }),
    });

    pg.dbs.add("app_wt_feature_foo"); // user-made: no comment

    await runRemoved({ worktree: "/wt" }, deps);

    expect(pg.dbs.has("app_wt_feature_foo")).toBe(true);
    expect(pg.comments.get("app_wt_feature_foo")?.worktreeRemovedAt).toBeTruthy();
  });

  const AUTO_DROP = entry({ provisioning: { autoDrop: true, autoEnsure: false, notifyOnSuccess: true, shadowDb: false } });
  const [MINE, THEIRS] = ["wt_aaaaaaaaaaaa", "wt_bbbbbbbbbbbb"];

  it("leaves the database of another worktree alone, also when that one is on another branch by now", async () => {
    const { deps, pg } = fakeDeps({ entry: AUTO_DROP, link: { liveTokens: [MINE, THEIRS], token: MINE }, paths: ["/wt"] });

    seedWorktreeDb(pg);
    pg.comments.set("app_wt_feature_foo", { clonedAt: "x", worktreePath: "/other", worktreeToken: THEIRS });
    const { lines, print } = collectPrint();

    await runRemoved({ json: true, worktree: "/wt" }, deps, print);

    expect(pg.dbs.has("app_wt_feature_foo")).toBe(true);
    expect(JSON.parse(lines[0])).toEqual({ action: "kept", dbName: "app_wt_feature_foo", reason: "claimed by a live worktree" });
  });

  it("leaves the database alone while its branch is being rebased in another worktree", async () => {
    const { deps, pg } = fakeDeps({
      branch: "other",
      entry: AUTO_DROP,
      gitResults: { "worktree list": "worktree /repo\nHEAD a\nbranch refs/heads/main\n\nworktree /wt2\nHEAD b\ndetached\n" },
      paths: ["/wt", "/wt2"],
    });

    deps.getRebasingBranch = (path) => Promise.resolve(path === "/wt2" ? "feature/foo" : null);

    deps.linkState = (path) =>
      Promise.resolve({
        context: { liveWorktrees: new Map([[MINE, "other"]]) },
        identity: { branch: "other", path, token: MINE },
      });

    pg.dbs.add("app_wt_feature_foo");

    pg.comments.set("app_wt_feature_foo", {
      clonedAt: "x",
      worktreeBranch: "feature/foo",
      worktreePath: "/wt",
      worktreeToken: MINE,
    });

    await runRemoved({ worktree: "/wt" }, deps);

    expect(pg.dbs.has("app_wt_feature_foo")).toBe(true);
    expect(pg.comments.get("app_wt_feature_foo")?.worktreeRemovedAt).toBeUndefined();
  });

  it("reads the branch of a rebase without writing anything in that worktree", async () => {
    const root = await realpath(await tmpWorktree());

    const git = (...args: string[]): string =>
      execFileSync("git", ["-C", root, "-c", "user.email=t@t", "-c", "user.name=t", ...args], { encoding: "utf8" });

    git("init", "-q", "-b", "main");
    git("commit", "-q", "--allow-empty", "-m", "one");
    const wt = join(root, "wt");

    git("worktree", "add", "-q", "-b", "feature/foo", wt);
    const adminDir = join(root, ".git", "worktrees", "wt");

    git("-C", wt, "checkout", "-q", "--detach");
    expect(await DEFAULT_DEPS.getRebasingBranch(wt)).toBeNull();
    await mkdir(join(adminDir, "rebase-merge"));
    await writeFile(join(adminDir, "rebase-merge", "head-name"), "refs/heads/feature/foo\n");
    const before = await readdir(adminDir);

    expect(await DEFAULT_DEPS.getRebasingBranch(wt)).toBe("feature/foo");
    expect(await readdir(adminDir)).toEqual(before);
    expect(await DEFAULT_DEPS.getRebasingBranch(join(root, "gone"))).toBeNull();
  });

  it("does not pick one when the worktree has several databases and none is of its branch", async () => {
    const { deps, pg } = fakeDeps({ branch: "third", entry: AUTO_DROP, link: { liveTokens: [MINE], token: MINE }, paths: ["/wt"] });

    for (const branch of ["one", "two"]) {
      pg.dbs.add(`app_wt_${branch}`);
      pg.comments.set(`app_wt_${branch}`, { clonedAt: "x", worktreeBranch: branch, worktreePath: "/wt", worktreeToken: MINE });
    }

    await runRemoved({ worktree: "/wt" }, deps);

    expect([...pg.dbs]).toEqual(["app_wt_one", "app_wt_two"]);
    expect(pg.comments.get("app_wt_one")?.worktreeRemovedAt).toBeUndefined();
  });

  it("leaves a slug-collision database entirely alone while a surviving branch claims it", async () => {
    // Removed worktree /wt is on feature/foo; surviving /wt2 is on feature-foo — same slug.
    const { deps, pg } = fakeDeps({
      paths: ["/wt"],
      entry: entry({ provisioning: { autoDrop: true, autoEnsure: false, notifyOnSuccess: true, shadowDb: false } }),
      gitResults: {
        "worktree list --porcelain":
          "worktree /repo\nbranch refs/heads/main\n\nworktree /wt\nbranch refs/heads/feature/foo\n\nworktree /wt2\nbranch refs/heads/feature-foo\n\n",
      },
    });

    seedWorktreeDb(pg);

    await runRemoved({ worktree: "/wt" }, deps);

    expect(pg.dbs.has("app_wt_feature_foo")).toBe(true);
    expect(pg.comments.get("app_wt_feature_foo")?.worktreeRemovedAt).toBeUndefined();
  });

  it("drops what an older version made for a long branch only when no other one can have it", async () => {
    const [csv, pdf] = ["csv", "pdf"].map((end) => `feature/${"checkout-".repeat(8)}${end}`);
    const name = cutDbNameFor(csv, "app_wt_");

    for (const worktreeBranch of [undefined, pdf, csv]) {
      const { deps, pg } = fakeDeps({
        branch: csv,
        entry: AUTO_DROP,
        gitResults: {
          "worktree list --porcelain": `worktree /repo\nbranch refs/heads/main\n\nworktree /wt\nbranch refs/heads/${csv}\n\nworktree /wt2\nbranch refs/heads/${pdf}\n\n`,
        },
        paths: ["/wt"],
      });

      pg.dbs.add(name);
      pg.comments.set(name, { clonedAt: "x", clonedFrom: "app_snap", ...(worktreeBranch ? { worktreeBranch } : {}) });
      await runRemoved({ worktree: "/wt" }, deps);
      expect(pg.dbs.has(name), String(worktreeBranch)).toBe(worktreeBranch !== csv);
    }
  });

  it("leaves the database of a renamed branch alone when a new branch with the old name loses its worktree", async () => {
    const { deps, pg } = fakeDeps({
      paths: ["/wt"],
      entry: entry({ provisioning: { autoDrop: true, autoEnsure: false, notifyOnSuccess: true, shadowDb: false } }),
    });

    const { linkState } = deps;

    const localBranches = new Map([
      ["feature/foo", NO_RECORD],
      ["feature/login", { ...NO_RECORD, ids: ["br_aaaaaaaaaaaa"] }],
    ]);

    deps.linkState = async (path) => {
      const state = await linkState(path);

      return { ...state, context: { ...state.context, localBranches } };
    };

    pg.dbs.add("app_wt_feature_foo");
    pg.comments.set("app_wt_feature_foo", { clonedAt: "x", worktreeBranch: "feature/foo", worktreeBranchId: "br_aaaaaaaaaaaa" });

    await runRemoved({ worktree: "/wt" }, deps);

    expect(pg.dbs.has("app_wt_feature_foo")).toBe(true);
    expect(pg.comments.get("app_wt_feature_foo")?.worktreeRemovedAt).toBeUndefined();
  });

  it("leaves the database of a branch alone that is checked out elsewhere, but not one that only used to be called that", async () => {
    const id = "br_aaaaaaaaaaaa";

    const cases = [
      // /wt switched away, and the branch is in another worktree, in the primary checkout, or nowhere.
      { branch: "other", carrier: "foo", kept: true, main: "main", second: "foo" },
      { branch: null, carrier: "foo", kept: true, main: "foo", second: "bar" },
      { branch: "other", carrier: "foo", kept: false, main: "main", second: "bar" },
      // Renamed in /wt, and a new branch has the old name.
      { branch: "renamed", carrier: "renamed", kept: false, main: "main", second: "foo" },
    ];

    for (const { branch, carrier, kept, main, second } of cases) {
      const own = branch === null ? "detached" : `branch refs/heads/${branch}`;

      const { deps, pg } = fakeDeps({
        branch,
        entry: entry({ provisioning: { autoDrop: true, autoEnsure: false, notifyOnSuccess: true, shadowDb: false } }),
        gitResults: {
          "worktree list --porcelain": `worktree /repo\nbranch refs/heads/${main}\n\nworktree /wt\n${own}\n\nworktree /wt2\nbranch refs/heads/${second}\n\n`,
        },
        link: { liveTokens: ["wt_aaaaaaaaaaaa"], token: "wt_aaaaaaaaaaaa" },
        paths: ["/wt"],
      });

      const { linkState } = deps;

      const localBranches = new Map(
        ["main", "foo", "bar", "other", "renamed"].map((name) => [name, { ...NO_RECORD, ids: name === carrier ? [id] : [] }])
      );

      deps.linkState = async (path) => {
        const state = await linkState(path);

        return { ...state, context: { ...state.context, localBranches } };
      };

      pg.dbs.add("app_wt_foo");
      const meta = { clonedAt: "x", worktreeBranch: "foo", worktreeBranchId: id, worktreePath: "/wt", worktreeToken: "wt_aaaaaaaaaaaa" };

      pg.comments.set("app_wt_foo", meta);
      const { lines, print } = collectPrint();

      await runRemoved({ json: true, worktree: "/wt" }, deps, print);

      expect(pg.dbs.has("app_wt_foo")).toBe(kept);
      expect(JSON.parse(lines[0])).toMatchObject({ action: kept ? "kept" : "dropped", dbName: "app_wt_foo" });

      if (kept) {
        expect(pg.comments.get("app_wt_foo")).toEqual(meta);
      }
    }
  });

  it("goes by the branch as well when the directory is gone", async () => {
    // Git can still have the record of the removed worktree itself: that one is no survivor.
    for (const [path, isKept] of [
      ["/wt", false],
      ["/wt2", true],
    ] as const) {
      const { deps, pg } = fakeDeps({
        entry: entry({ provisioning: { autoDrop: true, autoEnsure: false, notifyOnSuccess: true, shadowDb: false } }),
        gitResults: {
          "worktree list --porcelain": `worktree /repo\nbranch refs/heads/main\n\nworktree ${path}\nbranch refs/heads/foo\n\n`,
        },
        paths: [],
      });

      pg.dbs.add("app_wt_foo");
      pg.comments.set("app_wt_foo", { clonedAt: "x", worktreeBranch: "foo", worktreePath: "/wt", worktreeToken: "wt_aaaaaaaaaaaa" });

      await runRemoved({ repo: "/repo", worktree: "/wt" }, deps);

      expect(pg.dbs.has("app_wt_foo")).toBe(isKept);
    }
  });

  it("still drops the database when it is given a folder inside the removed worktree", async () => {
    const { deps, pg } = fakeDeps({
      entry: entry({ provisioning: { autoDrop: true, autoEnsure: false, notifyOnSuccess: true, shadowDb: false } }),
      gitResults: {
        "worktree list --porcelain": "worktree /repo\nbranch refs/heads/main\n\nworktree /wt\nbranch refs/heads/feature/foo\n\n",
      },
      link: { token: "wt_aaaaaaaaaaaa" },
      paths: ["/wt/src"],
    });

    const { linkState } = deps;

    // git gives the root of the worktree.
    deps.linkState = () => linkState("/wt");
    pg.dbs.add("app_wt_feature_foo");
    pg.comments.set("app_wt_feature_foo", { clonedAt: "x", worktreeBranch: "feature/foo", worktreeToken: "wt_aaaaaaaaaaaa" });

    await runRemoved({ worktree: "/wt/src" }, deps);

    expect(pg.dbs.has("app_wt_feature_foo")).toBe(false);
  });

  it("leaves a database alone that another clone of the repo made or used too", async () => {
    for (const worktreeRepo of ["several", "bk_other@/theirs/.git"]) {
      const { deps, pg } = fakeDeps({
        paths: ["/wt"],
        entry: entry({ provisioning: { autoDrop: true, autoEnsure: false, notifyOnSuccess: true, shadowDb: false } }),
        link: { token: "wt_aaaaaaaaaaaa" },
      });

      pg.dbs.add("app_wt_feature_foo");

      // By its name, and by its link.
      for (const worktreeToken of [undefined, "wt_aaaaaaaaaaaa"]) {
        const link: Record<string, string> = worktreeToken === undefined ? {} : { worktreeToken };

        pg.comments.set("app_wt_feature_foo", { clonedAt: "x", worktreeRepo, ...link });

        await runRemoved({ worktree: "/wt" }, deps);

        expect(pg.dbs.has("app_wt_feature_foo")).toBe(true);
        expect(pg.comments.get("app_wt_feature_foo")?.worktreeRemovedAt).toBeUndefined();
      }
    }
  });

  it("does not drop the database of another branch when the repo was moved after a rename", async () => {
    const dir = await realpath(await tmpWorktree());
    const git = (repo: string, ...args: string[]): string => execFileSync("git", ["-C", join(dir, repo), ...args], { encoding: "utf8" });

    execFileSync("git", ["init", "-q", "-b", "main", join(dir, "repo")]);
    git("repo", "-c", "user.email=t@t", "-c", "user.name=t", "commit", "-q", "--allow-empty", "-m", "init");
    const wt = join(dir, "wt");

    git("repo", "worktree", "add", "-q", "-b", "one", wt);

    const { deps, pg } = fakeDeps({
      branch: "renamed",
      entry: entry({ provisioning: { autoDrop: true, autoEnsure: false, notifyOnSuccess: true, shadowDb: false } }),
      paths: [wt],
    });

    deps.linkState = worktreeLinkState;

    const link = async (name: string): Promise<void> => {
      pg.dbs.add(name);
      pg.comments.set(name, { ...(await worktreeLinkAt(wt, [], name)), clonedAt: "x" } as Record<string, string>);
    };

    // One worktree that had a database on each of two branches.
    git("wt", "switch", "-q", "-c", "two");
    await link("app_wt_two");
    git("wt", "branch", "-m", "renamed");
    await rename(join(dir, "repo"), join(dir, "repo-2"));
    git("repo-2", "worktree", "repair", wt);
    git("wt", "switch", "-q", "one");
    await link("app_wt_one");
    git("wt", "switch", "-q", "renamed");

    await runRemoved({ worktree: wt }, deps);

    expect([...pg.dbs].toSorted()).toEqual(["app_wt_one", "app_wt_two"]);
  });

  it("does not count the removed worktree's own record as a survivor when reached via a symlink", async () => {
    // git lists the canonical path; the hook hands us a symlink to the same directory.
    const real = await realpath(await tmpWorktree());
    const link = join(await tmpWorktree(), "link");

    await symlink(real, link);

    const { deps, pg } = fakeDeps({
      paths: [link],
      entry: entry({ provisioning: { autoDrop: true, autoEnsure: false, notifyOnSuccess: true, shadowDb: false } }),
      gitResults: {
        "worktree list --porcelain": `worktree /repo\nbranch refs/heads/main\n\nworktree ${real}\nbranch refs/heads/feature/foo\n\n`,
      },
    });

    seedWorktreeDb(pg);

    await runRemoved({ worktree: link }, deps);

    expect(pg.dbs.has("app_wt_feature_foo")).toBe(false);
  });

  it("resolves the branch from git worktree records when the directory is gone", async () => {
    const { deps, pg } = fakeDeps({
      paths: [],
      gitResults: {
        "worktree list --porcelain": "worktree /repo\nbranch refs/heads/main\n\nworktree /wt\nbranch refs/heads/feature/foo\n\n",
      },
    });

    seedWorktreeDb(pg);

    await runRemoved({ worktree: "/wt", repo: "/repo" }, deps);

    expect(pg.comments.get("app_wt_feature_foo")?.worktreeRemovedAt).toBeTruthy();
  });

  it("is a graceful no-op when the directory is gone and no repo was given", async () => {
    const { deps, calls } = fakeDeps({ paths: [] });

    await runRemoved({ worktree: "/wt" }, deps);
    expect(calls).toEqual([]);
  });

  it("leaves cleanup to the orphan sweep when the branch cannot be resolved from records", async () => {
    // Directory gone, --repo given, but no worktree record matches /wt → branch is null.
    const { deps, pg } = fakeDeps({
      paths: [],
      gitResults: { "worktree list --porcelain": "worktree /repo\nbranch refs/heads/main\n\n" },
    });

    seedWorktreeDb(pg);

    await runRemoved({ worktree: "/wt", repo: "/repo" }, deps);

    expect(pg.dbs.has("app_wt_feature_foo")).toBe(true);
    expect(pg.comments.get("app_wt_feature_foo")?.worktreeRemovedAt).toBeUndefined();
  });
});

describe("runList", () => {
  it("lists this project's databases with provenance tags", async () => {
    const { deps, pg } = fakeDeps();

    seedWorktreeDb(pg, "app_wt_feature_foo");
    pg.dbs.add("app_wt_feature_foo_shadow");
    pg.comments.set("app_wt_feature_foo_shadow", { shadowOf: "app_wt_feature_foo" });
    pg.dbs.add("unrelated_db");
    const { print, lines } = collectPrint();

    await runList({ json: false, repo: "/repo" }, deps, print);

    expect(lines).toEqual(["app_wt_feature_foo", "app_wt_feature_foo_shadow  (shadow of app_wt_feature_foo)"]);
  });

  it("emits a single JSON array of name+meta rows with --json", async () => {
    const { deps, pg } = fakeDeps();

    seedWorktreeDb(pg, "app_wt_feature_foo");
    const { print, lines } = collectPrint();

    await runList({ json: true, repo: "/repo" }, deps, print);

    expect(lines).toHaveLength(1);
    const rows = JSON.parse(lines[0]) as Array<{ meta: { clonedFrom?: string }; name: string }>;

    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ name: "app_wt_feature_foo", meta: { clonedFrom: "app_snap" } });
  });

  it("resolves the start dir from --worktree and tags protected / worktree-removed databases", async () => {
    const { deps, pg, calls } = fakeDeps();

    pg.dbs.add("app_wt_pinned");
    pg.comments.set("app_wt_pinned", { clonedFrom: "app_snap", clonedAt: "x", protectedAt: "2026-01-01T00:00:00.000Z" });
    pg.dbs.add("app_wt_gone");
    pg.comments.set("app_wt_gone", { clonedFrom: "app_snap", clonedAt: "x", worktreeRemovedAt: "2026-01-01T00:00:00.000Z" });
    const { print, lines } = collectPrint();

    await runList({ json: false, worktree: "/repo/wt" }, deps, print);

    expect(calls).toContainEqual(["context", resolve("/repo/wt"), undefined]);
    expect(lines).toContain("app_wt_pinned  (protected)");
    expect(lines).toContain("app_wt_gone  (worktree removed)");
  });

  it("falls back to the current working directory when neither repo nor worktree is given", async () => {
    const { deps, pg, calls } = fakeDeps();

    seedWorktreeDb(pg, "app_wt_feature_foo");

    await runList({ json: false }, deps, () => {});

    expect(calls).toContainEqual(["context", resolve(process.cwd()), undefined]);
  });
});

describe("status --data / promote data line", () => {
  /**
   * Answers core's data-diff SQL over a fixed two-database fixture, falling back
   * to the FakePg for catalog SQL: `settings` identical, `users` differing with
   * no usable PK (counts-only), `orders` differing by one changed row (PK
   * row-hashes), `events` only in the worktree, `legacy` only in base.
   */
  function withDataDiffTables(context: CliContext): CliContext {
    const inner = context.ctx.connector;

    const FP: Record<string, Record<string, { fp: string; n: string }>> = {
      app_dev: {
        legacy: { n: "3", fp: "0" },
        old_stats: { n: "1", fp: "0" },
        orders: { n: "1", fp: "x" },
        settings: { n: "2", fp: "s" },
        users: { n: "3", fp: "a" },
      },
      app_wt_feature_foo: {
        audit_log: { n: "2", fp: "0" },
        events: { n: "1", fp: "0" },
        orders: { n: "1", fp: "y" },
        settings: { n: "2", fp: "s" },
        users: { n: "4", fp: "b" },
      },
    };

    const ROW_HASHES: Record<string, Array<{ h: string; k0: string }>> = {
      app_dev: [{ k0: "1", h: "hash-base" }],
      app_wt_feature_foo: [{ k0: "1", h: "hash-worktree" }],
    };

    const schemaOf = (table: string): string => (table === "audit_log" ? "audit" : "public");

    const tableIn = (sql: string, values?: unknown[]): string =>
      sql.match(/"\w+"\."(\w+)"/)?.[1] ?? String(values?.[0] ?? "").match(/"\w+"\."(\w+)"/)?.[1] ?? "";

    const connector: PgConnector = {
      withClient: (database, fn) =>
        fn({
          query: async <R extends Record<string, unknown>>(text: string, values?: unknown[]) => {
            const answer = (rows: unknown[]): { rows: R[] } => ({ rows: rows as R[] });

            if (text.startsWith("SET ")) {
              return answer([]);
            }

            // Batched metadata (all tables per side): PK key-columns or columns.
            if (text.includes("relname AS tbl")) {
              const tables = Object.keys(FP[database] ?? {});
              const pkQuery = text.includes("indisprimary");

              return answer(
                tables.flatMap((table) => {
                  if (pkQuery) {
                    return table === "users" ? [] : [{ name: "id", schema: schemaOf(table), tbl: table }];
                  }

                  return [
                    { name: "id", schema: schemaOf(table), tbl: table },
                    { name: "email", schema: schemaOf(table), tbl: table },
                  ];
                })
              );
            }

            if (text.includes("nspname AS schema")) {
              return answer(Object.keys(FP[database] ?? {}).map((name) => ({ schema: schemaOf(name), name })));
            }

            if (text.startsWith("SELECT count(")) {
              return answer([FP[database]?.[tableIn(text)] ?? { n: "0", fp: "0" }]);
            }

            if (text.includes("md5(")) {
              return answer(ROW_HASHES[database] ?? []);
            }

            return inner.withClient(database, (client) => client.query<R>(text, values));
          },
        }),
    };

    return { ...context, ctx: { ...context.ctx, connector } };
  }

  async function dataDeps(options: Parameters<typeof fakeDeps>[0] = {}) {
    const { deps, pg, calls } = fakeDeps(options);

    seedServer(pg);
    seedWorktreeDb(pg);
    const context = withDataDiffTables(await deps.buildCliContext("/seed"));

    deps.buildCliContext = () => Promise.resolve(context);

    return { calls, deps, pg };
  }

  it("status --data emits the diff summary in the JSON payload", async () => {
    const { deps } = await dataDeps();
    const { print, lines } = collectPrint();

    await runStatus({ worktree: "/wt", json: true, data: true }, deps, print);

    const payload = JSON.parse(lines[0]);

    expect(payload.dataDiff.tables.map((t: { ref: { table: string }; status: string }) => [t.ref.table, t.status])).toEqual([
      ["audit_log", "new"],
      ["events", "new"],
      ["legacy", "dropped"],
      ["old_stats", "dropped"],
      ["orders", "differs"],
      ["users", "differs"],
      ["settings", "identical"],
    ]);
  });

  it("status --data prints per-table lines, skipping identical tables", async () => {
    const { deps } = await dataDeps();
    const { print, lines } = collectPrint();

    await runStatus({ worktree: "/wt", json: false, data: true }, deps, print);

    const text = lines.join("\n");

    expect(text).toContain("events: new table, 1 row");
    expect(text).toContain("audit.audit_log: new table, 2 rows");
    expect(text).toContain("legacy: only in base, 3 rows (lost on promote)");
    expect(text).toContain("old_stats: only in base, 1 row (lost on promote)");
    expect(text).toContain("orders: +0 ~1 -0");
    expect(text).toContain("users: counts only: 3 -> 4 rows");
    expect(text).not.toContain("settings:");
  });

  it("status --data degrades to an error note when the comparison fails", async () => {
    // Plain FakePg: the engine's first session GUC is unhandled SQL and throws.
    const { deps, pg } = fakeDeps();

    seedServer(pg);
    seedWorktreeDb(pg);
    const { print, lines } = collectPrint();

    await runStatus({ worktree: "/wt", json: false, data: true }, deps, print);
    expect(lines.join("\n")).toContain("data:      comparison failed — fake: unhandled SQL");

    const { print: printJson, lines: jsonLines } = collectPrint();

    await runStatus({ worktree: "/wt", json: true, data: true }, deps, printJson);
    expect(JSON.parse(jsonLines[0]).dataDiffError).toContain("unhandled SQL");
  });

  it("appends the advisory data line to promote's confirmation on a TTY", async () => {
    const { calls, deps } = await dataDeps({ confirmAnswer: false, interactive: true });

    await runPromote({ worktree: "/wt", json: false, yes: false }, deps, () => {});

    expect(calls).toContainEqual(["confirm", expect.stringContaining("Data:"), false]);
  });

  it("omits the data line when the diff fails — it never gates a promote", async () => {
    const { deps, pg, calls } = fakeDeps({ confirmAnswer: false, interactive: true });

    seedServer(pg);
    seedWorktreeDb(pg);

    await runPromote({ worktree: "/wt", json: false, yes: false }, deps, () => {});

    const [, prompt] = calls.find(([name]) => name === "confirm") ?? [];

    expect(prompt).toContain("This OVERWRITES");
    expect(prompt).not.toContain("Data:");
  });
});

describe("runCreate", () => {
  it("confirms, then drops and re-clones from the snapshot (destroying branch-local data)", async () => {
    const { deps, pg, calls } = fakeDeps();

    seedServer(pg);
    pg.dbs.add("app_wt_feature_foo");
    pg.comments.set("app_wt_feature_foo", { clonedFrom: "app_snap" });
    pg.applied.set("app_wt_feature_foo", ["local_only_data"]);
    const wt = await tmpWorktree();
    const { print, lines } = collectPrint();

    await runCreate({ json: false, worktree: wt, yes: false }, deps, print);

    expect(calls).toContainEqual(["confirm", expect.stringContaining('DROPS "app_wt_feature_foo"'), false]);
    expect(pg.applied.get("app_wt_feature_foo")).toEqual([]); // re-cloned from empty snapshot
    expect(pg.comments.get("app_wt_feature_foo")).toMatchObject({ clonedFrom: "app_snap" });
    expect(lines[0]).toBe("database: app_wt_feature_foo");
  });

  it("aborts without touching the database when the confirmation is declined", async () => {
    const { deps, pg } = fakeDeps({ confirmAnswer: false });

    seedServer(pg);
    pg.dbs.add("app_wt_feature_foo");
    pg.comments.set("app_wt_feature_foo", { clonedFrom: "app_snap" });
    pg.applied.set("app_wt_feature_foo", ["precious"]);
    const { print, lines } = collectPrint();

    await runCreate({ json: false, worktree: "/wt", yes: false }, deps, print);

    expect(lines).toEqual([]); // "aborted." goes to stderr, never stdout
    expect(pg.applied.get("app_wt_feature_foo")).toEqual(["precious"]);
  });

  it("uses the branch positional override instead of the checked-out branch", async () => {
    const { deps, pg } = fakeDeps();

    seedServer(pg);
    const wt = await tmpWorktree();

    await runCreate({ branch: "other/branch", json: false, worktree: wt, yes: true }, deps, () => {});

    expect(pg.dbs.has("app_wt_other_branch")).toBe(true);
  });

  it("refuses a pinned database (core guard) even with --yes", async () => {
    const { deps, pg } = fakeDeps();

    seedServer(pg);
    pg.dbs.add("app_wt_feature_foo");
    pg.comments.set("app_wt_feature_foo", { clonedAt: "x", protectedAt: "2026-01-01T00:00:00.000Z" });

    await expect(runCreate({ json: false, worktree: "/wt", yes: true }, deps, () => {})).rejects.toThrow(/refusing to operate/);
    expect(pg.dbs.has("app_wt_feature_foo")).toBe(true);
  });
});

describe("runDrop", () => {
  it("confirms, drops the database and its provenance-confirmed shadow", async () => {
    const { deps, pg, calls } = fakeDeps();

    seedWorktreeDb(pg);
    pg.dbs.add("app_wt_feature_foo_shadow");
    pg.comments.set("app_wt_feature_foo_shadow", { shadowOf: "app_wt_feature_foo" });
    const { print, lines } = collectPrint();

    await runDrop({ json: false, worktree: "/wt", yes: false }, deps, print);

    expect(calls).toContainEqual(["confirm", expect.stringContaining('DROPS database "app_wt_feature_foo"'), false]);
    expect(pg.dbs.has("app_wt_feature_foo")).toBe(false);
    expect(pg.dbs.has("app_wt_feature_foo_shadow")).toBe(false);
    expect(lines).toEqual(["dropped app_wt_feature_foo (if it existed)"]);
  });

  it("aborts on decline and emits JSON with --json", async () => {
    const declined = fakeDeps({ confirmAnswer: false });

    seedWorktreeDb(declined.pg);
    const aborted = collectPrint();

    await runDrop({ json: false, worktree: "/wt", yes: false }, declined.deps, aborted.print);
    expect(aborted.lines).toEqual([]); // "aborted." goes to stderr, never stdout
    expect(declined.pg.dbs.has("app_wt_feature_foo")).toBe(true);

    const accepted = fakeDeps();

    seedWorktreeDb(accepted.pg);
    const json = collectPrint();

    await runDrop({ json: true, worktree: "/wt", yes: true }, accepted.deps, json.print);
    expect(JSON.parse(json.lines[0])).toEqual({ dropped: "app_wt_feature_foo" });
  });
});

describe("runPromote", () => {
  it("refuses up front (exit-2 refusal) when the bundled pg tools are absent", async () => {
    const { deps, calls } = fakeDeps({ pgTools: false });

    await expect(runPromote({ json: false, worktree: "/wt", yes: true }, deps, () => {})).rejects.toThrow(/bundled Postgres tools/);
    expect(calls).toEqual([]); // fails before any context/confirm work
  });

  it("confirms, then promotes via dump/restore with base preserved as a backup", async () => {
    const { deps, pg, calls } = fakeDeps();

    seedServer(pg);
    seedWorktreeDb(pg);
    pg.applied.set("app_dev", []);
    pg.applied.set("app_wt_feature_foo", ["m1"]);
    const { print, lines } = collectPrint();

    await runPromote({ json: false, worktree: "/wt", yes: false }, deps, print);

    expect(calls).toContainEqual(["confirm", expect.stringContaining("OVERWRITES app_dev and app_snap"), false]);
    // Source's history reached base via dump/restore; the source survives.
    expect(pg.dumps).toContainEqual({ from: "app_wt_feature_foo", to: "app_snap_next" });
    expect(pg.applied.get("app_dev")).toEqual(["m1"]);
    expect(pg.dbs.has("app_wt_feature_foo")).toBe(true);
    // Base was preserved as a timestamped backup first.
    expect([...pg.dbs].some((name) => /^app_dev_bak_\d{14}$/.test(name))).toBe(true);
    expect(lines).toEqual(["promoted app_wt_feature_foo into app_dev"]);
  });

  it("a [branch] override is guarded against THAT branch's checkout, not the cwd worktree", async () => {
    const adapter = guardedAdapter({ "/repo": ["m1"], "/wt": ["m1"], "/wt-other": ["m1", "m2"] }, { app_wt_other: ["m1"] });

    const { deps, pg } = fakeDeps({
      adapter,
      gitResults: {
        "worktree list --porcelain":
          "worktree /repo\nbranch refs/heads/main\n\nworktree /wt\nbranch refs/heads/feature/foo\n\nworktree /wt-other\nbranch refs/heads/other\n\n",
      },
    });

    seedServer(pg);
    pg.dbs.add("app_wt_other");
    pg.comments.set("app_wt_other", { clonedFrom: "app_snap" });

    // /wt-other has m2 on disk but unapplied: pending — invisible if judged against /wt.
    await expect(runPromote({ branch: "other", json: false, worktree: "/wt", yes: true }, deps, () => {})).rejects.toThrow(
      /pending migration/
    );
  });

  it("judges a [branch] override on a DETACHED target worktree against that worktree", async () => {
    const adapter = guardedAdapter({ "/repo": ["m1"], "/wt": ["m1"] }, { app_snap_next: ["m1"], app_wt_detached_work: ["m1"] });

    const { deps, pg } = fakeDeps({
      adapter,
      gitResults: { "worktree list --porcelain": "worktree /repo\nbranch refs/heads/main\n\nworktree /wt\nHEAD abc\n\n" },
    });

    seedServer(pg);
    pg.dbs.add("app_wt_detached_work");
    pg.comments.set("app_wt_detached_work", { clonedFrom: "app_snap" });
    pg.applied.set("app_dev", ["m1"]);

    await runPromote({ branch: "detached-work", json: false, worktree: "/wt", yes: true }, deps, () => {});
    expect(pg.dumps).toContainEqual({ from: "app_wt_detached_work", to: "app_snap_next" });
  });

  it("refuses a [branch] override no worktree has checked out", async () => {
    const { deps, pg } = fakeDeps();

    seedServer(pg);

    await expect(runPromote({ branch: "nowhere", json: false, worktree: "/wt", yes: true }, deps, () => {})).rejects.toSatisfy(
      (e: unknown) => isRefusalError(e) && /no worktree has it checked out/.test(String(e))
    );
  });

  it("--fetch fetches the primary checkout before the confirm prompt and the origin guard", async () => {
    const { deps, pg, calls } = fakeDeps();

    seedServer(pg);
    seedWorktreeDb(pg);

    await runPromote({ fetch: true, json: false, worktree: "/wt", yes: true }, deps, () => {});

    const index = (name: string) => calls.findIndex(([call]) => call === name);

    expect(calls[index("fetchOrigin")]).toEqual(["fetchOrigin", "/repo"]);
    expect(index("fetchOrigin")).toBeLessThan(index("confirm"));
    expect(index("fetchOrigin")).toBeLessThan(index("resolveOriginMigrations"));
  });

  it("--fetch failure aborts the promote before the prompt or any database work", async () => {
    const { deps, pg, calls } = fakeDeps({ fetchError: new Error("git fetch origin failed: auth") });

    seedServer(pg);
    seedWorktreeDb(pg);

    await expect(runPromote({ fetch: true, json: false, worktree: "/wt", yes: true }, deps, () => {})).rejects.toThrow(
      /git fetch origin failed: auth/
    );

    expect(calls.some(([call]) => call === "confirm")).toBe(false);
    expect(pg.dumps).toEqual([]);
  });

  it("refuses (exit-2) when the main checkout is behind origin, with the pull advice", async () => {
    // Everything local agrees, but origin (as fetched) carries m3 nobody pulled yet.
    const adapter = guardedAdapter({ "/repo": ["m1"], "/wt": ["m1"] }, { app_wt_feature_foo: ["m1"] });
    const { deps, pg } = fakeDeps({ adapter, originMigrations: ["m1", "m3"] });

    seedServer(pg);
    seedWorktreeDb(pg);

    const run = runPromote({ json: false, worktree: "/wt", yes: true }, deps, () => {});

    await expect(run).rejects.toThrow(/behind origin\/main.*Pull main first/s);
    await expect(runPromote({ json: false, worktree: "/wt", yes: true }, deps, () => {})).rejects.toSatisfy(isRefusalError);
    expect(pg.dumps).toEqual([]);
  });

  it("aborts on decline; emits JSON on success with --json", async () => {
    const declined = fakeDeps({ confirmAnswer: false });

    seedServer(declined.pg);
    seedWorktreeDb(declined.pg);
    const aborted = collectPrint();

    await runPromote({ json: false, worktree: "/wt", yes: false }, declined.deps, aborted.print);
    expect(aborted.lines).toEqual([]); // "aborted." goes to stderr, never stdout
    expect(declined.pg.dumps).toEqual([]);

    const accepted = fakeDeps();

    seedServer(accepted.pg);
    seedWorktreeDb(accepted.pg);
    const json = collectPrint();

    await runPromote({ json: true, worktree: "/wt", yes: true }, accepted.deps, json.print);
    expect(JSON.parse(json.lines[0])).toEqual({ promoted: "app_wt_feature_foo" });
  });
});

/** Minimal guarded adapter: applied comes from FakePg-style maps, on-disk from a record. */
function guardedAdapter(onDisk: Record<string, string[]>, appliedByDb: Record<string, string[] | null>) {
  const journalDirsByDb: Record<string, readonly string[] | undefined> = {};

  return {
    guardsPromote: true,
    migrateCommand: null,
    migrationsRelativePath: null,
    journalDirsByDb,
    listAppliedMigrations: (_c: PgConnector, db: string, journalDirs?: readonly string[]) => {
      journalDirsByDb[db] = journalDirs;

      return Promise.resolve(db in appliedByDb ? appliedByDb[db] : null);
    },
    listMigrationsOnRef: () => Promise.resolve([]),
    listOnDiskMigrations: (dir: string) => Promise.resolve(onDisk[dir] ?? []),
    hasMigrationsSource: () => Promise.resolve(true),
    migrationsDir: () => null,
    readMigrationSql: () => Promise.resolve(null),
  };
}

describe("runStatus", () => {
  it("reports the same behind/promotable verdict the app derives, with the offending migrations listed", async () => {
    const adapter = guardedAdapter({ "/repo": ["m1", "m2"], "/wt": ["m1"] }, { app_wt_feature_foo: ["m1"] });
    const { deps, pg } = fakeDeps({ adapter });

    seedWorktreeDb(pg);
    const { print, lines } = collectPrint();

    await runStatus({ json: false, worktree: "/wt" }, deps, print);

    const text = lines.join("\n");

    expect(text).toContain("branch:    feature/foo");
    expect(text).toContain("database:  app_wt_feature_foo");
    expect(text).toContain("cloned:    2026-01-01T00:00:00.000Z (from app_snap)");
    expect(text).toContain("migrations: behind");
    expect(text).toContain("behind (on main, missing here):");
    expect(text).toContain("    m2");
    // journalDirs propagation: [cli.mainWorktreeRoot, worktree].
    expect(adapter.journalDirsByDb.app_wt_feature_foo).toEqual(["/repo", "/wt"]);
  });

  it("--fetch runs git fetch against the primary checkout before resolving origin state", async () => {
    const { deps, pg, calls } = fakeDeps();

    seedWorktreeDb(pg);

    await runStatus({ fetch: true, json: true, worktree: "/wt" }, deps, () => {});

    const fetchIndex = calls.findIndex(([call]) => call === "fetchOrigin");

    expect(calls[fetchIndex]).toEqual(["fetchOrigin", "/repo"]);
    expect(calls.findIndex(([call]) => call === "resolveOriginMigrations")).toBeGreaterThan(fetchIndex);
  });

  it("never fetches without --fetch", async () => {
    const { deps, pg, calls } = fakeDeps();

    seedWorktreeDb(pg);

    await runStatus({ json: true, worktree: "/wt" }, deps, () => {});

    expect(calls.some(([call]) => call === "fetchOrigin")).toBe(false);
  });

  it("--fetch failure is a hard failure, not a stale-but-green status", async () => {
    const { deps, pg } = fakeDeps({ fetchError: new Error("git fetch origin failed: host unreachable") });

    seedWorktreeDb(pg);

    await expect(runStatus({ fetch: true, json: true, worktree: "/wt" }, deps, () => {})).rejects.toThrow(/host unreachable/);
  });

  it("emits the full assessment as JSON with --json", async () => {
    const adapter = guardedAdapter({ "/repo": ["m1"], "/wt": ["m1"] }, { app_wt_feature_foo: ["m1"] });
    const { deps, pg } = fakeDeps({ adapter });

    seedWorktreeDb(pg);
    const { print, lines } = collectPrint();

    await runStatus({ json: true, worktree: "/wt" }, deps, print);

    expect(JSON.parse(lines[0])).toMatchObject({
      branch: "feature/foo",
      dbName: "app_wt_feature_foo",
      exists: true,
      guarded: true,
      migrations: { promotable: true, state: "in_sync" },
      // Default fake: origin unresolvable → null drift, never "known empty".
      origin: { defaultBranch: null, lastFetchedAt: null, mainCheckoutDrift: null },
    });
  });

  it("reports behind-origin state and the main-checkout drift when origin resolves", async () => {
    // Origin (as fetched) has m3; neither the main checkout nor the worktree has it.
    const adapter = guardedAdapter({ "/repo": ["m1"], "/wt": ["m1"] }, { app_wt_feature_foo: ["m1"] });
    const { deps, pg } = fakeDeps({ adapter, originMigrations: ["m1", "m3"] });

    seedWorktreeDb(pg);
    const { print, lines } = collectPrint();

    await runStatus({ json: true, worktree: "/wt" }, deps, print);

    expect(JSON.parse(lines[0])).toMatchObject({
      migrations: { promotable: false, state: "behind_origin", behindOrigin: ["m3"] },
      origin: { defaultBranch: "origin/main", mainCheckoutDrift: { localOnly: [], originOnly: ["m3"] } },
    });
  });

  it("prints the pull-main advice for behind-origin in human output", async () => {
    const adapter = guardedAdapter({ "/repo": ["m1"], "/wt": ["m1"] }, { app_wt_feature_foo: ["m1"] });
    const { deps, pg } = fakeDeps({ adapter, originMigrations: ["m1", "m3"] });

    seedWorktreeDb(pg);
    const { print, lines } = collectPrint();

    await runStatus({ json: false, worktree: "/wt" }, deps, print);

    const text = lines.join("\n");

    expect(text).toContain("behind origin (on origin, not pulled to main):");
    expect(text).toContain("    m3");
    expect(text).toContain("main checkout: 1 migration(s) behind origin/main — pull main");
  });

  it("labels a fully-merged-upstream ahead set with the pull advice", async () => {
    const adapter = guardedAdapter({ "/repo": ["m1"], "/wt": ["m1", "m2"] }, { app_wt_feature_foo: ["m1", "m2"] });
    const { deps, pg } = fakeDeps({ adapter, originMigrations: ["m1", "m2"] });

    seedWorktreeDb(pg);
    const { print, lines } = collectPrint();

    await runStatus({ json: false, worktree: "/wt" }, deps, print);

    expect(lines.join("\n")).toContain("ahead (already on origin — pull main):");
  });

  it("marks a safe-to-promote worktree and surfaces pin + promote provenance", async () => {
    const adapter = guardedAdapter({ "/repo": ["m1"], "/wt": ["m1"] }, { app_wt_feature_foo: ["m1"] });
    const { deps, pg } = fakeDeps({ adapter });

    seedWorktreeDb(pg);

    pg.comments.set("app_wt_feature_foo", {
      clonedAt: "x",
      lastPromotedAt: "2026-02-01T00:00:00.000Z",
      protectedAt: "2026-01-05T00:00:00.000Z",
    });

    const { print, lines } = collectPrint();

    await runStatus({ json: false, worktree: "/wt" }, deps, print);

    const text = lines.join("\n");

    expect(text).toContain("migrations: in_sync — safe to promote");
    expect(text).toContain("protected: yes");
    expect(text).toContain("promoted:  2026-02-01T00:00:00.000Z");
  });

  it("points at ensure when the database does not exist, and reports unverified without an adapter", async () => {
    const { deps } = fakeDeps(); // NoneAdapter, empty server
    const { print, lines } = collectPrint();

    await runStatus({ json: false, worktree: "/wt" }, deps, print);

    const text = lines.join("\n");

    expect(text).toContain("does not exist — run `branchkit-desktop ensure`");
    expect(text).toContain("migrations: unverified (no migration adapter configured)");
  });
});

describe("worktree default resolution", () => {
  it("takes the worktree that a folder is in, and the innermost of nested ones", async () => {
    const worktree = await tmpWorktree();
    const nested = join(worktree, "nested");
    const folder = join(nested, "packages", "db");

    await mkdir(folder, { recursive: true });
    const record = (path: string, branch: string): string => `worktree ${path}\nHEAD a\nbranch refs/heads/${branch}\n`;

    const { deps, pg } = fakeDeps({
      gitResults: { "worktree list": [record(worktree, "outer"), record(nested, "feature/foo")].join("\n") },
    });

    seedServer(pg);

    await runEnsure({ json: false, worktree: folder }, deps, () => {});

    expect(pg.dbs.has("app_wt_feature_foo")).toBe(true);
    expect(await readFile(join(nested, ".env.local"), "utf8")).toContain("app_wt_feature_foo");
  });

  it("defaults the target worktree to the current directory", async () => {
    const { deps, calls } = fakeDeps();

    await runStatus({ json: true }, deps, () => {});
    expect(calls).toContainEqual(["context", resolve(process.cwd()), undefined]);
  });
});
