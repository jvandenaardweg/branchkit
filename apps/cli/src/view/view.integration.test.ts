/**
 * What a key in the interactive view does to the databases, and what it does when that is not possible: against a real
 * Postgres of its own (testcontainers) and real git worktrees. Needs Docker and pg_dump/pg_restore on PATH; skips (never
 * fails) without them.
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

import { clearGitCaches } from "@branchkit/node/git";
import { Client } from "pg";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { buildContext, type CliContext } from "../context";
import { clear, key, type } from "../testing/guided";
import { programsIn } from "../testing/on-path";
import { interrupted, useProject } from "../testing/project";
import { cliFile, startReleases } from "../testing/releases";
import { systemPgMajor, toolsCanBeMissing } from "../testing/system-pg";
import { early, pick, press, type Pressed } from "../testing/view-keys";
import { interact } from "./view";

const machine = vi.hoisted(() => ({ hasTools: true }));

vi.mock("node:fs", async (original) => {
  const { withoutInstalls } = await import("../testing/on-path");

  return withoutInstalls(await original(), () => !machine.hasTools);
});

vi.mock("../version", () => ({ VERSION: "0.3.1" }));

const major = systemPgMajor();
const suite = major === null ? describe.skip : describe;

suite("the interactive view against a real Postgres", () => {
  const project = useProject(major as number);
  const { dbNames, ok, sql, uriFor } = project;
  const items = async (db: string): Promise<number> => Number((await sql(db, "SELECT count(*)::int AS count FROM item"))[0].count);
  const isPinned = async (db: string): Promise<boolean> => "protectedAt" in (await project.editMeta(db));

  afterEach(() => {
    machine.hasTools = true;
  });

  /** A frame as one line, however its lines were folded. */
  const plain = (frame: string | undefined): string => (frame ?? "").replaceAll("\u001B[K", "").replaceAll(/\s+/g, " ");

  /** Press `steps` in the view of the checkout at `at`, with `change` made to what it works with. `last`: what it showed in the end. */
  async function view(
    at: string,
    steps: Parameters<typeof press>[1],
    opts: Parameters<typeof press>[2] & { change?: (context: CliContext) => CliContext } = {}
  ): Promise<Pressed & { last: string }> {
    clearGitCaches();
    const context = await buildContext({ worktree: at }, () => undefined);

    try {
      const pressed = await press(opts.change?.(context) ?? context, steps, opts);

      await Promise.all(pressed.running.map((job) => job.done));

      return { ...pressed, last: plain(pressed.frames.at(-1)) };
    } finally {
      await context.dispose();
    }
  }

  const at = (row: string): { row: string } => ({ row });

  it("shows a worktree whose branchkit.json can't be used too, and says that once something is done there", async () => {
    writeFileSync(join(project.feature, "branchkit.json"), "{");
    const { frames, last } = await view(project.repo, [at("feature"), pick("write env file")]);

    expect(frames.length).toBeGreaterThan(1);
    expect(last).toContain("branchkit.json is not valid JSON");

    rmSync(join(project.feature, "branchkit.json"));
    // The same for the primary checkout, off the main branch, whose file is for all of them.
    project.git("switch", "-q", "-c", "side");
    writeFileSync(join(project.repo, "branchkit.json"), "{");
    expect((await view(project.feature, [at("feature")])).last).toContain("Env file .env ✓ points here");
  });

  /** A server that answers nothing from `close` to `open`, and is gone from `fail` on. */
  function server(): { change(context: CliContext): CliContext; close(): void; fail(): void; open(): void } {
    let opened = Promise.resolve();
    let release: () => void = () => undefined;
    let failing = false;

    return {
      change: (context) => {
        const { connector } = context.ctx;

        const withClient: typeof connector.withClient = (db, fn) =>
          failing
            ? Promise.reject(new Error("the server is gone"))
            : connector.withClient(db, (client) =>
                fn({
                  query: async (text, values) => {
                    await opened;

                    if (failing) {
                      throw new Error("the server is gone");
                    }

                    return client.query(text, values);
                  },
                })
              );

        return { ...context, ctx: { ...context.ctx, connector: { withClient } } };
      },
      close: () => {
        opened = new Promise((resolve) => {
          release = resolve;
        });
      },
      fail: () => {
        failing = true;
        release();
      },
      open: () => release(),
    };
  }

  it("saves a checkpoint, rolls back to it, and drops it with its database", async () => {
    const saved = await view(project.feature, [
      pick("checkpoint"),
      ...key("escape"),
      pick("checkpoint"),
      clear,
      // Nothing typed is no name.
      ...key("return"),
      pick("checkpoint"),
      clear,
      ...type("before"),
      ...key("return"),
    ]);

    expect(saved.frames[0]).not.toContain("has no database yet");
    expect(saved.frames.filter((frame) => frame.includes("cancelled"))).not.toHaveLength(0);
    expect(saved.last).toContain('saved checkpoint "before" of shop_dev_feature');
    expect(await dbNames()).toEqual(["ckpt_shop_dev_feature_before", "shop", "shop_dev_feature", "shop_snapshot"]);

    await sql("shop_dev_feature", "DELETE FROM item");
    const rolledBack = await view(project.feature, [at("before"), pick("restore"), ...key("y")]);

    expect(rolledBack.frames.join("")).toContain('Roll shop_dev_feature back to checkpoint "before"? Everything written since is lost.');
    expect(rolledBack.last).toContain('rolled shop_dev_feature back to checkpoint "before"');
    expect(await items("shop_dev_feature")).toBe(2);

    const dropped = await view(project.feature, [at("feature"), pick("rm"), ...key("y")]);

    expect(dropped.frames.join("")).toContain("Drop shop_dev_feature and its checkpoint? Its data is lost.");
    expect(dropped.last).toContain("dropped shop_dev_feature");
    expect(await dbNames()).toEqual(["shop", "shop_snapshot"]);
  }, 60_000);

  it("warns before a reset or a drop that loses the only copy of rows, without waiting for the server", async () => {
    const only = "80 rows are only in shop_dev_feature: the last merge into shop left them behind.";

    await project.editMeta("shop_dev_feature", { leftBehind: "80" });
    const { change, close, open } = server();

    // As behind a copy of another database: the one connection is taken.
    const { frames } = await view(project.feature, [at("feature"), close, pick("reset"), ...key("n"), pick("rm"), ...key("n"), open], {
      change,
    });

    const asked = [
      ...new Set(frames.map(plain).flatMap((frame) => /(?:80 rows .*)?(?:Replace|Drop) shop_dev_feature.*lost\./.exec(frame)?.[0] ?? [])),
    ];

    expect(asked).toEqual([
      `${only} Replace shop_dev_feature with a fresh clone of the snapshot? Its data is lost.`,
      `${only} Drop shop_dev_feature? Its data is lost.`,
    ]);

    expect((await view(project.feature, [at("feature"), pick("rm"), ...key("y")])).last).toContain("dropped shop_dev_feature");
  }, 60_000);

  it.each(["reset", "rm"])(
    "does nothing on a yes to %s when a merge left rows behind since it asked, and warns the next time",
    async (action) => {
      const merged = () => project.editMeta("shop_dev_feature", { leftBehind: "1" });
      const only = "1 row is only in shop_dev_feature: the last merge into shop left it behind";
      const { frames } = await view(project.feature, [at("feature"), pick(action), merged, ...key("y"), pick(action)]);

      expect(frames.map(plain).some((frame) => frame.includes(`error: ${only} — nothing done`))).toBe(true);
      expect(plain(frames.findLast((frame) => frame.includes("[y/N]")))).toContain(`${only}. `);
      expect(await dbNames()).toContain("shop_dev_feature");
    },
    60_000
  );

  it("says how many connections a reset closed", async () => {
    const app = new Client({ connectionString: uriFor("shop_dev_feature") });

    app.on("error", () => undefined);
    await app.connect();

    const [first, second] = [
      await view(project.feature, [at("feature"), pick("reset"), ...key("y")]),
      await view(project.feature, [at("feature"), pick("reset"), ...key("y")]),
    ];

    expect(first.last).toContain("closed 1 open connection to shop_dev_feature: restart an app that does not connect again by itself");
    expect(second.last).toContain("shop_dev_feature reset");
    expect(second.last).not.toContain("closed");
  }, 60_000);

  it("keeps a pinned database, and every checkpoint of it", async () => {
    await ok("checkpoint", "save", "before", "--worktree", project.feature);
    const pinned = await view(project.feature, [at("feature"), pick("protect"), pick("rm"), ...key("y")]);

    expect(pinned.frames.join("")).toContain("protected shop_dev_feature");
    expect(pinned.last).toMatch(/error: .*shop_dev_feature.* is protected/);
    expect(await dbNames()).toEqual(["ckpt_shop_dev_feature_before", "shop", "shop_dev_feature", "shop_snapshot"]);
    expect(await isPinned("shop_dev_feature")).toBe(true);

    expect((await view(project.feature, [at("feature"), pick("unprotect")])).last).toContain("unprotected shop_dev_feature");
    expect(await isPinned("shop_dev_feature")).toBe(false);
  }, 60_000);

  it("pins a database that something else made, which no branch gets by that", async () => {
    await sql("postgres", 'CREATE DATABASE "shop_dev_test"');
    const path = join(project.tmp, "test");

    execFileSync("git", ["-C", project.repo, "worktree", "add", "-q", "-b", "test", path]);

    for (const [verb, pinned] of [
      ["protect", true],
      ["unprotect", false],
    ] as const) {
      expect((await view(project.feature, [at("shop_dev_test"), pick(verb)])).last).toContain(`${verb}ed shop_dev_test`);
      expect(await isPinned("shop_dev_test")).toBe(pinned);
      await expect(ok("new", "--worktree", path)).rejects.toThrow("nothing records that Branchkit made it");
    }
  }, 60_000);

  it("backs the base up, and restores and drops a backup", async () => {
    await view(project.feature, [at("shop "), pick("back up")]).then(({ last }) => expect(last).toMatch(/backed up to shop_bak_\d+/));
    const backup = (await dbNames()).find((name) => name.startsWith("shop_bak_")) ?? "";

    expect(await items(backup)).toBe(2);

    await sql("shop", "INSERT INTO item VALUES (3)");
    const restored = await view(project.feature, [at(backup), pick("restore"), ...key("y")]);

    expect(restored.frames.join("")).toContain(`Restore ${backup} over shop? The current base is backed up first.`);
    expect(restored.last).toContain(`restored ${backup} over shop`);
    expect(await items("shop")).toBe(2);

    const dropped = await view(project.feature, [at(backup), pick("rm"), ...key("n"), pick("rm"), ...key("y")]);

    expect(dropped.frames.join("")).toContain(`Drop backup ${backup}? Its data is lost.`);
    expect(dropped.last).toContain(`dropped ${backup}`);
    // The one that the restore made is still there.
    expect((await dbNames()).filter((name) => name.startsWith("shop_bak_"))).toHaveLength(1);
  }, 60_000);

  it("locks what a running action works on, and waits for it before it quits", async () => {
    const { change, close, open } = server();

    const { frames, last } = await view(
      project.feature,
      [at("feature"), close, pick("protect"), ...early([pick("checkpoint")]), ...early(key("q")), open, ...key("escape")],
      {
        change,
      }
    );

    expect(frames.some((frame) => frame.includes("checkpoint waits for the running action on this database to finish"))).toBe(true);
    expect(frames.some((frame) => frame.includes("still running — wait for it to finish, or press ctrl+c to quit anyway"))).toBe(true);
    expect(last).toContain("what you can do");
    expect(await isPinned("shop_dev_feature")).toBe(true);
  }, 60_000);

  it("says that an action is done when it no longer keeps anything waiting", async () => {
    const slow = (context: CliContext): CliContext => {
      const withClient: typeof context.ctx.connector.withClient = async (db, fn) => {
        await sleep(100); // Longer than between two frames, so that one is drawn while the list is read again.

        return context.ctx.connector.withClient(db, fn);
      };

      return { ...context, ctx: { ...context.ctx, connector: { withClient } } };
    };

    const { frames } = await view(project.feature, [at("feature"), pick("protect")], { change: slow });

    const [running, done] = ["protect: shop_dev_feature", "protected shop_dev_feature"].map((text) =>
      frames.filter((frame) => frame.includes(text))
    );

    expect(running).not.toHaveLength(0);
    expect(done).not.toHaveLength(0);
    expect(done.filter((frame) => running.includes(frame))).toEqual([]);
  }, 60_000);

  it("does nothing on a yes for a row that went away while it asked", async () => {
    await ok("new", "--worktree", project.hotfix);
    const { change, close, open } = server();

    const { frames, last } = await view(
      project.feature,
      [
        at("shop_dev_hotfix"),
        close,
        { ctrl: true, name: "r" },
        ...early([pick("rm")]),
        async (drawn) => {
          await sql("postgres", 'DROP DATABASE "shop_dev_hotfix"');
          open();
          await vi.waitFor(() => expect(drawn.at(-1)).not.toContain("● shop_dev_hotfix"));
        },
        ...key("y"),
      ],
      { change }
    );

    expect(frames.some((frame) => frame.includes("Drop shop_dev_hotfix? Its data is lost."))).toBe(true);
    expect(last).toContain("the tree changed meanwhile — nothing done");
    expect(await dbNames()).toEqual(["shop", "shop_dev_feature", "shop_snapshot"]);
  }, 60_000);

  it("does not drop a database that took the name of the one it asked about", async () => {
    await ok("new", "--worktree", project.hotfix);

    const replace = async (name: string, from: string): Promise<void> => {
      await sql("postgres", `DROP DATABASE "${name}"`);
      await sql("postgres", `CREATE DATABASE "${name}" TEMPLATE "${from}"`);
    };

    const { frames, last } = await view(project.feature, [
      at("shop_dev_hotfix"),
      pick("rm"),
      () => replace("shop_dev_hotfix", "shop"),
      ...key("y"),
    ]);

    expect(frames.some((frame) => frame.includes("Drop shop_dev_hotfix? Its data is lost."))).toBe(true);
    expect(last).toContain("error: shop_dev_hotfix was dropped or replaced meanwhile — nothing done");
    expect(await dbNames()).toContain("shop_dev_hotfix");

    // It has looked again: the same keys now are about the one that is there.
    const again = await view(project.feature, [
      at("shop_dev_hotfix"),
      () => replace("shop_dev_hotfix", "shop"),
      pick("rm"),
      ...key("y"),
      pick("rm"),
      ...key("y"),
    ]);

    expect(again.frames.join("")).toContain("nothing done");
    expect(again.last).toContain("dropped shop_dev_hotfix");
  }, 60_000);

  it("does nothing else to such a database either, nor with one of its checkpoints", async () => {
    await ok("checkpoint", "save", "before", "--worktree", project.feature);
    const checkpoint = "ckpt_shop_dev_feature_before";

    /** Another one with the same name, that still belongs to the worktree. */
    const replace = async (name: string): Promise<void> => {
      const meta = JSON.stringify(await project.editMeta(name));

      await sql("postgres", `DROP DATABASE "${name}"`);
      await sql("postgres", `CREATE DATABASE "${name}" TEMPLATE shop`);
      await sql("postgres", `COMMENT ON DATABASE "${name}" IS '${meta}'`);
      await sql(name, "INSERT INTO item VALUES (7)");
    };

    const refused = async (row: string, replaced: string, action: string): Promise<void> => {
      const swap = (): Promise<void> => replace(replaced);
      const steps = action === "protect" ? [swap, pick(action)] : [pick(action), swap, ...key("y")];
      const { last } = await view(project.feature, [at(row), ...steps]);

      expect(last, action).toContain(`error: ${replaced} was dropped or replaced meanwhile — nothing done`);
      expect(await items(replaced), action).toBe(3);
    };

    await refused("shop_dev_feature", "shop_dev_feature", "reset");
    await refused("shop_dev_feature", "shop_dev_feature", "promote");
    await refused("shop_dev_feature", "shop_dev_feature", "protect");
    await refused("shop_dev_feature", checkpoint, "rm");
    await refused("before", "shop_dev_feature", "restore");
    await refused("before", checkpoint, "restore");
    expect(await items("shop")).toBe(2);
    expect(await isPinned("shop_dev_feature")).toBe(false);
  }, 60_000);

  it("leaves the screen alone until there is something to show, so ctrl+c still ends it", async () => {
    clearGitCaches();
    const context = await buildContext({ worktree: project.feature }, () => undefined);
    const { change, close, open } = server();
    const did: string[] = [];

    close();

    const opened = interact(change(context), {
      color: false,
      columns: () => 140,
      copy: () => Promise.resolve("tool"),
      enter: () => did.push("enter"),
      leave: () => did.push("leave"),
      readKey: () => Promise.resolve({ name: "q" }),
      rows: () => 40,
      write: () => did.push("write"),
    });

    await new Promise((resolve) => {
      setTimeout(resolve, 200);
    });

    expect(did).toEqual([]);
    open();
    await opened;
    expect(did).toEqual(["enter", "write", "leave"]);
    await context.dispose();
  }, 60_000);

  it("stays open when the server goes away, and says what failed", async () => {
    const { change, close, fail } = server();

    const { frames, last } = await view(project.feature, [at("feature"), close, pick("protect"), fail, { ctrl: true, name: "r" }], {
      change,
    });

    expect(frames.some((frame) => frame.includes("error: the server is gone"))).toBe(true);
    expect(last).toContain("reload failed: the server is gone");
    // What was there is still on screen.
    expect(last).toContain("shop_dev_feature");
  }, 60_000);

  /** A server whose answers from `hold` to `stop` only come after `release`. */
  function lateServer(): { change(context: CliContext): CliContext; hold(): void; release(): void; stop(): Promise<void> } {
    let held: Promise<void> | null = null;
    let waiting = 0;
    let release: () => void = () => undefined;

    return {
      change: (context) => {
        const { connector } = context.ctx;

        const withClient: typeof connector.withClient = async (db, fn) => {
          const until = held;
          // Its connection is free again meanwhile, for who asks next.
          const result = await connector.withClient(db, fn);

          waiting += until === null ? 0 : 1;
          await until;

          return result;
        };

        return { ...context, ctx: { ...context.ctx, connector: { withClient } } };
      },
      hold: () => {
        held = new Promise((resolve) => {
          release = resolve;
        });
      },
      release: () => release(),
      stop: async () => {
        await vi.waitFor(() => expect(waiting).toBeGreaterThan(0));
        held = null;
      },
    };
  }

  const reload = { ctrl: true, name: "r" };
  const shows = (text: string) => (frames: string[]) => vi.waitFor(() => expect(frames.at(-1)).toContain(text), { timeout: 10_000 });

  it("does not go back to what an older look at the server found", async () => {
    const { change, hold, release, stop } = lateServer();

    const { last } = await view(
      project.feature,
      [
        hold,
        reload,
        stop,
        () => ok("new", "--worktree", project.hotfix),
        ...early([reload]),
        shows("shop_dev_hotfix"),
        release,
        ...key("x"),
      ],
      { change }
    );

    expect(last).toContain("shop_dev_hotfix");
  }, 60_000);

  it("goes on showing what still runs when something else is done", async () => {
    const { change, close, open } = server();

    const { copied } = await view(
      project.feature,
      [
        at("feature"),
        close,
        pick("protect"),
        ...early(key("home")),
        ...early([pick("copy url")]),
        shows("copied the connection string of shop"),
        open,
        ...key("x"),
      ],
      { change }
    );

    expect(copied).toEqual([uriFor("shop")]);
    expect(await isPinned("shop_dev_feature")).toBe(true);
  }, 60_000);

  it("stays where it is when the worktree goes away that it did something for", async () => {
    const { last } = await view(project.feature, [at("hotfix"), pick("new")], {
      change: (context) =>
        interrupted(context, () => {
          // Written last: what comes after it only looks.
          if (!existsSync(join(project.hotfix, ".env"))) {
            return;
          }

          project.git("worktree", "remove", "--force", project.hotfix);
          clearGitCaches();
        }),
    });

    expect(last).toContain("shop_dev_hotfix ready");
    expect(plain(last)).toMatch(/shop_dev_hotfix .* orphan/);
    expect(existsSync(project.hotfix)).toBe(false);
  }, 60_000);

  it("writes the shared database to the env file of a worktree that is on it", async () => {
    await ok("use-base", "--worktree", project.hotfix);
    const { last } = await view(project.feature, [at("hotfix"), pick("write env file")]);

    expect(last).toContain("wrote DATABASE_URL to");
    expect(readFileSync(join(project.hotfix, ".env"), "utf8")).toBe(`DATABASE_URL=${uriFor("shop")}\n`);
  }, 60_000);

  it("gives a worktree the shared database when its branch makes the name of another one's", async () => {
    const other = join(project.tmp, "other");

    project.git("worktree", "add", "-q", "-b", "Feature!", other);
    const { last } = await view(project.repo, [at("Feature!"), pick("use-base")]);

    expect(last).toContain("now uses the shared shop");
    expect(await dbNames()).toContain("shop_dev_feature");
  }, 60_000);

  it("forks a database for the branch of the primary checkout", async () => {
    project.git("switch", "-q", "-c", "prices");
    await sql("shop_dev_feature", "INSERT INTO item VALUES (3)");
    const { last } = await view(project.repo, [at("feature"), pick("new from this")]);

    expect(last).toContain("shop_dev_prices ready — DATABASE_URL written to ");
    expect(await items("shop_dev_prices")).toBe(3);
  }, 60_000);

  it("forks a database for the worktree that it was opened in, once", async () => {
    await sql("shop_dev_feature", "INSERT INTO item VALUES (3)");
    const { last } = await view(project.hotfix, [at("shop_dev_feature"), pick("new from this")]);

    expect(last).toContain("shop_dev_hotfix ready");
    expect(await items("shop_dev_hotfix")).toBe(3);
  }, 60_000);

  it("says which database keeps what the base was before a promote", async () => {
    const { last } = await view(project.feature, [at("feature"), pick("promote"), ...key("y")]);
    const backup = (await dbNames()).find((name) => name.startsWith("shop_bak_"));

    expect(last).toContain(`promoted shop_dev_feature into shop — the old one is kept as ${String(backup)}`);
  }, 60_000);

  it("makes a base again by a promote when that is gone, with nothing to compare it with", async () => {
    await sql("postgres", 'DROP DATABASE "shop"');
    const { frames, last } = await view(project.feature, [at("feature"), pick("promote"), ...key("y")]);

    expect(frames.map(plain)).toContainEqual(expect.stringMatching(/could not compare shop_dev_feature with shop/));
    expect(last).toMatch(/promoted shop_dev_feature into shop(?! — the old one)/);
    expect(await items("shop")).toBe(2);
  }, 60_000);

  it("moves through what can be done, from the first to the last, and goes back", async () => {
    const chosen = (frame: string): string[] => /^ ❯ ([\w-]+)/mu.exec(frame.replaceAll("\r", ""))?.slice(1) ?? [];

    const { frames, last } = await view(project.feature, [
      at("feature"),
      ...key("return", "down", "j", "up", "k", "k", "x", "end", "down", "home"),
      // One that has no name.
      { sequence: "é" },
      ...key("escape", "return", "q"),
    ]);

    expect(frames.flatMap(chosen)).toEqual(["diff", "sync", "merge", "sync", "diff", "diff", "diff", "rm", "rm", "diff", "diff", "diff"]);
    expect(last).toContain("what you can do");
  }, 60_000);

  it("keeps to what was chosen when a job that ends changes the list, and does nothing once that is gone", async () => {
    const { change, close, open } = server();
    const gone = (frames: string[]): unknown => vi.waitFor(() => expect(frames.at(-1)).not.toContain("new from this"), { timeout: 10_000 });

    /** `new` for hotfix, which ends while the list of feature is open with the cursor where `moves` go. */
    const during = async (...moves: string[]): ReturnType<typeof view> =>
      view(
        project.hotfix,
        [
          at("hotfix"),
          close,
          pick("new"),
          ...early([at("shop_dev_feature"), ...key("return", ...moves)]),
          open,
          gone,
          ...key("return", "n"),
        ],
        { change }
      );

    const onLast = await during("end");

    expect(onLast.frames.some((frame) => frame.includes("❯ rm") && frame.includes("new from this"))).toBe(true);
    expect(onLast.frames.some((frame) => frame.includes("❯ rm") && !frame.includes("new from this"))).toBe(true);
    expect(onLast.frames.join("")).toContain("Drop shop_dev_feature?");
    // What the job had to say is there once nothing is in front of it.
    expect(onLast.last).toContain("shop_dev_hotfix ready");

    await ok("rm", "--yes", "--worktree", project.hotfix);
    const onGone = await during("down", "down", "down", "down", "down", "down");

    expect(onGone.frames.some((frame) => frame.includes("❯ new from this"))).toBe(true);
    expect(onGone.last).toContain("the tree changed meanwhile — nothing done");
  }, 60_000);

  describe("a merge and a sync", () => {
    const names = async (db: string): Promise<string> =>
      (await sql(db, "SELECT string_agg(id || name, ' ' ORDER BY id) AS all FROM person"))[0].all as string;

    beforeEach(async () => {
      await sql("shop", "CREATE TABLE person (id int PRIMARY KEY, name text); INSERT INTO person VALUES (1, 'a'), (2, 'b')");
      await ok("reset", "--yes", "--worktree", project.feature);
    });

    it("show what they do, do that on a yes, and say how to undo it", async () => {
      await sql("shop_dev_feature", "UPDATE person SET name = 'A' WHERE id = 1");
      await sql("shop", "INSERT INTO person VALUES (3, 'c')");

      const { frames, last } = await view(project.repo, [
        at("feature"),
        pick("merge"),
        ...key("n"),
        pick("merge"),
        ...key("y"),
        pick("sync"),
        ...key("y"),
      ]);

      const shown = frames.map(plain);

      expect(shown).toContainEqual(expect.stringContaining("→ find what changed in shop_dev_feature"));

      expect(shown).toContainEqual(
        expect.stringMatching(
          /shop_dev_feature into shop TABLE ROWS person 1 changed .*`branchkit undo feature` takes them back\. Continue\? \[y\/N\]/
        )
      );

      expect(shown).toContainEqual(expect.stringContaining("cancelled"));

      expect(shown).toContainEqual(expect.stringContaining("merged shop_dev_feature into shop — `branchkit undo feature` takes it back"));

      expect(last).toContain("synced shop into shop_dev_feature — `branchkit undo feature` takes it back");
      expect([await names("shop"), await names("shop_dev_feature")]).toEqual(["1A 2b 3c", "1A 2b 3c"]);

      const again = await view(project.feature, [at("feature"), pick("merge"), ...key("y")]);

      expect(again.frames.map(plain)).toContainEqual(
        expect.stringMatching(/nothing to merge: shop has what changed in shop_dev_feature Press any key to go back\./)
      );
    }, 60_000);

    it("leave a conflict to the command, and say which tables no merge touches", async () => {
      writeFileSync(join(project.repo, "branchkit.json"), '{ "merge": { "skip": ["item"] } }');

      for (const [db, name] of [
        ["shop", "x"],
        ["shop_dev_feature", "y"],
      ]) {
        await sql(db, `UPDATE person SET name = '${name}' WHERE id = 1`);
      }

      const { frames } = await view(project.feature, [at("feature"), pick("merge"), ...key("y")]);
      const page = plain(frames.findLast((frame) => frame.includes("1 conflict")));

      expect(page).toContain("note: with --skip item, from the project's branchkit.json");
      expect(page).toContain("Only the command can settle a conflict: `branchkit merge feature --take …` Press any key to go back.");
      expect(await names("shop")).toBe("1x 2b");
    }, 60_000);

    it("do nothing on a yes when they would do something else by then", async () => {
      await sql("shop_dev_feature", "UPDATE person SET name = 'A' WHERE id = 1");

      const { last } = await view(project.feature, [
        at("feature"),
        pick("merge"),
        shows("Continue? [y/N]"),
        () => sql("shop_dev_feature", "UPDATE person SET name = 'B' WHERE id = 2"),
        ...key("y"),
      ]);

      expect(last).toContain("error: what a merge does changed since it was shown — nothing done");
      expect(await names("shop")).toBe("1a 2b");
    }, 60_000);

    it("show every warning in full, above the question", async () => {
      await sql("shop", "CREATE TABLE topic (id serial PRIMARY KEY, name text); CREATE TABLE note (id uuid PRIMARY KEY, body text)");
      await ok("reset", "--yes", "--worktree", project.feature);
      await sql("shop", "INSERT INTO topic (name) VALUES ('of the base')");

      await sql(
        "shop_dev_feature",
        "INSERT INTO topic (name) VALUES ('of the branch'); INSERT INTO note VALUES (gen_random_uuid(), 'see /topics/1')"
      );

      const { frames } = await view(project.feature, [at("feature"), pick("merge"), ...key("n")], { rows: 14 });

      expect(frames.map(plain)).toContainEqual(
        expect.stringMatching(
          /warning: note\.body seems to hold the id of a row of topic that stays behind.*--skip note.*Continue\? \[y\/N\]/
        )
      );
    }, 60_000);

    it("leave a database that another clone works with alone, as the command does", async () => {
      const clone = join(project.tmp, "clone");
      const theirs = join(project.tmp, "theirs");

      project.git("clone", "-q", project.repo, clone);
      writeFileSync(join(clone, ".env"), readFileSync(join(project.repo, ".env")));
      project.git("-C", clone, "worktree", "add", "-q", "-b", "report", theirs);
      await ok("new", "--worktree", theirs);
      await sql("shop", "INSERT INTO person VALUES (3, 'c')");
      const { frames } = await view(project.repo, [at("shop_dev_report"), pick("sync"), ...key("y")]);

      expect(frames.map(plain)).toContainEqual(
        expect.stringMatching(/shop_dev_report was not synced .*shop_dev_report belongs to another clone of this repository/)
      );

      expect(await names("shop_dev_report")).toBe("1a 2b");
    }, 60_000);

    it("give up looking on esc", async () => {
      const { change, close, open } = server();

      const { frames, last } = await view(
        project.feature,
        [at("feature"), close, pick("merge"), ...early(key("escape")), shows("cancelled"), open],
        { change }
      );

      expect(frames.map(plain)).toContainEqual(expect.stringContaining("Press Esc to cancel."));
      expect(last).toContain("cancelled");
      expect(await ok("merge", "feature", "--yes", "--worktree", project.repo)).toMatchObject({ code: 0 });
    }, 60_000);

    it("say why they can't be done, and work without a worktree too", async () => {
      await ok("protect", "--worktree", project.feature);
      await sql("shop", "INSERT INTO person VALUES (3, 'c')");
      const refused = await view(project.feature, [at("feature"), pick("sync"), ...key("y")]);

      expect(refused.frames.map(plain)).toContainEqual(expect.stringMatching(/shop_dev_feature was not synced .*is protected/));
      expect(await names("shop_dev_feature")).toBe("1a 2b");

      await sql("shop_dev_feature", "UPDATE person SET name = 'A' WHERE id = 1");
      project.git("worktree", "remove", "--force", project.feature);

      expect((await view(project.repo, [at("shop_dev_feature"), pick("merge"), ...key("y")])).last).toContain(
        "merged shop_dev_feature into shop"
      );

      expect(await names("shop")).toBe("1A 2b 3c");
    }, 60_000);
  });

  describe("the page that compares", () => {
    /** The last it showed, before the way back to the databases. */
    const page = ({ frames }: Pressed): string => plain(frames.findLast((frame) => frame.includes("  ›  ")));
    /** Into the table of prices, until its rows are there. */
    const prices = (): Parameters<typeof press>[1] => [at("feature"), pick("diff"), ...key("down", "return"), shows("COLUMNS THAT DIFFER")];

    beforeEach(async () => {
      await sql("shop", "CREATE TABLE price (id int PRIMARY KEY, amount int); INSERT INTO price VALUES (1, 10), (2, 20)");
      await ok("reset", "--yes", "--worktree", project.feature);
      await sql("shop_dev_feature", "UPDATE price SET amount = amount + 1; CREATE INDEX ON item ((id + 1))");
    });

    it("says that a row is gone, when that happened since", async () => {
      const remove = async (): Promise<void> => {
        for (const db of ["shop", "shop_dev_feature"]) {
          await sql(db, "DELETE FROM price WHERE id = 1");
        }
      };

      expect(page(await view(project.feature, [...prices(), remove, ...key("return", "x")]))).toContain(
        "This row is gone from both since they were compared."
      );
    }, 60_000);

    it("shows the row that was opened last, whichever is read first", async () => {
      const { change, hold, release, stop } = lateServer();
      const second = early(key("escape", "down", "return"));
      const steps = [...prices(), hold, ...key("return"), stop, ...second, shows("21"), release, ...key("x")];

      expect(page(await view(project.feature, steps, { change }))).toMatch(/price › 2 .*amount 20 21/);
    }, 60_000);

    it("reads a table once, and none that has no rows to compare", async () => {
      const asked: string[] = [];
      const change = (context: CliContext): CliContext => interrupted(context, (text) => asked.push(text));
      const forget = (): void => void asked.splice(0);
      const again = key("escape", "return", "escape", "up", "return", "x");
      const shown = page(await view(project.feature, [...prices(), forget, ...again], { change }));

      expect(asked).toEqual([]);
      expect(shown).toContain("› item");
    }, 60_000);

    it("waits for the comparison whatever is pressed, also of a database whose worktree is gone", async () => {
      project.git("worktree", "remove", "--force", project.feature);
      const { change, close, open } = server();
      const steps = [at("shop_dev_feature"), close, pick("diff"), ...early(key("x")), open, ...key("x")];

      expect(page(await view(project.repo, steps, { change }))).toMatch(/price same 2 changed/);
    }, 60_000);
  });

  it("moves by a row, a page and to both ends", async () => {
    const selected = ({ frames }: Pressed): string[] =>
      frames.map((frame) => /^❯\W*([\w-]+)/mu.exec(frame.replaceAll("\r", ""))?.[1] ?? "?");

    const moved = selected(
      await view(project.feature, key("home", "down", "j", "up", "k", "k", "end", "down", "pageup", "pagedown", "pageup"), { rows: 8 })
    );

    const [base, own, other] = ["shop", "shop_dev_feature", "hotfix"];

    // It starts on this worktree's own database, and a page is two rows here.
    expect(moved).toEqual([own, base, own, other, own, base, base, other, other, base, other, base]);
  }, 60_000);

  describe("/", () => {
    /** The names on the rows of a frame, the selected one with ❯ before it. */
    const names = (frame: string | undefined): string[] =>
      (frame ?? "").split("\r\n").flatMap((line) => {
        const [, cursor, name] = /^([❯ ]) [⌂ ] [│├└─ ]*[●○◌◆] (\S+)/u.exec(line) ?? [];

        return name === undefined ? [] : [cursor.trim() + name];
      });

    const find = async (...steps: Parameters<typeof press>[1]): Promise<string[][]> =>
      (await view(project.feature, [{ sequence: "/" }, ...steps])).frames.map(names);

    const all = ["shop", "❯shop_dev_feature", "hotfix"];

    it("goes to the database whose name matches, and shows the whole tree again", async () => {
      const shown = await find(...type("htx"), ...key("return"));

      expect(shown.slice(0, 2)).toEqual([all, all]);
      expect(shown.slice(-2)).toEqual([["❯hotfix"], ["shop", "shop_dev_feature", "❯hotfix"]]);
    }, 60_000);

    it("walks through what it found with the arrow keys, and starts at the best match again when more is typed", async () => {
      const shown = await find(...type("o"), ...key("down", "down", "up"), ...type("p"), ...key("down", "up", "left", "return"));
      const [first, second, third] = shown[2].map((name) => name.replace("❯", ""));

      expect(shown.slice(2, 6)).toEqual([
        [`❯${first}`, second, third],
        [first, `❯${second}`, third],
        [first, second, `❯${third}`],
        [first, `❯${second}`, third],
      ]);

      expect(shown.slice(6, -1)).toEqual([
        ["❯shop", "shop_dev_feature"],
        ["shop", "❯shop_dev_feature"],
        ["❯shop", "shop_dev_feature"],
        ["❯shop", "shop_dev_feature"],
      ]);
    }, 60_000);

    it("goes back to where it was on esc, and when nothing matches or is typed", async () => {
      expect((await find(...type("htx"), ...key("escape"))).at(-1)).toEqual(all);
      expect((await find(...type("s"), ...key("backspace", "return"))).at(-1)).toEqual(all);
      const { frames, last } = await view(project.feature, [{ sequence: "/" }, ...type("zz"), ...key("down", "return")]);

      expect(names(frames.at(-2))).toEqual([]);
      expect(plain(frames.at(-2))).toContain("Find: zz nothing found esc back");
      expect(names(frames.at(-1))).toEqual(all);
      expect(last).not.toContain("Find:");
    }, 60_000);

    it("finds a branch as git writes it, and takes a space alone for nothing typed", async () => {
      expect((await find(...type("dev-fea"), ...key("return"))).at(-2)).toEqual(["❯shop_dev_feature"]);
      expect((await find(...type(" "), ...key("return"))).slice(-2)).toEqual([all, all]);
    }, 60_000);

    it("finds a branch by a commit, and shows that one", async () => {
      project.commit(project.feature, "Show a price");
      project.commit(project.feature, "Round the tax");
      const { frames } = await view(project.feature, [{ sequence: "/" }, ...type("round"), ...key("return")]);

      expect(names(frames.at(-2))).toEqual(["❯shop_dev_feature"]);
      expect(plain(frames.at(-2))).toContain("Round the tax");
      expect(plain(frames.at(-1))).toContain("About Show a price (its first commit)");
    }, 60_000);

    it("leaves the tree's own selection alone: that goes along to the database that is ready meanwhile", async () => {
      const { change, close, open } = server();
      const steps = [at("hotfix"), close, pick("new"), ...early([{ sequence: "/" }, ...type("shop")]), open, ...key("escape")];
      const { frames } = await view(project.feature, steps, { change });

      expect(names(frames.at(-1))).toContain("❯shop_dev_hotfix");
    }, 60_000);
  });

  it("describes a database, starting from what it says now", async () => {
    const first = await view(project.feature, [at("shop_dev_feature"), pick("describe"), ...type("Add a sale"), ...key("return")]);

    expect(first.last).toContain('described shop_dev_feature as "Add a sale"');
    const again = await view(project.feature, [at("shop_dev_feature"), pick("describe"), ...type("s"), ...key("return")]);

    expect((await project.editMeta("shop_dev_feature")).about).toBe("Add a sales");
    expect(again.last).toContain("About Add a sales");
    const cleared = await view(project.feature, [at("shop_dev_feature"), pick("describe"), { ctrl: true, name: "u" }, ...key("return")]);

    expect(cleared.last).toContain("shop_dev_feature has no description any more");
  }, 60_000);

  describe("the env file", () => {
    it("says which settings it could not change, and how to start the app then", async () => {
      mkdirSync(join(project.feature, "api"));
      writeFileSync(join(project.feature, "api", ".env.shared"), `API_DATABASE_URL=${uriFor("shop")}\n`);
      execFileSync("git", ["-C", project.feature, "add", "-f", "api/.env.shared"]);
      const { last } = await view(project.feature, [at("feature"), pick("write env file")]);

      expect(last).toContain("API_DATABASE_URL could not be changed: start the app with `branchkit run`");
    }, 60_000);

    it("says which setting for a container's host it left alone, without the advice to use run", async () => {
      mkdirSync(join(project.feature, "jobs"));
      writeFileSync(join(project.feature, "jobs", ".env"), "JOBS_DATABASE_URL=postgres://me@db:5432/shop\n");

      try {
        const { last } = await view(project.feature, [at("feature"), pick("write env file")]);

        expect(last).toContain('JOBS_DATABASE_URL was left alone: it leads to shop on the host "db"');
        expect(last).not.toContain("JOBS_DATABASE_URL could not be changed");
      } finally {
        rmSync(join(project.feature, "jobs"), { recursive: true });
      }
    }, 60_000);

    it("finds the main checkout's own setting where new and config do, unless another file overrules it", async () => {
      project.git("switch", "-q", "-c", "prices");
      await ok("new", "--worktree", project.repo);
      expect(readFileSync(join(project.repo, ".env"), "utf8")).toContain("/shop_dev_prices");

      const shown = async (): Promise<string | undefined> =>
        /Env file (.*?) Origin/.exec(plain((await view(project.repo, [at("shop_dev_prices")])).frames.at(-1)))?.[1];

      expect(await shown()).toBe(".env ✓ points here");
      writeFileSync(join(project.repo, ".env.local"), "PORT=1\n");
      expect(await shown()).toBe(".env ✓ points here");
      writeFileSync(join(project.repo, ".env.local"), "DATABASE_URL=postgres://example.com/other\n");
      expect(await shown()).toBe(".env.local ✗ points at another database (`write env file` fixes that)");
    }, 60_000);

    it("copies through the terminal where there is no other way, and says so", async () => {
      const { copied, last } = await view(project.feature, [at("feature"), pick("copy url")], { copy: "terminal" });

      expect(copied).toEqual([uriFor("shop_dev_feature")]);
      expect(last).toContain("copied the connection string of shop_dev_feature (through the terminal)");
    }, 60_000);
  });

  it("shows why a promote is refused, and goes back on any key", async () => {
    for (const migration of ["20260101000000_init", "20260102000000_coupons"]) {
      mkdirSync(join(project.feature, "prisma", "migrations", migration), { recursive: true });
    }

    mkdirSync(join(project.repo, "prisma", "migrations", "20260101000000_init"), { recursive: true });
    const applied = (name: string): string => `INSERT INTO _prisma_migrations VALUES ('${name}', now())`;

    for (const db of ["shop", "shop_dev_feature"]) {
      await sql(db, `CREATE TABLE _prisma_migrations (migration_name text, finished_at timestamptz); ${applied("20260101000000_init")}`);
    }

    await sql("shop_dev_feature", applied("20260102000000_coupons"));
    const { frames, last } = await view(project.feature, [at("feature"), pick("promote"), ...key("y")]);

    expect(frames.map(plain)).toContainEqual(
      expect.stringMatching(/shop_dev_feature was not promoted .*_coupons.* Press any key to go back\./)
    );

    expect(last).toContain("what you can do");
    expect(await dbNames()).toEqual(["shop", "shop_dev_feature", "shop_snapshot"]);
  }, 60_000);

  describe("when the tools that copy a database are missing", () => {
    const issue = { found: "only 12 found", install: null, message: "client tools missing", serverMajor: 18 };

    it("says so at once, and refuses only what needs them", async () => {
      const { frames, last } = await view(project.feature, [at("shop "), pick("back up"), at("feature"), pick("protect"), ...key("i")], {
        change: (context) => ({ ...context, toolsIssue: () => issue }),
      });

      const refusal = /Postgres 18 client tools missing \(only 12 found\)/;

      expect(frames[0]).toMatch(refusal);
      expect(frames.filter((frame) => refusal.test(frame)).length).toBeGreaterThan(1);
      expect(last).toContain("protected shop_dev_feature");
      expect((await dbNames()).filter((name) => name.startsWith("shop_bak_"))).toEqual([]);
    }, 60_000);

    it("asks before it installs them, does that once at a time, and says when they still are missing", async () => {
      const ran = join(project.tmp, "ran");
      const install = `echo x >> ${ran}; sleep 0.3`;

      const { frames, last } = await view(project.feature, [...key("i", "n", "i", "y"), ...early(key("i"))], {
        change: (context) => ({ ...context, toolsIssue: () => ({ ...issue, install }) }),
      });

      expect(frames.some((frame) => frame.includes("cancelled"))).toBe(true);
      expect(frames.some((frame) => frame.includes("already installing"))).toBe(true);
      expect(last).toContain("finished, but Postgres 18 client tools missing");
      expect(readFileSync(ran, "utf8")).toBe("x\n");
    }, 60_000);

    it.runIf(toolsCanBeMissing)(
      "says it when they go missing while the view is open",
      async () => {
        const app = new Client({ connectionString: uriFor("shop") });

        await app.connect();

        try {
          const goMissing = (): void => {
            machine.hasTools = false;
            const old = { pg_dump: 'echo "pg_dump (PostgreSQL) 12.1"', pg_restore: "exit 1" };

            vi.stubEnv("PATH", `${programsIn(join(project.tmp, "old"), old)}:/usr/bin:/bin`);
          };

          const { frames, last } = await view(project.feature, [goMissing, at("shop "), pick("back up")]);

          expect(frames[0]).not.toContain("client tools missing");
          expect(last).toContain(`Postgres ${major} client tools missing (only 12 found)`);
          expect((await dbNames()).filter((name) => name.startsWith("shop_bak_"))).toEqual([]);
        } finally {
          await app.end();
        }
      },
      60_000
    );
  });

  it("finds an update where branchkit update does, and installs it", async () => {
    const releases = await startReleases("0.3.1");

    try {
      releases.publish("0.4.0", `## 0.4.0\n### Features\n${"* one new thing\n".repeat(20)}* the last one`);

      const { frames, last } = await view(
        project.feature,
        [
          (shown) => vi.waitFor(() => expect(shown.at(-1)).toContain("update to 0.4.0")),
          // Another key is not about the update.
          ...key("x", "y"),
          (shown) => expect(shown.join("")).not.toContain("- one new thing"),
          // The end of the list is below what fits.
          ...key("v"),
          (shown) => expect(shown.at(-1)).not.toContain("- the last one"),
          ...key("end", "up", "down"),
          (shown) => expect(shown.at(-1)).toContain("- the last one"),
          ...key("y"),
          (shown) => vi.waitFor(() => expect(shown.at(-1)).toContain("updated to 0.4.0")),
        ],
        { rows: 16 }
      );

      expect(frames.some((frame) => frame.includes("- one new thing"))).toBe(true);
      expect(last).toContain("updated to 0.4.0 — quit and start branchkit again to use it");
      expect(readFileSync(releases.installed, "utf8")).toBe(cliFile("0.4.0"));
    } finally {
      await releases.close();
    }
  }, 60_000);

  it("looks up an update without holding anything up, and says why it can't be had", async () => {
    const release = { changelog: "", programs: {}, sha256: "", version: "9.0.0" };
    const offline = () => Promise.reject(new Error("could not reach github.com"));

    const failed = await view(
      project.feature,
      [(frames) => vi.waitFor(() => expect(frames.at(-1)).toContain("update to 9.0.0")), ...key("v")],
      {
        updates: { available: () => Promise.resolve(release), install: offline, latest: offline },
      }
    );

    expect(failed.last).toContain("error: could not reach github.com");
    const none = await view(project.feature, key("v"), { updates: { available: offline, install: offline, latest: offline } });

    expect(none.last).not.toMatch(/update|github/);
  }, 60_000);
});
