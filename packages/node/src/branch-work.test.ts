import { execFileSync } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { type BranchWork, type MergedRequest, readBranchWork, readMergedCommits } from "./branch-work";
import { clearGitCaches } from "./git";

let repo: string;

const git = (...args: string[]): string =>
  execFileSync("git", ["-C", repo, "-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { encoding: "utf8" }).trim();

const commit = (message: string): string => {
  git("commit", "-q", "--allow-empty", "--allow-empty-message", "-m", message);

  return git("rev-parse", "HEAD");
};

const start = (branch: string, from = "main"): string => git("switch", "-q", "-c", branch, from);

/** Merge `branch` into main as GitHub does. */
const merge = (branch: string, title: string, number = 12): void => {
  git("switch", "-q", "main");
  git("merge", "-q", "--no-ff", branch, "-m", `Merge pull request #${number} from shop/${branch}\n\n${title}`);
};

const read = async (): Promise<Map<string, BranchWork>> => {
  clearGitCaches();

  return (await readBranchWork(repo)) as Map<string, BranchWork>;
};

beforeEach(() => {
  repo = realpathSync(mkdtempSync(join(tmpdir(), "branch-work-")));
  git("init", "-q", "-b", "main");
  commit("start");
});

afterEach(() => rmSync(repo, { force: true, recursive: true }));

describe("readBranchWork", () => {
  it("has the commits of a branch, the oldest first, without what it took over from main", async () => {
    start("add-sale");
    commit("Add a sale price");
    commit("");
    git("switch", "-q", "main");
    commit("other work");
    git("switch", "-q", "add-sale");
    git("merge", "-q", "--no-ff", "main", "-m", "Merge main");
    commit("Show the sale price");
    git("branch", "empty", "main");

    const work = await read();

    expect(work.get("add-sale")).toEqual({ commits: ["Add a sale price", "Show the sale price"], first: "Add a sale price", merged: null });
    expect(work.get("empty")).toEqual({ commits: [], first: null, merged: null });
    expect(work.has("main")).toBe(false);
  });

  it("begins after the branch below, unless a branch has no work of its own", async () => {
    start("add-sale");
    commit("Add a sale price");
    start("fix-tax", "add-sale");
    commit("Fix the tax");
    git("switch", "-q", "main");
    commit("other work");
    start("new-cart", "add-sale");
    git("merge", "-q", "--no-ff", "main", "-m", "Merge main");

    const work = await read();

    expect(work.get("fix-tax")).toEqual({ commits: ["Add a sale price", "Fix the tax"], first: "Fix the tax", merged: null });

    for (const branch of ["add-sale", "new-cart"]) {
      expect(work.get(branch), branch).toEqual({ commits: ["Add a sale price"], first: "Add a sale price", merged: null });
    }
  });

  it("keeps the commits of a branch that another one was made from, also when both go on", async () => {
    start("add-sale");
    commit("Add a sale price");
    start("fix-tax", "add-sale");
    commit("Fix the tax");
    git("switch", "-q", "add-sale");
    commit("Fix a typo");

    expect((await read()).get("add-sale")).toEqual({
      commits: ["Add a sale price", "Fix a typo"],
      first: "Add a sale price",
      merged: null,
    });
  });

  it("has the title a branch was merged with, also when it is deleted, and what came with it", async () => {
    start("feature/add-sale");
    commit("First");
    const tip = commit("Second");

    merge("feature/add-sale", "Add a sale price\n\nMore about it");
    const merged = { at: expect.any(String), number: "#12", parent: git("rev-parse", "main^1"), tip, title: "Add a sale price" };

    expect((await read()).get("feature/add-sale")).toEqual({ commits: [], first: null, merged: { ...merged, isSame: true } });
    git("branch", "-q", "-d", "feature/add-sale");
    const gone = (await read()).get("feature/add-sale");

    expect(gone).toEqual({ commits: [], first: null, merged: { ...merged, isSame: false } });
    expect(await readMergedCommits(repo, gone?.merged as MergedRequest)).toEqual(["First", "Second"]);
  });

  it("goes by the last merge, and by new commits only when the branch began again", async () => {
    for (const [title, number] of [
      ["Old", 1],
      ["New", 2],
    ] as const) {
      start("fix-tax");
      commit("work");
      merge("fix-tax", title, number);
      git("branch", "-q", "-D", "fix-tax");
    }

    git("branch", "fix-tax", "main^2");
    git("switch", "-q", "fix-tax");
    commit("One more");
    expect((await read()).get("fix-tax")).toMatchObject({ commits: ["One more"], merged: { isSame: true, title: "New" } });

    git("switch", "-q", "-C", "fix-tax", "main");
    commit("Something else");
    expect((await read()).get("fix-tax")).toEqual({ commits: ["Something else"], first: "Something else", merged: null });
  });

  it("knows a merge request of GitLab, and no other merge", async () => {
    for (const [branch, message] of [
      ["add-sale", "Merge branch 'add-sale' into 'main'\n\nAdd a sale price\n\nSee merge request group/shop!7"],
      ["fix-tax", "Merge branch 'fix-tax'"],
      ["new-cart", "Merge pull request #3 from shop/new-cart"],
      ["fork", "Merge pull request #4 from someone/main\n\nFrom a fork"],
    ]) {
      start(branch);
      commit(`work on ${branch}`);
      git("switch", "-q", "main");
      git("merge", "-q", "--no-ff", branch, "-m", message);
    }

    const work = await read();

    expect(work.get("add-sale")?.merged).toMatchObject({ number: "!7", title: "Add a sale price" });
    expect([work.get("fix-tax"), work.get("new-cart")].map((found) => found?.merged)).toEqual([null, null]);
    expect(work.has("main")).toBe(false);
  });

  it("goes by origin's main branch as well: the local one can be behind", async () => {
    const old = git("rev-parse", "main");
    const ahead = commit("work of others");

    git("update-ref", "refs/remotes/origin/main", ahead);
    start("add-sale");
    commit("Add a sale price");
    git("branch", "-q", "-f", "main", old);

    expect((await read()).get("add-sale")?.commits).toEqual(["Add a sale price"]);
  });

  it("takes nothing in a message for a commit of its own", async () => {
    start("add-sale");
    const fake = `Odd\u001E--output=x\u001F--output=y\u001FFake`;

    commit(fake);
    expect((await read()).get("add-sale")?.commits).toEqual([fake]);
    merge("add-sale", fake);
    expect((await read()).get("add-sale")?.merged).toMatchObject({ tip: git("rev-parse", "add-sale"), title: fake });
  });

  it("says nothing when there is no main branch", async () => {
    git("symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/gone");
    expect(await read()).toBeNull();
    git("symbolic-ref", "-d", "refs/remotes/origin/HEAD");
    git("branch", "-q", "-m", "main", "trunk");
    git("config", "init.defaultBranch", "nothing");
    expect(await read()).toBeNull();
  });
});

it("says nothing when git fails", async () => {
  writeFileSync(join(repo, ".git/refs/heads/broken"), `${"a".repeat(40)}\n`);
  expect(await readBranchWork(repo)).toBeNull();
});

describe("readMergedCommits", () => {
  it("asks git only for hashes, and has none for a commit that is gone", async () => {
    const head = git("rev-parse", "HEAD");

    expect(await readMergedCommits(repo, { parent: "--output=x", tip: head })).toEqual([]);
    expect(await readMergedCommits(repo, { parent: head, tip: "HEAD" })).toEqual([]);
    expect(await readMergedCommits(repo, { parent: head, tip: "a".repeat(40) })).toEqual([]);
    expect(await readMergedCommits(repo, { parent: head, tip: head })).toEqual([]);
  });
});
