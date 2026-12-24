/**
 * What the actions on a branch's database do when something changes while they run: a `git switch` in another terminal, a
 * server that refuses. Against a real Postgres of its own (testcontainers) and real git worktrees. Needs Docker and
 * pg_dump/pg_restore on PATH; skips (never fails) without them.
 */
import { chmodSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { settleCheckout } from "@branchkit/node/checkout";
import { clearGitCaches } from "@branchkit/node/git";
import { beforeEach, describe, expect, it } from "vitest";

import { type CliContext, withContext } from "../context";
import { silent } from "../io";
import { interrupted, useProject } from "../testing/project";
import { systemPgMajor } from "../testing/system-pg";
import { createBranchDb, resetBranchDb } from "./branch-db";

const major = systemPgMajor();
const suite = major === null ? describe.skip : describe;

suite("a branch's database, when something changes meanwhile", () => {
  const project = useProject(major as number);
  const { dbNames, editMeta, git, ok, sql } = project;
  const items = async (db: string): Promise<number> => Number((await sql(db, "SELECT count(*)::int AS count FROM item"))[0].count);
  /** The database that the checkout at `path` works on, for its commands and in its env files. */
  async function usedAt(path: string): Promise<unknown> {
    const { database, env } = JSON.parse((await ok("env", "--json", "--worktree", path)).out) as {
      database: string;
      env: Record<string, string>;
    };
    expect([env.DATABASE_URL, env.PGDATABASE]).toEqual([project.uriFor(database), database]);
    return database;
  }

  /** Work with the checkout at `path`, on a server that waits for `before` with each statement. */
  const inside = <T>(path: string, before: (text: string) => unknown, fn: (context: CliContext) => Promise<T>): Promise<T> =>
    withContext({ worktree: path }, silent, (context) => fn(interrupted(context, before)));
  /** Make the change, once, right before the first statement with `text` in it. */
  const at = (text: string, change: () => unknown): ((statement: string) => Promise<void>) => {
    let done = false;
    return async (statement) => {
      if (!done && statement.includes(text)) {
        done = true;
        await change();
        clearGitCaches();
      }
    };
  };

  describe.each(["the primary checkout", "a worktree"])("a git switch in %s", (where) => {
    let path = "";
    const switchTo = (...args: string[]): string => git("-C", path, "switch", "-q", ...args);
    const create = (before: (statement: string) => unknown, opts: { from?: string; fresh?: boolean } = {}): Promise<unknown> =>
      inside(path, before, async (context) => createBranchDb(context, await settleCheckout(context.ctx, path), opts));
    beforeEach(async () => {
      path = where === "a worktree" ? project.feature : project.repo;
      switchTo("-c", "b");
      await ok("new", "--worktree", path);
      switchTo("-c", "a");
    });

    it("before a reset gets to the clone: nothing is replaced, and both branches keep their own", async () => {
      await ok("new", "--worktree", path);
      await sql("shop_dev_a", "DELETE FROM item");
      const reset = inside(
        path,
        at("CREATE DATABASE", () => switchTo("b")),
        (context) => resetBranchDb(context, "shop_dev_a", path, { fresh: true })
      );
      await expect(reset).rejects.toThrow(/was switched from a to b meanwhile — nothing was cloned\. Switch back and run it again$/);
      expect(await items("shop_dev_a")).toBe(0);
      expect(await editMeta("shop_dev_b")).toMatchObject({ worktreeBranch: "b" });
      expect(await editMeta("shop_dev_a")).toMatchObject({ worktreeBranch: "a" });
      await ok("env", "--worktree", path);
      expect(JSON.parse((await ok("env", "--json", "--worktree", path)).out)).toMatchObject({ database: "shop_dev_b" });
      switchTo("a");
      expect(await usedAt(path)).toBe("shop_dev_a");
    }, 60_000);

    it("to no branch at all: it says that too", async () => {
      await expect(create(at("CREATE DATABASE", () => switchTo("--detach")))).rejects.toThrow(
        "switched from a to a detached HEAD meanwhile"
      );
    }, 60_000);

    it.each([
      ["a clone", 'CREATE DATABASE "shop_dev_a"', {}],
      ["a fork", 'CREATE DATABASE "shop_dev_a"', { from: "shop_dev_feature" }],
    ])(
      "while %s is made: it is there for the branch it was for, once that is back",
      async (_what, text, opts) => {
        await expect(
          create(
            at(text, () => switchTo("b")),
            opts
          )
        ).rejects.toThrow(
          /was switched from a to b meanwhile — shop_dev_a is there, but no env file leads to it\. Switch back and run `branchkit new`$/
        );
        expect(JSON.parse((await ok("env", "--json", "--worktree", path)).out)).toMatchObject({ database: "shop_dev_b" });
        await sql("shop_dev_a", "INSERT INTO item VALUES (3)");
        switchTo("a");
        expect((await ok("new", "--worktree", path)).out).toContain("shop_dev_a is already there");
        expect([await usedAt(path), await items("shop_dev_a")]).toEqual(["shop_dev_a", 3]);
      },
      60_000
    );
  });

  it("claims nothing for a branch that is no longer there when it looks which database that gets", async () => {
    const { repo } = project;
    git("switch", "-q", "-c", "b");
    await ok("new", "--worktree", repo);
    git("switch", "-q", "-c", "c");
    git("switch", "-q", "-c", "a");
    const create = (to: string): Promise<unknown> =>
      inside(
        repo,
        at("shobj_description", () => git("switch", "-q", to)),
        async (context) => createBranchDb(context, await settleCheckout(context.ctx, repo))
      );
    await expect(create("c")).rejects.toThrow(/where a works on the base database shop\nIt was switched to another branch meanwhile$/);
    git("switch", "-q", "a");
    await expect(create("b")).rejects.toThrow("was switched from a to b meanwhile — nothing was cloned");
    expect(await usedAt(repo)).toBe("shop_dev_b");
    expect(await dbNames()).toEqual(["shop", "shop_dev_b", "shop_dev_feature", "shop_snapshot"]);
    git("switch", "-q", "a");
    expect(JSON.parse((await ok("env", "--json", "--worktree", repo)).out)).toMatchObject({ database: null });
  }, 60_000);

  it("makes one without a record of its worktree where git's folder can't be written, as in a sandbox", async () => {
    const records = join(project.repo, ".git", "worktrees", "hotfix");
    chmodSync(records, 0o555);
    try {
      await ok("new", "--worktree", project.hotfix);
      const meta = await editMeta("shop_dev_hotfix");
      expect(meta).toMatchObject({ clonedFrom: "shop_snapshot" });
      expect(Object.keys(meta).filter((key) => key.startsWith("worktree"))).toEqual([]);
      expect(await usedAt(project.hotfix)).toBe("shop_dev_hotfix");
    } finally {
      chmodSync(records, 0o755);
    }
  }, 60_000);

  it("is there also when it can't be told how old its data is", async () => {
    const refuse = (statement: string): void => {
      if (statement.includes("pg_stat_database") || statement.includes("writes")) {
        throw new Error("permission denied");
      }
    };
    const made = await inside(project.hotfix, refuse, async (context) =>
      createBranchDb(context, await settleCheckout(context.ctx, project.hotfix))
    );
    expect(made).toMatchObject({ database: "shop_dev_hotfix", existing: null, snapshot: null });
  }, 60_000);

  it("keeps a primary checkout without a branch on the base", async () => {
    git("switch", "-q", "--detach");
    await ok("use-base", "--worktree", project.repo);
    expect(readFileSync(join(project.repo, ".env"), "utf8")).toBe(`DATABASE_URL=${project.uriFor("shop")}\n`);
    expect(JSON.parse((await ok("status", "--json", "--worktree", project.repo)).out)).toMatchObject({ database: "shop" });
  }, 60_000);
});
