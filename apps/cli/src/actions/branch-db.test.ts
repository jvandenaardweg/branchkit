import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { NoneAdapter } from "@branchkit/core/adapters/none";
import { DEFAULT_INJECTION } from "@branchkit/core/env-injection";
import { FakePg } from "@branchkit/core/testing/fake-pg";
import { defaultNamingForBase } from "@branchkit/core/worktree-naming";
import { type Checkout, readCheckout } from "@branchkit/node/checkout";
import { clearGitCaches } from "@branchkit/node/git";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { CliContext } from "../context";
import { chooseBase, createBranchDb, dropBranchDb, resetBranchDb } from "./branch-db";
import { promoteBranchDb } from "./promote";

const naming = defaultNamingForBase("shop_development");
const urlOf = (dbName: string): string => `postgresql://localhost:5432/${dbName}`;

let dir: string;
let repo: string;
let pg: FakePg;
let context: CliContext;
let events: string[];

const git = (...args: string[]): string => {
  const out = execFileSync("git", ["-C", repo, ...args], { encoding: "utf8" }).trim();
  clearGitCaches();
  return out;
};
const here = (path = repo): Promise<Checkout> => readCheckout(context.ctx, path);
const env = (path: string, file = ".env"): string => readFileSync(join(path, file), "utf8");

function worktree(name: string): string {
  git("worktree", "add", "-q", "-b", name, join(dir, name));
  return join(dir, name);
}

beforeEach(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), "bk-actions-")));
  repo = join(dir, "repo");
  execFileSync("git", ["init", "-q", "-b", "main", repo]);
  git("config", "init.defaultBranch", "main");
  git("-c", "user.email=t@t", "-c", "user.name=t", "commit", "-q", "--allow-empty", "-m", "init");
  writeFileSync(join(repo, ".env"), `DATABASE_URL=${urlOf("shop_development")}\n`);
  pg = new FakePg();
  pg.dbs.add("shop_development");
  events = [];
  context = {
    allowRemote: false,
    connectionStringForDb: urlOf,
    ctx: { connector: pg, migrations: new NoneAdapter(), naming, onEvent: ({ data }) => events.push(data), tools: pg },
    dispose: () => Promise.resolve(),
    injection: DEFAULT_INJECTION,
    inPrimary: true,
    mainWorktreeRoot: repo,
    naming,
    toolsIssue: () => null,
    worktreePath: repo,
  };
});

afterEach(() => {
  rmSync(dir, { force: true, recursive: true });
});

describe("createBranchDb", () => {
  it("makes one for a worktree and points its env file there, and says when it was there already", async () => {
    const path = worktree("feat");
    const made = await createBranchDb(context, await here(path));
    expect(made).toMatchObject({ database: "shop_dev_feat", existing: null, needsHook: false, url: urlOf("shop_dev_feat") });
    expect(await here(path)).toMatchObject({ dbName: "shop_dev_feat", state: "own" });
    expect(env(path, ".env.local")).toContain(urlOf("shop_dev_feat"));
    expect((await createBranchDb(context, await here(path))).existing).not.toBeNull();
  });

  it("makes one for a branch in the primary checkout, after it saved the setup that its env file no longer tells", async () => {
    git("switch", "-q", "-c", "feat");
    expect(await createBranchDb(context, await here())).toMatchObject({ database: "shop_dev_feat", existing: null, needsHook: true });
    expect(await here()).toMatchObject({ dbName: "shop_dev_feat", state: "own" });
    expect(env(repo)).toBe(`DATABASE_URL=${urlOf("shop_dev_feat")}\n`);
    expect(env(repo, ".git/branchkit.json")).toContain("shop_development");
    expect(events).toContainEqual(expect.stringContaining("note: saved the setup in .git/branchkit.json"));
  });

  it("leaves a branch in the primary checkout on the base when it fails", async () => {
    git("switch", "-q", "-c", "feat");
    const checkout = await here();
    await expect(createBranchDb(context, checkout, { from: "shop_dev_gone" })).rejects.toThrow();
    expect(await here()).toMatchObject({ dbName: null, state: "primary" });
    expect(env(repo)).toBe(`DATABASE_URL=${urlOf("shop_development")}\n`);
  });

  it("refuses the main branch, and any while git doesn't say which one that is", async () => {
    await expect(createBranchDb(context, await here())).rejects.toThrow("where main works on the base database shop_development");
    git("config", "init.defaultBranch", "nowhere");
    git("branch", "-m", "main", "trunk");
    git("switch", "-q", "-c", "feat");
    await expect(createBranchDb(context, await here())).rejects.toThrow("git doesn't say which branch is the main one");
    expect(pg.dbs).toEqual(new Set(["shop_development"]));
  });
});

describe("what is done to one that is there", () => {
  it("is refused once its checkout is on another branch", async () => {
    git("switch", "-q", "-c", "feat");
    await createBranchDb(context, await here());
    git("switch", "-q", "main");
    await expect(resetBranchDb(context, "shop_dev_feat", repo)).rejects.toThrow("is on another branch now — nothing done");
    await expect(promoteBranchDb(context, "shop_dev_feat", repo)).rejects.toThrow("is on another branch now — nothing done");
  });

  it("dropping it puts the primary checkout back on the base", async () => {
    git("switch", "-q", "-c", "feat");
    await createBranchDb(context, await here());
    expect(await dropBranchDb(context, "shop_dev_feat")).toEqual([]);
    expect(await here()).toMatchObject({ dbName: null, state: "primary" });
    expect(env(repo)).toBe(`DATABASE_URL=${urlOf("shop_development")}\n`);
  });

  it("choosing the base is refused while there is one", async () => {
    const path = worktree("feat");
    await chooseBase(context, await here(path));
    expect(await here(path)).toMatchObject({ state: "base" });
    await createBranchDb(context, await here(path));
    await expect(chooseBase(context, await here(path))).rejects.toThrow("this worktree has its own database, shop_dev_feat");
  });
});
