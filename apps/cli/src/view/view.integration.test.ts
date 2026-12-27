/**
 * What a key in the interactive view does to the databases, and what it does when that is not possible: against a real
 * Postgres of its own (testcontainers) and real git worktrees. Needs Docker and pg_dump/pg_restore on PATH; skips (never
 * fails) without them.
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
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
import { early, press, type Pressed } from "../testing/view-keys";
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
    const { frames, last } = await view(project.repo, [at("feature"), ...key("e")]);
    expect(frames.length).toBeGreaterThan(1);
    expect(last).toContain("branchkit.json is not valid JSON");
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
      ...key("s", "escape", "s"),
      clear,
      // Nothing typed is no name.
      ...key("return", "s"),
      clear,
      ...type("before"),
      ...key("return"),
    ]);
    expect(saved.frames[0]).not.toContain("has no database yet");
    expect(saved.frames.filter((frame) => frame.includes("cancelled"))).not.toHaveLength(0);
    expect(saved.last).toContain('saved checkpoint "before" of shop_dev_feature');
    expect(await dbNames()).toEqual(["ckpt_shop_dev_feature_before", "shop", "shop_dev_feature", "shop_snapshot"]);

    await sql("shop_dev_feature", "DELETE FROM item");
    const rolledBack = await view(project.feature, [at("before"), ...key("r", "y")]);
    expect(rolledBack.frames.join("")).toContain('Roll shop_dev_feature back to checkpoint "before"? Everything written since is lost.');
    expect(rolledBack.last).toContain('rolled shop_dev_feature back to checkpoint "before"');
    expect(await items("shop_dev_feature")).toBe(2);

    const dropped = await view(project.feature, [at("feature"), ...key("d", "y")]);
    expect(dropped.frames.join("")).toContain("Drop shop_dev_feature and its checkpoint? Its data is lost.");
    expect(dropped.last).toContain("dropped shop_dev_feature");
    expect(await dbNames()).toEqual(["shop", "shop_snapshot"]);
  }, 60_000);

  it("warns before a reset or a drop that loses the only copy of rows, without waiting for the server", async () => {
    const only = "80 rows are only in shop_dev_feature: the last merge into shop left them behind.";
    await project.editMeta("shop_dev_feature", { leftBehind: "80" });
    const { change, close, open } = server();
    // As behind a copy of another database: the one connection is taken.
    const { frames } = await view(project.feature, [at("feature"), close, ...key("r", "n", "d", "n"), open], { change });
    const asked = [
      ...new Set(frames.map(plain).flatMap((frame) => /(?:80 rows .*)?(?:Replace|Drop) shop_dev_feature.*lost\./.exec(frame)?.[0] ?? [])),
    ];
    expect(asked).toEqual([
      `${only} Replace shop_dev_feature with a fresh clone of the snapshot? Its data is lost.`,
      `${only} Drop shop_dev_feature? Its data is lost.`,
    ]);
    expect((await view(project.feature, [at("feature"), ...key("d", "y")])).last).toContain("dropped shop_dev_feature");
  }, 60_000);

  it.each(["r", "d"])(
    "does nothing on a yes to %s when a merge left rows behind since it asked, and warns the next time",
    async (action) => {
      const merged = () => project.editMeta("shop_dev_feature", { leftBehind: "1" });
      const only = "1 row is only in shop_dev_feature: the last merge into shop left it behind";
      const { frames } = await view(project.feature, [at("feature"), ...key(action), merged, ...key("y", action)]);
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
      await view(project.feature, [at("feature"), ...key("r", "y")]),
      await view(project.feature, [at("feature"), ...key("r", "y")]),
    ];
    expect(first.last).toContain("closed 1 open connection to shop_dev_feature: restart an app that does not connect again by itself");
    expect(second.last).toContain("shop_dev_feature reset");
    expect(second.last).not.toContain("closed");
  }, 60_000);

  it("keeps a pinned database, and every checkpoint of it", async () => {
    await ok("checkpoint", "save", "before", "--worktree", project.feature);
    const pinned = await view(project.feature, [at("feature"), ...key("p", "d", "y")]);
    expect(pinned.frames.join("")).toContain("protected shop_dev_feature");
    expect(pinned.last).toMatch(/error: .*shop_dev_feature.* is protected/);
    expect(await dbNames()).toEqual(["ckpt_shop_dev_feature_before", "shop", "shop_dev_feature", "shop_snapshot"]);
    expect(await isPinned("shop_dev_feature")).toBe(true);

    expect((await view(project.feature, [at("feature"), ...key("p")])).last).toContain("unprotected shop_dev_feature");
    expect(await isPinned("shop_dev_feature")).toBe(false);
  }, 60_000);

  it("pins a database that something else made, which no branch gets by that", async () => {
    await sql("postgres", 'CREATE DATABASE "shop_dev_test"');
    const path = join(project.tmp, "test");
    execFileSync("git", ["-C", project.repo, "worktree", "add", "-q", "-b", "test", path]);
    for (const [did, pinned] of [
      ["protected", true],
      ["unprotected", false],
    ] as const) {
      expect((await view(project.feature, [at("shop_dev_test"), ...key("p")])).last).toContain(`${did} shop_dev_test`);
      expect(await isPinned("shop_dev_test")).toBe(pinned);
      await expect(ok("new", "--worktree", path)).rejects.toThrow("nothing records that Branchkit made it");
    }
  }, 60_000);

  it("backs the base up, restores and drops a backup, and refreshes the snapshot", async () => {
    await view(project.feature, [at("shop "), ...key("b")]).then(({ last }) => expect(last).toMatch(/backed up to shop_bak_\d+/));
    const backup = (await dbNames()).find((name) => name.startsWith("shop_bak_")) ?? "";
    expect(await items(backup)).toBe(2);

    await sql("shop", "INSERT INTO item VALUES (3)");
    const refreshed = await view(project.feature, [at("shop_snapshot"), ...key("r")]);
    expect(refreshed.last).toContain("refreshed shop_snapshot from shop");
    expect(await items("shop_snapshot")).toBe(3);

    const restored = await view(project.feature, [at(backup), ...key("r", "y")]);
    expect(restored.frames.join("")).toContain(`Restore ${backup} over shop? The current base is backed up first.`);
    expect(restored.last).toContain(`restored ${backup} over shop`);
    expect(await items("shop")).toBe(2);

    const dropped = await view(project.feature, [at(backup), ...key("d", "n", "d", "y")]);
    expect(dropped.frames.join("")).toContain(`Drop backup ${backup}? Its data is lost.`);
    expect(dropped.last).toContain(`dropped ${backup}`);
    // The one that the restore made is still there.
    expect((await dbNames()).filter((name) => name.startsWith("shop_bak_"))).toHaveLength(1);
  }, 60_000);

  it("locks what a running action works on, and waits for it before it quits", async () => {
    const { change, close, open } = server();
    const { frames, last } = await view(
      project.feature,
      [at("feature"), close, ...key("p"), ...early(key("s", "q")), open, ...key("escape")],
      {
        change,
      }
    );
    expect(frames.some((frame) => frame.includes("save checkpoint waits for the running action on this database to finish"))).toBe(true);
    expect(frames.some((frame) => frame.includes("still running — wait for it to finish, or press ctrl+c to quit anyway"))).toBe(true);
    expect(last).toContain("ACTIONS");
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
    const { frames } = await view(project.feature, [at("feature"), ...key("p")], { change: slow });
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
        ...early(key("d")),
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
      ...key("d"),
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
      ...key("d", "y", "d", "y"),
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
    const refused = async (row: string, replaced: string, ...keys: string[]): Promise<void> => {
      const { last } = await view(project.feature, [
        at(row),
        ...key(...keys.slice(0, -1)),
        () => replace(replaced),
        ...key(...keys.slice(-1)),
      ]);
      expect(last, keys.join(" ")).toContain(`error: ${replaced} was dropped or replaced meanwhile — nothing done`);
      expect(await items(replaced), keys.join(" ")).toBe(3);
    };
    await refused("shop_dev_feature", "shop_dev_feature", "r", "y");
    await refused("shop_dev_feature", "shop_dev_feature", "b", "y");
    await refused("shop_dev_feature", "shop_dev_feature", "p");
    await refused("shop_dev_feature", checkpoint, "d", "y");
    await refused("before", "shop_dev_feature", "r", "y");
    await refused("before", checkpoint, "r", "y");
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
    const { frames, last } = await view(project.feature, [at("feature"), close, ...key("p"), fail, { ctrl: true, name: "r" }], { change });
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
      [at("feature"), close, ...key("p"), ...early(key("home", "c")), shows("copied the connection string of shop"), open, ...key("x")],
      { change }
    );
    expect(copied).toEqual([uriFor("shop")]);
    expect(await isPinned("shop_dev_feature")).toBe(true);
  }, 60_000);

  it("stays where it is when the worktree goes away that it did something for", async () => {
    const { last } = await view(project.feature, [at("hotfix"), ...key("n")], {
      change: (context) =>
        interrupted(context, () => {
          // Written last: what comes after it only looks.
          if (existsSync(join(project.hotfix, ".env"))) {
            project.git("worktree", "remove", "--force", project.hotfix);
            clearGitCaches();
          }
        }),
    });
    expect(last).toContain("shop_dev_hotfix ready");
    expect(plain(last)).toMatch(/shop_dev_hotfix .* orphan/);
    expect(existsSync(project.hotfix)).toBe(false);
  }, 60_000);

  it("writes the shared database to the env file of a worktree that is on it", async () => {
    await ok("use-base", "--worktree", project.hotfix);
    const { last } = await view(project.feature, [at("hotfix"), ...key("e")]);
    expect(last).toContain("wrote DATABASE_URL to");
    expect(readFileSync(join(project.hotfix, ".env"), "utf8")).toBe(`DATABASE_URL=${uriFor("shop")}\n`);
  }, 60_000);

  it("gives a worktree the shared database when its branch makes the name of another one's", async () => {
    const other = join(project.tmp, "other");
    project.git("worktree", "add", "-q", "-b", "Feature!", other);
    const { last } = await view(project.repo, [at("other"), ...key("u")]);
    expect(last).toContain("now uses the shared shop");
    expect(await dbNames()).toContain("shop_dev_feature");
  }, 60_000);

  it("forks a database for the branch of the primary checkout", async () => {
    project.git("switch", "-q", "-c", "prices");
    await sql("shop_dev_feature", "INSERT INTO item VALUES (3)");
    const { last } = await view(project.repo, [at("feature"), ...key("f")]);
    expect(last).toContain("shop_dev_prices ready — DATABASE_URL written to ");
    expect(await items("shop_dev_prices")).toBe(3);
  }, 60_000);

  it("forks a database for the worktree that it was opened in, once", async () => {
    await sql("shop_dev_feature", "INSERT INTO item VALUES (3)");
    const { last } = await view(project.hotfix, [at("shop_dev_feature"), ...key("f")]);
    expect(last).toContain("shop_dev_hotfix ready");
    expect(await items("shop_dev_hotfix")).toBe(3);
  }, 60_000);

  it("says which database keeps what the base was before a promote", async () => {
    const { last } = await view(project.feature, [at("feature"), ...key("b", "y")]);
    const backup = (await dbNames()).find((name) => name.startsWith("shop_bak_"));
    expect(last).toContain(`promoted shop_dev_feature into shop — the old one is kept as ${String(backup)}`);
  }, 60_000);

  it("makes a base again by a promote when that is gone, with nothing to compare it with", async () => {
    await sql("postgres", 'DROP DATABASE "shop"');
    const { frames, last } = await view(project.feature, [at("feature"), ...key("b", "y")]);
    expect(frames.map(plain)).toContainEqual(expect.stringMatching(/could not compare shop_dev_feature with shop/));
    expect(last).toMatch(/promoted shop_dev_feature into shop(?! — the old one)/);
    expect(await items("shop")).toBe(2);
  }, 60_000);

  describe("the page that compares", () => {
    /** The last it showed, before the way back to the databases. */
    const page = ({ frames }: Pressed): string => plain(frames.findLast((frame) => frame.includes("  ›  ")));
    /** Into the table of prices, until its rows are there. */
    const prices = (): Parameters<typeof press>[1] => [at("feature"), ...key("return", "down", "return"), shows("COLUMNS THAT DIFFER")];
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
      const steps = [at("shop_dev_feature"), close, ...key("return"), ...early(key("x")), open, ...key("x")];
      expect(page(await view(project.repo, steps, { change }))).toMatch(/price same 2 changed/);
    }, 60_000);
  });

  it("moves by a row, a page and to both ends", async () => {
    const selected = ({ frames }: Pressed): string[] =>
      frames.map((frame) => /^❯\W*([\w-]+)/mu.exec(frame.replaceAll("\r", ""))?.[1] ?? "?");
    const moved = selected(
      await view(project.feature, key("home", "down", "j", "up", "k", "k", "end", "down", "pageup", "pagedown", "pageup"), { rows: 8 })
    );
    const [base, other, snapshot, own] = ["shop", "hotfix", "shop_snapshot", "shop_dev_feature"];
    // It starts on this worktree's own database, and a page is two rows here.
    expect(moved).toEqual([own, base, other, snapshot, other, base, base, own, own, other, own, other]);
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
    const all = ["shop", "hotfix", "shop_snapshot", "❯shop_dev_feature"];

    it("goes to the database whose name matches, and shows the whole tree again", async () => {
      const shown = await find(...type("snp"), ...key("return"));
      expect(shown.slice(0, 2)).toEqual([all, all]);
      expect(shown.slice(-2)).toEqual([["❯shop_snapshot"], ["shop", "hotfix", "❯shop_snapshot", "shop_dev_feature"]]);
    }, 60_000);

    it("walks through what it found with the arrow keys, and starts at the best match again when more is typed", async () => {
      const shown = await find(...type("shop"), ...key("down"), ...type("_"), ...key("down", "up", "left", "return"));
      expect(shown.slice(5, -1)).toEqual([
        ["❯shop", "shop_snapshot", "shop_dev_feature"],
        ["shop", "❯shop_snapshot", "shop_dev_feature"],
        ["❯shop_snapshot", "shop_dev_feature"],
        ["shop_snapshot", "❯shop_dev_feature"],
        ["❯shop_snapshot", "shop_dev_feature"],
        ["❯shop_snapshot", "shop_dev_feature"],
      ]);
    }, 60_000);

    it("goes back to where it was on esc, and when nothing matches or is typed", async () => {
      expect((await find(...type("snp"), ...key("escape"))).at(-1)).toEqual(all);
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

    it("leaves the tree's own selection alone: that goes along to the database that is ready meanwhile", async () => {
      const { change, close, open } = server();
      const steps = [at("hotfix"), close, ...key("n"), ...early([{ sequence: "/" }, ...type("snap")]), open, ...key("escape")];
      const { frames } = await view(project.feature, steps, { change });
      expect(names(frames.at(-1))).toContain("❯shop_dev_hotfix");
    }, 60_000);
  });

  describe("the env file", () => {
    it("says which settings it could not change, and how to start the app then", async () => {
      mkdirSync(join(project.feature, "api"));
      writeFileSync(join(project.feature, "api", ".env.shared"), `API_DATABASE_URL=${uriFor("shop")}\n`);
      execFileSync("git", ["-C", project.feature, "add", "-f", "api/.env.shared"]);
      const { last } = await view(project.feature, [at("feature"), ...key("e")]);
      expect(last).toContain("API_DATABASE_URL could not be changed: start the app with `branchkit run`");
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
      expect(await shown()).toBe(".env.local ✗ points at another database (e fixes it)");
    }, 60_000);

    it("copies through the terminal where there is no other way, and says so", async () => {
      const { copied, last } = await view(project.feature, [at("feature"), ...key("c")], { copy: "terminal" });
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
    const { frames, last } = await view(project.feature, [at("feature"), ...key("b", "y")]);
    expect(frames.map(plain)).toContainEqual(
      expect.stringMatching(/shop_dev_feature was not promoted .*_coupons.* Press any key to go back\./)
    );
    expect(last).toContain("ACTIONS");
    expect(await dbNames()).toEqual(["shop", "shop_dev_feature", "shop_snapshot"]);
  }, 60_000);

  describe("when the tools that copy a database are missing", () => {
    const issue = { found: "only 12 found", install: null, message: "client tools missing", serverMajor: 18 };

    it("says so at once, and refuses only what needs them", async () => {
      const { frames, last } = await view(project.feature, [at("shop "), ...key("b"), at("feature"), ...key("p", "i")], {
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
          const { frames, last } = await view(project.feature, [goMissing, at("shop "), ...key("b")]);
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
      releases.publish("0.4.0", "## 0.4.0\n### Features\n* one new thing");
      const { frames, last } = await view(project.feature, [
        (shown) => vi.waitFor(() => expect(shown.at(-1)).toContain("update to 0.4.0")),
        // Another key is not about the update.
        ...key("x", "y"),
        (shown) => expect(shown.join("")).not.toContain("- one new thing"),
        ...key("v", "y"),
        (shown) => vi.waitFor(() => expect(shown.at(-1)).toContain("updated to 0.4.0")),
      ]);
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
