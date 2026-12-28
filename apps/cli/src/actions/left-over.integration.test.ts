/**
 * What `branchkit new` does by itself with the databases that removed worktrees and deleted branches left behind: against a
 * real Postgres of its own (testcontainers) and real git worktrees. Needs Docker and pg_dump/pg_restore on PATH; skips
 * (never fails) without them.
 */
import { chmodSync, rmSync } from "node:fs";
import { join } from "node:path";

import { Client } from "pg";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { PROGRAM } from "../testing/one-file";
import { useShop } from "../testing/shop";
import { systemPgMajor } from "../testing/system-pg";
import type { Swept } from "./left-over";

/** What happens right before a drop, once. */
const meanwhile = vi.hoisted(() => ({ run: null as (() => Promise<unknown>) | null }));

vi.mock("@branchkit/core/worktree-ops", async (original) => {
  const ops = await original<typeof import("@branchkit/core/worktree-ops")>();

  return {
    ...ops,
    dropWorktreeDb: async (...args: Parameters<typeof ops.dropWorktreeDb>) => {
      const { run } = meanwhile;

      meanwhile.run = null;
      await run?.();

      return await ops.dropWorktreeDb(...args);
    },
  };
});

const major = systemPgMajor();
const suite = major === null ? describe.skip : describe;

const DAY = 24 * 60 * 60 * 1000;

suite("left-over databases, on every `new`", () => {
  const shop = useShop(major as number);
  const { cli, git, removeWorktree, sql, uriFor } = shop;
  let tmp: string;
  let repo: string;
  /** The worktree where `new` is run again and again. */
  let here: string;

  const branchDbs = async (): Promise<string[]> =>
    (
      await sql(
        "SELECT datname FROM pg_database WHERE datname LIKE 'shop\\_dev\\_%' OR datname LIKE 'ckpt\\_shop\\_dev\\_%' ORDER BY datname"
      )
    ).map((row) => String(row.datname));

  async function ok(...argv: string[]): Promise<string> {
    const { code, err } = await cli(argv);

    expect(code, err).toBe(0);

    return err;
  }

  /** A worktree on a new branch, with a database. */
  async function worktree(branch: string): Promise<string> {
    const path = join(tmp, branch);

    git(repo, "worktree", "add", "-q", "-b", branch, path);
    await ok("new", "--worktree", path);

    return path;
  }

  /** `new` where the database is already there: what it did meanwhile, and what it said of that. */
  async function again(at = here): Promise<Pick<Swept, "dropped" | "leftOver"> & { notes: string[] }> {
    const { code, err, out } = await cli(["new", "--json", "--worktree", at]);

    expect(code, err).toBe(0);
    const { dropped, leftOver } = JSON.parse(out) as Swept;

    return { dropped, leftOver, notes: err.split("\n").filter((line) => line.startsWith("note:")) };
  }

  async function autoPrune(value: "off" | "on"): Promise<void> {
    await ok("init", "--no-snapshot", "--worktree", repo);
    await ok("config", "set", "auto-prune", value, "--worktree", repo);
  }

  async function metaOf(name: string): Promise<Record<string, string>> {
    const [{ comment }] = await sql(`SELECT shobj_description(oid, 'pg_database') AS comment FROM pg_database WHERE datname = '${name}'`);

    return JSON.parse(String(comment)) as Record<string, string>;
  }

  async function editMeta(name: string, fields: Record<string, string | undefined>): Promise<void> {
    await sql(`COMMENT ON DATABASE "${name}" IS '${JSON.stringify({ ...(await metaOf(name)), ...fields })}'`);
  }

  /** Have it be left over since `days` ago. */
  const age = (name: string, days: number): Promise<void> =>
    editMeta(name, { leftOverSince: new Date(Date.now() - days * DAY).toISOString() });

  beforeEach(async () => {
    ({ repo, tmp } = shop);
    here = await worktree("here");
  });

  it("only says how many there are, until someone turns the rest on", async () => {
    removeWorktree(await worktree("one"));
    await age("shop_dev_here", 1);

    const first = await again();

    expect(first).toEqual({
      dropped: [],
      leftOver: [{ dropsAt: null, name: "shop_dev_one" }],
      notes: [
        "note: 1 database left over: its worktree or branch is gone. `branchkit prune` shows and drops it. To have `branchkit new` do that after 7 days, run `branchkit init` and then `branchkit config set auto-prune on`",
      ],
    });

    await ok("init", "--no-snapshot", "--worktree", repo);
    expect((await again()).notes).toEqual([expect.stringMatching(/after 7 days, run `branchkit config set auto-prune on`$/)]);
    expect(await metaOf("shop_dev_one")).not.toHaveProperty("leftOverSince");
    // One that says so while it is in use no longer does.
    expect(await metaOf("shop_dev_here")).not.toHaveProperty("leftOverSince");

    // After a no, it does not bring that up again. What was noted while it was on doesn't count any more.
    removeWorktree(await worktree("two"));
    await age("shop_dev_two", 8);
    await autoPrune("off");
    const { dropped, notes } = await again();

    expect({ dropped, notes }).toEqual({
      dropped: [],
      notes: ["note: 2 databases left over: their worktree or branch is gone. `branchkit prune` shows and drops them"],
    });

    expect(await metaOf("shop_dev_two")).not.toHaveProperty("leftOverSince");
    expect(await branchDbs()).toEqual(["shop_dev_here", "shop_dev_one", "shop_dev_two"]);
  }, 90_000);

  it("drops one with its checkpoints 7 days after it first saw it, and says when it will", async () => {
    await autoPrune("on");
    const old = await worktree("old");

    await ok("checkpoint", "save", "before", "--worktree", old);
    // One made in the primary checkout goes once its branch is deleted.
    git(repo, "switch", "-q", "-c", "plain");
    await ok("new", "--worktree", repo);
    git(repo, "switch", "-q", "main");
    expect(await again()).toEqual({ dropped: [], leftOver: [], notes: [] });
    removeWorktree(old);
    git(repo, "branch", "-q", "-D", "plain");

    const before = Date.now();
    const first = await again();

    expect(first.dropped).toEqual([]);
    expect(first.leftOver.map(({ name }) => name).sort()).toEqual(["shop_dev_old", "shop_dev_plain"]);

    for (const { dropsAt } of first.leftOver) {
      expect(Date.parse(String(dropsAt))).toBeGreaterThanOrEqual(before + 7 * DAY);
      expect(Date.parse(String(dropsAt))).toBeLessThanOrEqual(Date.now() + 7 * DAY);
    }

    expect(first.notes.sort()).toEqual(
      ["shop_dev_old", "shop_dev_plain"].map(
        (name) =>
          `note: the worktree or branch of ${name} is gone, so \`branchkit new\` drops it after 7 days. To keep it: \`branchkit protect ${name}\``
      )
    );

    // The rest of what it says stays, and it is said once.
    expect(await metaOf("shop_dev_old")).toMatchObject({ clonedFrom: "shop_snapshot", kind: "branch", worktreePath: old });
    expect(await again()).toEqual({ dropped: [], leftOver: expect.arrayContaining(first.leftOver), notes: [] });

    // What is no date says nothing.
    await editMeta("shop_dev_old", { leftOverSince: "soon" });
    expect(await again()).toMatchObject({ dropped: [], notes: [expect.stringContaining("shop_dev_old is gone, so")] });
    await age("shop_dev_old", 7.01);
    await age("shop_dev_plain", 6.99);
    const last = await again();

    expect(last).toMatchObject({
      dropped: [{ checkpoints: ["before"], name: "shop_dev_old" }],
      leftOver: [{ name: "shop_dev_plain" }],
      notes: ["note: dropped shop_dev_old with its 1 checkpoint: its worktree or branch has been gone for 7 days"],
    });

    expect(await branchDbs()).toEqual(["shop_dev_here", "shop_dev_plain"]);

    await age("shop_dev_plain", 8);
    const text = await cli(["new", "--worktree", here]);

    expect(text.err).toBe("note: dropped shop_dev_plain: its worktree or branch has been gone for 7 days");
    expect(text.out).toMatch(/^shop_dev_here is already there/);
    expect(await branchDbs()).toEqual(["shop_dev_here"]);
  }, 120_000);

  it("starts the 7 days again for one that is back, in use or protected", async () => {
    await autoPrune("on");

    for (const branch of ["back", "busy", "pinned"]) {
      removeWorktree(await worktree(branch));
    }

    for (const branch of ["back", "busy", "pinned"]) {
      await age(`shop_dev_${branch}`, 8);
    }

    // Its own `new` gives the same database, also when that would be dropped by now.
    git(repo, "worktree", "add", "-q", join(tmp, "back"), "back");
    const client = new Client({ connectionString: uriFor("shop_dev_busy") });

    await client.connect();
    await ok("protect", "shop_dev_pinned", "--worktree", repo);

    expect(await again(join(tmp, "back"))).toEqual({ dropped: [], leftOver: [], notes: [] });

    for (const branch of ["back", "busy", "pinned"]) {
      expect(await metaOf(`shop_dev_${branch}`)).not.toHaveProperty("leftOverSince");
    }

    await client.end();
    const { dropped, leftOver } = await again();

    expect({ dropped, names: leftOver.map(({ name }) => name) }).toEqual({ dropped: [], names: ["shop_dev_busy"] });
    expect(await branchDbs()).toEqual(["shop_dev_back", "shop_dev_busy", "shop_dev_here", "shop_dev_pinned"]);
  }, 120_000);

  it("leaves what may be needed: a folder that was deleted by hand, rows that a merge left, and another clone's", async () => {
    await autoPrune("on");
    const byHand = await worktree("byhand");
    const theirs = await worktree("theirs");

    removeWorktree(await worktree("rows"));
    rmSync(byHand, { recursive: true });
    await age("shop_dev_byhand", 8);
    await age("shop_dev_rows", 8);
    await editMeta("shop_dev_rows", { leftBehind: "3" });
    await editMeta("shop_dev_theirs", { worktreeRepo: `elsewhere@${join(tmp, "elsewhere")}` });
    await age("shop_dev_theirs", 8);
    removeWorktree(theirs);

    const { dropped, leftOver, notes } = await again();

    expect({ dropped, leftOver }).toEqual({ dropped: [], leftOver: [{ dropsAt: null, name: "shop_dev_rows" }] });

    expect(notes).toEqual([
      `note: shop_dev_byhand is not dropped: the folder of its worktree is gone, but git still lists it: ${byHand}. If you deleted it, run \`git worktree prune\` first`,
      "note: 1 database left over: its worktree or branch is gone. `branchkit prune` shows and drops it",
    ]);

    expect(await metaOf("shop_dev_byhand")).not.toHaveProperty("leftOverSince");
    // When that one goes is up to the other clone.
    expect(await metaOf("shop_dev_theirs")).toHaveProperty("leftOverSince");
    expect(await branchDbs()).toEqual(["shop_dev_byhand", "shop_dev_here", "shop_dev_rows", "shop_dev_theirs"]);
  }, 120_000);

  it("goes on after what fails, and `new` gives its database whatever happens", async () => {
    await autoPrune("on");

    for (const branch of ["template", "foreign"]) {
      removeWorktree(await worktree(branch));
    }

    await age("shop_dev_template", 8);
    // Postgres refuses to drop a template, and to let anyone but its owner say something of a database.
    await sql('ALTER DATABASE "shop_dev_template" IS_TEMPLATE true');
    await sql("CREATE ROLE dev LOGIN CREATEDB PASSWORD 'dev'");
    await sql('ALTER DATABASE "shop_dev_template" OWNER TO dev');
    await sql('ALTER DATABASE "shop_dev_here" OWNER TO dev');
    const url = new URL(uriFor("shop_development"));

    url.username = "dev";
    url.password = "dev";
    const asDev = await cli(["new", "--worktree", here, "--url", url.toString()]);

    expect(asDev.code, asDev.err).toBe(0);

    expect(asDev.err.split("\n").filter((line) => line.startsWith("note:"))).toEqual([
      "note: could not clean up shop_dev_foreign: must be owner of database shop_dev_foreign",
      "note: could not clean up shop_dev_template: cannot drop a template database",
    ]);

    const records = join(repo, ".git", "worktrees");
    const later = join(tmp, "later");

    git(repo, "worktree", "add", "-q", "-b", "later", later);
    chmodSync(join(records, "here"), 0o000);

    try {
      const { dropped, leftOver, notes } = await again(later);

      expect({ dropped, leftOver }).toEqual({ dropped: [], leftOver: [] });
      expect(notes).toEqual([expect.stringMatching(/^note: could not look for left-over databases: /)]);
    } finally {
      chmodSync(join(records, "here"), 0o755);
    }

    expect(await branchDbs()).toEqual(["shop_dev_foreign", "shop_dev_here", "shop_dev_later", "shop_dev_template"]);
  }, 120_000);

  // Only here can something happen halfway: a program is a process of its own.
  it.skipIf(PROGRAM !== null)(
    "does not say that it dropped what another one just did",
    async () => {
      await autoPrune("on");
      removeWorktree(await worktree("old"));
      await age("shop_dev_old", 8);
      meanwhile.run = () => sql('DROP DATABASE "shop_dev_old"');
      expect(await again()).toEqual({ dropped: [], leftOver: [], notes: [] });
      expect(await branchDbs()).toEqual(["shop_dev_here"]);
    },
    60_000
  );

  it("works for several worktrees that run `new` at the same time", async () => {
    await autoPrune("on");
    const paths = [here, await worktree("a"), await worktree("b")];

    for (const branch of ["x", "y"]) {
      removeWorktree(await worktree(branch));
    }

    await age("shop_dev_x", 8);
    await age("shop_dev_y", 8);
    const all = await Promise.all(paths.map((path) => again(path)));

    // Each is dropped once, and only that one says so.
    expect(
      all
        .flatMap(({ dropped }) => dropped)
        .map(({ name }) => name)
        .sort()
    ).toEqual(["shop_dev_x", "shop_dev_y"]);

    expect(all.flatMap(({ notes }) => notes).filter((line) => !line.startsWith("note: dropped"))).toEqual([]);
    expect(await branchDbs()).toEqual(["shop_dev_a", "shop_dev_b", "shop_dev_here"]);
  }, 120_000);
});
