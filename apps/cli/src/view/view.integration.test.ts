/**
 * What a key in the interactive view does to the databases, and what it does when that is not possible: against a real
 * Postgres of its own (testcontainers) and real git worktrees. Needs Docker and pg_dump/pg_restore on PATH; skips (never
 * fails) without them.
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { startPostgres } from "@branchkit/core/testing/postgres-container";
import { clearGitCaches } from "@branchkit/node/git";
import type { StartedPostgreSqlContainer } from "@testcontainers/postgresql";
import { Client } from "pg";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { buildContext, type CliContext } from "../context";
import { runCli } from "../program";
import { clear, key, type } from "../testing/guided";
import { programsIn } from "../testing/on-path";
import { systemPgMajor } from "../testing/system-pg";
import { early, press, type Pressed } from "../testing/view-keys";

const machine = vi.hoisted(() => ({ hasTools: true }));
vi.mock("node:fs", async (original) => {
  const { withoutInstalls } = await import("../testing/on-path");
  return withoutInstalls(await original(), () => !machine.hasTools);
});

const major = systemPgMajor();
const suite = major === null ? describe.skip : describe;

suite("the interactive view against a real Postgres", () => {
  let container: StartedPostgreSqlContainer;
  let tmp: string;
  let repo: string;
  let feature: string;
  let hotfix: string;

  function uriFor(db: string): string {
    const url = new URL(container.getConnectionUri());
    url.pathname = `/${db}`;
    return url.toString();
  }
  async function sql(db: string, text: string): Promise<Record<string, unknown>[]> {
    const client = new Client({ connectionString: uriFor(db) });
    await client.connect();
    try {
      return (await client.query(text)).rows as Record<string, unknown>[];
    } finally {
      await client.end();
    }
  }
  const dbNames = async (): Promise<string[]> =>
    (await sql("postgres", "SELECT datname FROM pg_database WHERE datname LIKE '%shop%' ORDER BY datname")).map((row) =>
      String(row.datname)
    );
  const items = async (db: string): Promise<number> => Number((await sql(db, "SELECT count(*)::int AS count FROM item"))[0].count);
  const isPinned = async (db: string): Promise<boolean> =>
    String(
      (await sql("postgres", `SELECT shobj_description(oid, 'pg_database') AS c FROM pg_database WHERE datname = '${db}'`))[0].c
    ).includes("protectedAt");
  const git = (...args: string[]): string => execFileSync("git", ["-C", repo, ...args], { encoding: "utf8" });

  /** Run the CLI, which has to succeed. */
  async function ok(...argv: string[]): Promise<void> {
    const err: string[] = [];
    const io = { color: false, confirm: () => Promise.resolve(false), err: (line: string) => err.push(line), out: () => undefined };
    expect(await runCli(argv, io), err.join("\n")).toBe(0);
  }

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

  beforeAll(async () => {
    container = await startPostgres(major as number);
  }, 180_000);
  afterAll(async () => {
    await container?.stop();
  });

  beforeEach(async () => {
    tmp = realpathSync(mkdtempSync(join(tmpdir(), "branchkit-view-")));
    [repo, feature, hotfix] = ["repo", "feature", "hotfix"].map((name) => join(tmp, name));
    execFileSync("git", ["init", "-q", "-b", "main", repo]);
    writeFileSync(join(repo, ".gitignore"), ".env*\n");
    git("add", "-A");
    git("-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-q", "-m", "init");
    git("worktree", "add", "-q", "-b", "feature", feature);
    git("worktree", "add", "-q", "-b", "hotfix", hotfix);
    writeFileSync(join(repo, ".env"), `DATABASE_URL=${uriFor("shop")}\n`);
    for (const name of ["DATABASE_URL", "BRANCHKIT_PG_DIR", "CODEX_HOME"]) {
      vi.stubEnv(name, "");
    }
    vi.stubEnv("XDG_CACHE_HOME", join(tmp, "cache"));
    vi.stubEnv("HOME", join(tmp, "home"));
    await sql("postgres", 'CREATE DATABASE "shop"');
    await sql("shop", "CREATE TABLE item (id int PRIMARY KEY); INSERT INTO item VALUES (1), (2);");
    await ok("new", "--worktree", feature);
  });
  afterEach(async () => {
    machine.hasTools = true;
    vi.unstubAllEnvs();
    rmSync(tmp, { force: true, recursive: true });
    for (const name of await dbNames()) {
      await sql("postgres", `DROP DATABASE "${name}" WITH (FORCE)`);
    }
  });

  it("saves a checkpoint, rolls back to it, and drops it with its database", async () => {
    const saved = await view(feature, [
      ...key("s", "escape", "s"),
      clear,
      // Nothing typed is no name.
      ...key("return", "s"),
      clear,
      ...type("before"),
      ...key("return"),
    ]);
    expect(saved.frames.filter((frame) => frame.includes("cancelled"))).not.toHaveLength(0);
    expect(saved.last).toContain('saved checkpoint "before" of shop_dev_feature');
    expect(await dbNames()).toEqual(["ckpt_shop_dev_feature_before", "shop", "shop_dev_feature", "shop_snapshot"]);

    await sql("shop_dev_feature", "DELETE FROM item");
    const rolledBack = await view(feature, [at("before"), ...key("r", "y")]);
    expect(rolledBack.frames.join("")).toContain('Roll shop_dev_feature back to checkpoint "before"? Everything written since is lost.');
    expect(rolledBack.last).toContain('rolled shop_dev_feature back to checkpoint "before"');
    expect(await items("shop_dev_feature")).toBe(2);

    const dropped = await view(feature, [at("feature"), ...key("d", "y")]);
    expect(dropped.frames.join("")).toContain("Drop shop_dev_feature and its checkpoint? Its data is lost.");
    expect(dropped.last).toContain("dropped shop_dev_feature");
    expect(await dbNames()).toEqual(["shop", "shop_snapshot"]);
  }, 60_000);

  it("keeps a pinned database, and every checkpoint of it", async () => {
    await ok("checkpoint", "save", "before", "--worktree", feature);
    const pinned = await view(feature, [at("feature"), ...key("p", "d", "y")]);
    expect(pinned.frames.join("")).toContain("pinned shop_dev_feature");
    expect(pinned.last).toMatch(/error: .*shop_dev_feature.* is (?:pinned|protected)/);
    expect(await dbNames()).toEqual(["ckpt_shop_dev_feature_before", "shop", "shop_dev_feature", "shop_snapshot"]);
    expect(await isPinned("shop_dev_feature")).toBe(true);

    expect((await view(feature, [at("feature"), ...key("p")])).last).toContain("unpinned shop_dev_feature");
    expect(await isPinned("shop_dev_feature")).toBe(false);
  }, 60_000);

  it("backs the base up, restores and drops a backup, and refreshes the snapshot", async () => {
    await view(feature, [at("shop "), ...key("b")]).then(({ last }) => expect(last).toMatch(/backed up to shop_bak_\d+/));
    const backup = (await dbNames()).find((name) => name.startsWith("shop_bak_")) ?? "";
    expect(await items(backup)).toBe(2);

    await sql("shop", "INSERT INTO item VALUES (3)");
    const refreshed = await view(feature, [at("shop_snapshot"), ...key("r")]);
    expect(refreshed.last).toContain("refreshed shop_snapshot from shop");
    expect(await items("shop_snapshot")).toBe(3);

    const restored = await view(feature, [at(backup), ...key("r", "y")]);
    expect(restored.frames.join("")).toContain(`Restore ${backup} over shop? The current base is backed up first.`);
    expect(restored.last).toContain(`restored ${backup} over shop`);
    expect(await items("shop")).toBe(2);

    const dropped = await view(feature, [at(backup), ...key("d", "n", "d", "y")]);
    expect(dropped.frames.join("")).toContain(`Drop backup ${backup}? Its data is lost.`);
    expect(dropped.last).toContain(`dropped ${backup}`);
    // The one that the restore made is still there.
    expect((await dbNames()).filter((name) => name.startsWith("shop_bak_"))).toHaveLength(1);
  }, 60_000);

  it("locks what a running action works on, and waits for it before it quits", async () => {
    const { change, close, open } = server();
    const { frames, last } = await view(feature, [at("feature"), close, ...key("p"), ...early(key("s", "q")), open, ...key("escape")], {
      change,
    });
    expect(frames.some((frame) => frame.includes("save checkpoint waits for the running action on this database to finish"))).toBe(true);
    expect(frames.some((frame) => frame.includes("still running — wait for it to finish, or press ctrl+c to quit anyway"))).toBe(true);
    expect(last).toContain("ACTIONS");
    expect(await isPinned("shop_dev_feature")).toBe(true);
  }, 60_000);

  it("does nothing on a yes for a row that went away while it asked", async () => {
    await ok("new", "--worktree", hotfix);
    const { change, close, open } = server();
    const { frames, last } = await view(
      feature,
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

  it("stays open when the server goes away, and says what failed", async () => {
    const { change, close, fail } = server();
    const { frames, last } = await view(feature, [at("feature"), close, ...key("p"), fail, { ctrl: true, name: "r" }], { change });
    expect(frames.some((frame) => frame.includes("error: the server is gone"))).toBe(true);
    expect(last).toContain("reload failed: the server is gone");
    // What was there is still on screen.
    expect(last).toContain("shop_dev_feature");
  }, 60_000);

  it("moves by a row, a page and to both ends", async () => {
    const selected = ({ frames }: Pressed): string[] =>
      frames.map((frame) => /^❯\W*([\w-]+)/mu.exec(frame.replaceAll("\r", ""))?.[1] ?? "?");
    const moved = selected(
      await view(feature, key("home", "down", "j", "up", "k", "k", "end", "down", "pageup", "pagedown", "pageup"), { rows: 8 })
    );
    const [base, other, snapshot, own] = ["shop", "hotfix", "shop_snapshot", "shop_dev_feature"];
    // It starts on this worktree's own database, and a page is two rows here.
    expect(moved).toEqual([own, base, other, snapshot, other, base, base, own, own, other, own, other]);
  }, 60_000);

  describe("the env file", () => {
    it("says which settings it could not change, and how to start the app then", async () => {
      mkdirSync(join(feature, "api"));
      writeFileSync(join(feature, "api", ".env.shared"), `API_DATABASE_URL=${uriFor("shop")}\n`);
      execFileSync("git", ["-C", feature, "add", "-f", "api/.env.shared"]);
      const { last } = await view(feature, [at("feature"), ...key("e")]);
      expect(last).toContain("API_DATABASE_URL could not be changed: start the app with `branchkit run`");
    }, 60_000);

    it("copies through the terminal where there is no other way, and says so", async () => {
      const { copied, last } = await view(feature, [at("feature"), ...key("c")], { copy: "terminal" });
      expect(copied).toEqual([uriFor("shop_dev_feature")]);
      expect(last).toContain("copied the connection string of shop_dev_feature (through the terminal)");
    }, 60_000);

    it("says that nothing is written when the setup has no file for it", async () => {
      const { last } = await view(feature, [at("feature"), ...key("e")], {
        change: (context) => ({ ...context, injection: { ...context.injection, mode: "display" } }),
      });
      expect(last).toContain("nothing written");
    }, 60_000);
  });

  it("shows why a promote is refused, and goes back on any key", async () => {
    for (const migration of ["20260101000000_init", "20260102000000_coupons"]) {
      mkdirSync(join(feature, "prisma", "migrations", migration), { recursive: true });
    }
    mkdirSync(join(repo, "prisma", "migrations", "20260101000000_init"), { recursive: true });
    const applied = (name: string): string => `INSERT INTO _prisma_migrations VALUES ('${name}', now())`;
    for (const db of ["shop", "shop_dev_feature"]) {
      await sql(db, `CREATE TABLE _prisma_migrations (migration_name text, finished_at timestamptz); ${applied("20260101000000_init")}`);
    }
    await sql("shop_dev_feature", applied("20260102000000_coupons"));
    const { frames, last } = await view(feature, [at("feature"), ...key("b", "y")]);
    expect(frames.map(plain)).toContainEqual(
      expect.stringMatching(/shop_dev_feature was not promoted .*_coupons.* Press any key to go back\./)
    );
    expect(last).toContain("ACTIONS");
    expect(await dbNames()).toEqual(["shop", "shop_dev_feature", "shop_snapshot"]);
  }, 60_000);

  describe("when the tools that copy a database are missing", () => {
    const issue = { install: null, installed: [12], message: "client tools missing", serverMajor: 18 } as const;

    it("says so at once, and refuses only what needs them", async () => {
      const { frames, last } = await view(feature, [at("shop "), ...key("b"), at("feature"), ...key("p", "i")], {
        change: (context) => ({ ...context, toolsIssue: () => ({ ...issue, installed: [12] }) }),
      });
      const refusal = /Postgres 18 client tools missing \(only 12 installed\)/;
      expect(frames[0]).toMatch(refusal);
      expect(frames.filter((frame) => refusal.test(frame)).length).toBeGreaterThan(1);
      expect(last).toContain("pinned shop_dev_feature");
      expect((await dbNames()).filter((name) => name.startsWith("shop_bak_"))).toEqual([]);
    }, 60_000);

    it("asks before it installs them, does that once at a time, and says when they still are missing", async () => {
      const ran = join(tmp, "ran");
      const install = `echo x >> ${ran}; sleep 0.3`;
      const { frames, last } = await view(feature, [...key("i", "n", "i", "y"), ...early(key("i"))], {
        change: (context) => ({ ...context, toolsIssue: () => ({ ...issue, install, installed: [12] }) }),
      });
      expect(frames.some((frame) => frame.includes("cancelled"))).toBe(true);
      expect(frames.some((frame) => frame.includes("already installing"))).toBe(true);
      expect(last).toContain("finished, but Postgres 18 client tools missing");
      expect(readFileSync(ran, "utf8")).toBe("x\n");
    }, 60_000);

    it("says it when they go missing while the view is open", async () => {
      const app = new Client({ connectionString: uriFor("shop") });
      await app.connect();
      try {
        const goMissing = (): void => {
          machine.hasTools = false;
          const old = { pg_dump: 'echo "pg_dump (PostgreSQL) 12.1"', pg_restore: "exit 1" };
          vi.stubEnv("PATH", `${programsIn(join(tmp, "old"), old)}:/usr/bin:/bin`);
        };
        const { frames, last } = await view(feature, [goMissing, at("shop "), ...key("b")]);
        expect(frames[0]).not.toContain("client tools missing");
        expect(last).toContain(`Postgres ${major} client tools missing (only 12 installed)`);
        expect((await dbNames()).filter((name) => name.startsWith("shop_bak_"))).toEqual([]);
      } finally {
        await app.end();
      }
    }, 60_000);
  });

  it("looks up an update without holding anything up, and says why it can't be had", async () => {
    const release = { notes: "", sha256: "", version: "9.0.0" };
    const offline = () => Promise.reject(new Error("could not reach github.com"));
    const failed = await view(feature, [(frames) => vi.waitFor(() => expect(frames.at(-1)).toContain("update to 9.0.0")), ...key("v")], {
      updates: { available: () => Promise.resolve(release), install: offline, latest: offline },
    });
    expect(failed.last).toContain("error: could not reach github.com");
    const none = await view(feature, key("v"), { updates: { available: offline, install: offline, latest: offline } });
    expect(none.last).not.toMatch(/update|github/);
  }, 60_000);
});
