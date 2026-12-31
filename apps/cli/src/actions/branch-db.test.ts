import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { NoneAdapter } from "@branchkit/core/adapters/none";
import { FakePg } from "@branchkit/core/testing/fake-pg";
import { defaultNamingForBase } from "@branchkit/core/worktree-naming";
import { type Checkout, readCheckout } from "@branchkit/node/checkout";
import { clearGitCaches } from "@branchkit/node/git";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { savedSettingsOnly } from "../checkout-settings";
import type { CliContext } from "../context";
import { otherSettings } from "../env-owner";
import { readSettings } from "../settings";
import { chooseBase, createBranchDb, dropBranchDb, resetBranchDb } from "./branch-db";
import { envFileFor } from "./env-files";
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
    inPrimary: true,
    mainWorktreeRoot: repo,
    migration: { type: "none" },
    naming,
    settings: savedSettingsOnly(null),
    settingsFile: join(repo, ".git", "branchkit.json"),
    urlFrom: null,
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
    expect(made.envFile).toBe(join(path, await envFileFor({ ...context, worktreePath: path })));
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

  it.each([
    ["new", {}],
    ["new --from", { from: "shop_dev_other" }],
  ])("gives a database to one of two worktrees whose branches make the same name, with %s in both at once", async (_what, opts) => {
    await createBranchDb(context, await here(worktree("other")));
    const [first, second] = [worktree("fix/tax"), worktree("fix-tax")];
    const refusal = `refusing to use "shop_dev_fix_tax": it belongs to the worktree at ${first} (fix/tax), whose branch derives the same name`;
    // Both saw that there was none yet.
    const [one, two] = [await here(first), await here(second)];

    const withLock = async <T>(_key: string, fn: () => Promise<T>): Promise<T> => {
      await createBranchDb(context, one, opts);

      return fn();
    };

    await expect(createBranchDb({ ...context, ctx: { ...context.ctx, withLock } }, two)).rejects.toThrow(refusal);
    await expect(createBranchDb(context, two)).rejects.toThrow(refusal);
    expect(existsSync(join(second, ".env.local"))).toBe(false);
  });

  it.each(["new", "reset"])("%s takes over the database of a worktree that is gone, for another one on its branch", async (verb) => {
    const path = worktree("feat");

    await createBranchDb(context, await here(path));
    const before = pg.comments.get("shop_dev_feat")?.worktreeToken;

    git("worktree", "remove", "--force", path);
    git("worktree", "add", "-q", path, "feat");

    await (verb === "new" ? createBranchDb(context, await here(path)) : resetBranchDb(context, "shop_dev_feat", path));

    expect(pg.comments.get("shop_dev_feat")).toMatchObject({
      worktreePath: path,
      worktreeToken: expect.not.stringMatching(before as string),
    });
  });

  const BASE_LINE = `DATABASE_URL=${urlOf("shop_development")}\n`;
  const OTHER_LINE = "DATABASE_URL=postgresql://example.com:5432/other\n";

  it.each([
    ["a plain .env", { ".env": BASE_LINE }, ".env"],
    ["a .env that git tracks", { ".env": BASE_LINE }, ".env.local", ".env"],
    ["both files", { ".env": BASE_LINE, ".env.local": BASE_LINE }, ".env.local"],
    ["a .env.local without the variable", { ".env": BASE_LINE, ".env.local": "PORT=1\n" }, ".env"],
    ["a .env.local for another server", { ".env": BASE_LINE, ".env.local": OTHER_LINE }, ".env"],
    ["the base under another name only", { ".env": BASE_LINE.replace("DATABASE_URL", "DB_URL") }, ".env.local"],
  ])(
    "in the primary checkout with %s, writes the file that envFileFor says beforehand",
    async (_what, files, expected, tracked?: string) => {
      for (const [file, text] of Object.entries(files)) {
        writeFileSync(join(repo, file), text);
      }

      if (tracked) {
        git("add", "-f", tracked);
      }

      git("switch", "-q", "-c", "feat");
      expect(await envFileFor(context)).toBe(expected);
      const { envFile } = await createBranchDb(context, await here());

      expect(envFile).toBe(join(repo, expected));
      expect(env(repo, expected)).toContain(urlOf("shop_dev_feat"));
      expect(await envFileFor(context)).toBe(expected);
    }
  );

  it.each([
    [false, undefined],
    [true, true],
  ])("saves that remote servers are allowed only when they are (%s)", async (allowRemote, saved) => {
    git("switch", "-q", "-c", "feat");
    await createBranchDb({ ...context, allowRemote }, await here());
    expect(readSettings(join(repo, ".git", "branchkit.json"))).toMatchObject({ allowRemote: saved, url: urlOf("shop_development") });
  });

  it("leaves a branch in the primary checkout on the base when it fails", async () => {
    git("switch", "-q", "-c", "feat");
    const checkout = await here();

    await expect(createBranchDb(context, checkout, { from: "shop_dev_gone" })).rejects.toThrow();
    expect(await here()).toMatchObject({ dbName: null, state: "primary" });
    expect(env(repo)).toBe(`DATABASE_URL=${urlOf("shop_development")}\n`);
  });

  it("keeps what it made when the git hook can't be read", async () => {
    git("switch", "-q", "-c", "feat");
    // Not a file.
    mkdirSync(join(repo, ".git", "hooks", "post-checkout"), { recursive: true });
    expect(await createBranchDb(context, await here())).toMatchObject({ database: "shop_dev_feat", needsHook: true });
    expect(await here()).toMatchObject({ dbName: "shop_dev_feat", state: "own" });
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
    await expect(resetBranchDb(context, "shop_dev_feat", repo)).rejects.toThrow("does not use shop_dev_feat any more — nothing done");
    await expect(promoteBranchDb(context, "shop_dev_feat", repo)).rejects.toThrow("does not use shop_dev_feat any more — nothing done");
  });

  it("is refused once that was dropped, so that a reset does not undo a choice for the base", async () => {
    const path = worktree("feat");

    await createBranchDb(context, await here(path));
    await dropBranchDb(context, "shop_dev_feat");
    await expect(resetBranchDb(context, "shop_dev_feat", path)).rejects.toThrow("does not use shop_dev_feat any more");
    await chooseBase(context, await here(path));
    await expect(resetBranchDb(context, "shop_dev_feat", path)).rejects.toThrow("does not use shop_dev_feat any more");
    expect(pg.dbs.has("shop_dev_feat")).toBe(false);
  });

  it.each([
    ["the worktree's own env file", true, null],
    ["the primary checkout's env file", false, null],
    ["the worktree's own env file, also when 0.3.0 pinned it", true, { kind: "branch", protectedAt: "2026-12-01T00:00:00.000Z" }],
    ["the worktree's own env file, also when 0.3.0 linked it", true, { kind: "branch", worktreeBranch: "test", worktreePath: "/w/test" }],
  ])("leaves a database of the user alone that is named like a branch's, in %s", async (_where, copied, comment) => {
    const path = worktree("feat");
    const mine = `DATABASE_URL=${urlOf("shop_dev_old")}\nDIRECT_URL=${urlOf("shop_development")}\nTEST_DATABASE_URL=${urlOf("shop_dev_test")}\n`;

    pg.dbs.add("shop_dev_test");

    if (comment !== null) {
      pg.comments.set("shop_dev_test", comment);
    }

    writeFileSync(join(copied ? path : repo, ".env"), mine);
    const pointed = (): string => env(path, copied ? ".env" : ".env.local");

    // The setting for a branch whose database was dropped is still one of the project.
    await createBranchDb(context, await here(path));
    expect(pointed()).toContain(`DIRECT_URL=${urlOf("shop_dev_feat")}\n`);
    expect(env(path, ".env.local")).toContain(`DATABASE_URL=${urlOf("shop_dev_feat")}\n`);
    expect(await otherSettings({ ...context, worktreePath: path }, "shop_dev_feat")).toEqual({ here: null, onBase: [], settings: [] });

    await dropBranchDb(context, "shop_dev_feat");
    const { changed, left } = await chooseBase(context, await here(path));

    expect([...changed.flatMap(({ keys }) => keys), ...left.map(({ key }) => key)]).not.toContain("TEST_DATABASE_URL");
    expect(pointed()).toContain(`DIRECT_URL=${urlOf("shop_development")}\n`);
    expect(env(path, ".env.local")).not.toContain("TEST_DATABASE_URL");
    expect(env(copied ? path : repo)).toContain(`TEST_DATABASE_URL=${urlOf("shop_dev_test")}\n`);
  });

  it("leaves a test database alone that a test run still has to make, and not a dropped branch database", async () => {
    const path = worktree("feat");
    const tests = `DATABASE_URL=${urlOf("shop_dev_test")}\nDIRECT_URL=${urlOf("shop_development")}\nOLD_URL=${urlOf("shop_dev_old")}\n`;

    writeFileSync(join(path, ".env.test"), tests);
    writeFileSync(join(path, ".env"), `TEST_DATABASE_URL=${urlOf("shop_dev_test_2")}\n`);
    writeFileSync(join(path, ".env.local"), `DATABASE_URL=${urlOf("shop_dev_old")}\n`);

    await createBranchDb(context, await here(path));
    const own = urlOf("shop_dev_feat");

    expect(env(path, ".env.test")).toBe(`DATABASE_URL=${urlOf("shop_dev_test")}\nDIRECT_URL=${own}\nOLD_URL=${own}\n`);
    expect(env(path)).toBe(`TEST_DATABASE_URL=${urlOf("shop_dev_test_2")}\n`);
    expect(env(path, ".env.local")).toBe(`DATABASE_URL=${own}\n`);
  });

  it("puts the settings for tests back on the base too when it drops the database of the primary checkout", async () => {
    writeFileSync(join(repo, ".env.test"), `DIRECT_URL=${urlOf("shop_development")}\n`);
    git("switch", "-q", "-c", "feat");
    await createBranchDb(context, await here());
    expect(env(repo, ".env.test")).toBe(`DIRECT_URL=${urlOf("shop_dev_feat")}\n`);
    // The app has its URL from somewhere else.
    writeFileSync(join(repo, ".env"), "");
    await dropBranchDb(context, "shop_dev_feat");
    expect(env(repo, ".env.test")).toBe(`DIRECT_URL=${urlOf("shop_development")}\n`);
  });

  it("a reset does not touch the snapshot when the env file can't be written", async () => {
    const path = worktree("feat");

    await createBranchDb(context, await here(path));
    git("-C", path, "add", "-f", ".env.local");
    const before = pg.sqlLog.length;

    await expect(resetBranchDb(context, "shop_dev_feat", path, { fresh: true })).rejects.toThrow("refusing to write the connection string");
    expect(pg.sqlLog.slice(before).filter((sql) => /CREATE|DROP|RENAME/.test(sql))).toEqual([]);
  });

  it("dropping it puts the primary checkout back on the base", async () => {
    git("switch", "-q", "-c", "feat");
    await createBranchDb(context, await here());
    expect(await dropBranchDb(context, "shop_dev_feat")).toEqual([]);
    expect(await here()).toMatchObject({ dbName: null, state: "primary" });
    expect(env(repo)).toBe(`DATABASE_URL=${urlOf("shop_development")}\n`);
  });

  it("choosing the base works in the primary checkout when its branch's database is gone", async () => {
    git("switch", "-q", "-c", "feat");
    await createBranchDb(context, await here());
    // As the desktop app and `dropdb` do: git still says that the branch has one.
    pg.dbs.delete("shop_dev_feat");
    expect(await here()).toMatchObject({ state: "undecided" });
    await chooseBase(context, await here());
    expect(await here()).toMatchObject({ dbName: null, state: "primary" });
    expect(env(repo)).toBe(`DATABASE_URL=${urlOf("shop_development")}\n`);
  });

  it("choosing the base points the env files there, also when git's config can't be written", async () => {
    git("switch", "-q", "-c", "feat");
    writeFileSync(join(repo, ".env"), `DATABASE_URL=${urlOf("shop_dev_feat")}\n`);
    const checkout = await here();

    chmodSync(join(repo, ".git"), 0o500);

    try {
      expect(await chooseBase(context, checkout)).toMatchObject({ isRemembered: false });
    } finally {
      chmodSync(join(repo, ".git"), 0o700);
    }

    expect(env(repo)).toBe(`DATABASE_URL=${urlOf("shop_development")}\n`);
  });

  it("choosing the base is refused while there is one", async () => {
    const path = worktree("feat");

    await chooseBase(context, await here(path));
    expect(await here(path)).toMatchObject({ state: "base" });
    await createBranchDb(context, await here(path));
    await expect(chooseBase(context, await here(path))).rejects.toThrow("feat has its own database, shop_dev_feat");
    git("-C", path, "checkout", "-q", "--detach");
    await expect(chooseBase(context, await here(path))).rejects.toThrow("this worktree has its own database, shop_dev_feat");
  });
});

describe("in a repository that was moved, after the branch of a database was renamed", () => {
  beforeEach(async () => {
    const path = worktree("feat");

    await createBranchDb(context, await here(path));
    git("worktree", "remove", "--force", path);
    git("branch", "-m", "feat", "login");
    git("branch", "-c", "login", "copy");
  });

  const move = (): void => {
    renameSync(repo, join(dir, "repo-2"));
    repo = join(dir, "repo-2");
    context = { ...context, mainWorktreeRoot: repo, settingsFile: join(repo, ".git", "branchkit.json"), worktreePath: repo };
  };

  it("says what the branch is called now whose database an env file leads to", async () => {
    git("branch", "-D", "copy");
    move();
    const path = worktree("next");

    writeFileSync(join(path, ".env.local"), `DATABASE_URL=${urlOf("shop_dev_feat")}\n`);

    expect((await otherSettings({ ...context, worktreePath: path }, "shop_dev_next")).settings).toMatchObject([
      { branch: "login", database: "shop_dev_feat" },
    ]);
  });

  // Nothing tells which of the two was renamed: that must stay so when one of them gets a database.
  it.each(["a worktree", "the primary checkout"])("does not give it to a copy of that branch when that gets one in %s", async (where) => {
    move();

    if (where === "a worktree") {
      git("worktree", "add", "-q", join(dir, "login"), "login");
      expect(await createBranchDb(context, await here(join(dir, "login")))).toMatchObject({ database: "shop_dev_login" });
    } else {
      git("switch", "-q", "login");
      await expect(createBranchDb(context, await here())).rejects.toThrow("could not record the database of login");
    }

    git("worktree", "add", "-q", join(dir, "copy"), "copy");
    expect(await here(join(dir, "copy"))).toMatchObject({ dbName: "shop_dev_copy", state: "undecided" });
  });
});
