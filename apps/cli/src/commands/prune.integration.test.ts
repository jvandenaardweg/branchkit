/**
 * `branchkit prune` end to end: the real `runCli()` against a real Postgres of its own (testcontainers) and real
 * git worktrees. Needs Docker and pg_dump/pg_restore on PATH; skips (never fails) without them.
 */
import { execFileSync } from "node:child_process";
import { chmodSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { clearGitCaches } from "@branchkit/node/git";
import { Client } from "pg";
import { beforeEach, describe, expect, it } from "vitest";

import type { Skipped } from "../actions/left-over";
import type { Io } from "../io";
import type { TreeDb } from "../project-tree";
import { runCli } from "../testing/documented-cli";
import { useShop } from "../testing/shop";
import { systemPgMajor } from "../testing/system-pg";
import type { Orphan } from "./prune";

interface Result {
  dropped: Array<{ checkpoints: string[]; name: string }>;
  failed: Array<{ code: string; error: string; name: string }>;
  orphans: Orphan[];
  skipped: Skipped[];
  unfinished: Array<{ name: string; sizeBytes: number | null }>;
}

const major = systemPgMajor();
const suite = major === null ? describe.skip : describe;

suite("prune against a real Postgres", () => {
  const shop = useShop(major as number);
  const { cli, git, removeWorktree, sql, uriFor } = shop;
  let tmp: string;
  let repo: string;

  beforeEach(() => {
    ({ repo, tmp } = shop);
  });

  /** This project's branch databases and checkpoints. */
  const branchDbs = async (): Promise<string[]> =>
    (await sql("SELECT datname FROM pg_database WHERE datname LIKE 'shop\\_dev\\_%' OR datname LIKE 'ckpt\\_%' ORDER BY datname")).map(
      (row) => String(row.datname)
    );

  async function prune(...flags: string[]): Promise<Result & { code: number }> {
    const { code, err, out } = await cli(["prune", "--json", "--worktree", repo, ...flags]);

    expect(out, err).not.toBe("");

    return { code, ...(JSON.parse(out) as Result) };
  }

  const reasons = (skipped: Skipped[]): Record<string, string> => Object.fromEntries(skipped.map(({ name, reason }) => [name, reason]));

  async function ok(...argv: string[]): Promise<void> {
    const result = await cli(argv);

    expect(result.code, result.err).toBe(0);
  }

  /** A worktree of `from` on a new branch, with a database. */
  async function worktree(branch: string, opts: { forkOf?: string; from?: string } = {}): Promise<string> {
    const path = join(tmp, branch);

    git(opts.from ?? repo, "worktree", "add", "-q", "-b", branch, path);
    await ok("new", "--worktree", path, ...(opts.forkOf === undefined ? [] : ["--from", opts.forkOf]));

    return path;
  }

  /** Change what a database says about itself. */
  async function editMeta(name: string, fields: Record<string, string | undefined>): Promise<void> {
    const [{ comment }] = await sql(`SELECT shobj_description(oid, 'pg_database') AS comment FROM pg_database WHERE datname = '${name}'`);
    const meta = JSON.stringify({ ...(JSON.parse(String(comment)) as object), ...fields });

    await sql(`COMMENT ON DATABASE "${name}" IS '${meta}'`);
  }

  it("lists what is left over, and drops that and its checkpoints only on a yes", async () => {
    const old = await worktree("old");

    await ok("checkpoint", "save", "before", "--worktree", old);
    await worktree("fork", { forkOf: "old" });
    removeWorktree(old);
    await ok("checkpoint", "save", "mine", "--worktree", join(tmp, "fork"));
    const before = await branchDbs();

    expect(before).toEqual(["ckpt_shop_dev_fork_mine", "ckpt_shop_dev_old_before", "shop_dev_fork", "shop_dev_old"]);

    await editMeta("shop_dev_old", { leftBehind: "80" });
    const listed = await prune("--dry-run");

    expect(listed).toMatchObject({ code: 0, dropped: [], failed: [], skipped: [] });

    expect(listed.orphans).toEqual([
      {
        branch: "old",
        branchExists: true,
        checkpoints: ["before"],
        clonedAt: expect.any(String),
        leftBehind: 80,
        name: "shop_dev_old",
        renamedFrom: null,
        sizeBytes: expect.any(Number),
        worktreePath: old,
      },
    ]);

    const refused = await cli(["prune", "--worktree", repo]);

    expect(refused).toMatchObject({ code: 2, out: "" });

    expect(refused.err).toMatch(
      /^1 database whose worktree or branch is gone:\n\n {2}shop_dev_old\n {4}.+ · created just now · branch old still exists\n {4}worktree was .+\/old\n {4}with its 1 checkpoint: before\n {4}warning: 80 rows are only in shop_dev_old: the last merge into shop_development left them behind\n\nnote: `branchkit prune shop_dev_old --yes` drops only these\. Without names, `--yes` also drops what is left over by then\nThis DROPS 1 database and 1 checkpoint\./
    );

    for (const [argv, more] of [
      [["prune", "shop_dev_old"], {}],
      [["prune"], { interactive: true }],
    ] as const) {
      expect((await cli([...argv, "--worktree", repo], { ...more, confirm: () => Promise.resolve(false) })).err).not.toContain("note:");
    }

    const asJson = await cli(["prune", "--json", "--worktree", repo], { confirm: () => Promise.resolve(true) });

    expect(asJson.code).toBe(2);

    expect(JSON.parse(asJson.out)).toEqual({
      error: expect.stringMatching(/This DROPS 1 database .* then pass --yes/),
      code: "NEEDS_YES",
      refused: true,
    });

    expect(await cli(["prune", "--worktree", repo], { confirm: () => Promise.resolve(false) })).toMatchObject({ code: 0, out: "" });
    expect(await branchDbs()).toEqual(before);

    const done = await cli(["prune", "--worktree", repo], { confirm: () => Promise.resolve(true) });

    expect(done).toMatchObject({ code: 0, out: "dropped 1 database and 1 checkpoint\n  shop_dev_old with checkpoints: before" });
    expect(done.err).toMatch(/\n→ drop 1 database and 1 checkpoint$/);
    expect(await branchDbs()).toEqual(["ckpt_shop_dev_fork_mine", "shop_dev_fork"]);
    expect(await sql("SELECT 1 FROM pg_database WHERE datname IN ('shop_development', 'shop_snapshot')")).toHaveLength(2);

    expect((await cli(["prune", "--yes", "--worktree", repo])).out).toBe(
      "nothing to prune: no branch database has lost its worktree or branch"
    );
  }, 90_000);

  it("leaves alone what is not certainly left over, and says why", async () => {
    for (const branch of ["pinned", "busy", "deleted", "switched"]) {
      await worktree(branch);
    }

    await sql('CREATE DATABASE "shop_dev_handmade"');
    // This worktree went on with another branch: the first one's database is still its.
    git(join(tmp, "switched"), "switch", "-q", "-c", "next");
    await ok("new", "--worktree", join(tmp, "switched"));
    // Another clone of the repo on the same base, with a worktree that was renamed and moved since.
    const clone = join(tmp, "clone");

    execFileSync("git", ["clone", "-q", repo, clone]);
    writeFileSync(join(clone, ".env"), `DATABASE_URL=${uriFor("shop_development")}\n`);
    await worktree("theirs", { from: clone });
    await worktree("moved", { from: clone });
    git(clone, "worktree", "move", join(tmp, "moved"), join(tmp, "moved-on"));
    // One from before the clone was recorded.
    await worktree("early");
    await editMeta("shop_dev_early", { worktreeRepo: undefined });
    removeWorktree(join(tmp, "early"));

    await editMeta("shop_dev_pinned", { protectedAt: "2026-12-01T00:00:00.000Z" });
    removeWorktree(join(tmp, "pinned"));
    removeWorktree(join(tmp, "busy"));
    rmSync(join(tmp, "deleted"), { recursive: true });
    const client = new Client({ application_name: "my app", connectionString: uriFor("shop_dev_busy") });

    await client.connect();
    const before = await branchDbs();

    // `tree`, and so the interactive view, calls one an orphan only where `prune` finds its worktree gone.
    const tree = JSON.parse((await cli(["tree", "--json", "--worktree", repo])).out) as { databases: TreeDb[] };
    const rows = tree.databases.filter(({ role }) => role === "branch");

    expect(Object.fromEntries(rows.map(({ doubt, name, orphan }) => [name, orphan ? "orphan" : doubt?.reason]))).toEqual({
      shop_dev_busy: "orphan",
      shop_dev_deleted: "unpruned",
      shop_dev_early: "older",
      shop_dev_handmade: "unlinked",
      shop_dev_moved: "clone",
      shop_dev_pinned: "orphan",
      shop_dev_theirs: "clone",
    });

    const result = await prune("--yes");

    expect(result).toMatchObject({ code: 0, dropped: [], orphans: [] });

    expect(reasons(result.skipped)).toEqual({
      shop_dev_busy: "in-use",
      shop_dev_deleted: "unpruned",
      shop_dev_early: "older",
      shop_dev_handmade: "unlinked",
      shop_dev_moved: "clone",
      shop_dev_pinned: "pinned",
      shop_dev_theirs: "clone",
    });

    expect(result.skipped.find(({ reason }) => reason === "in-use")?.message).toBe("1 open connection (my app)");
    expect(await branchDbs()).toEqual(before);

    await client.end();
    git(repo, "worktree", "prune");
    expect((await prune("--yes")).dropped.map(({ name }) => name)).toEqual(["shop_dev_busy", "shop_dev_deleted"]);
  }, 120_000);

  it("leaves alone what a worktree of another clone uses too, or a new one on the same branch", async () => {
    // Two clones on one base, each with a worktree on the same branch. The second gets the database once the first one's is gone.
    const ours = await worktree("shared");
    const clone = join(tmp, "clone");

    execFileSync("git", ["clone", "-q", repo, clone]);
    writeFileSync(join(clone, ".env"), `DATABASE_URL=${uriFor("shop_development")}\n`);
    const theirs = join(tmp, "theirs");

    git(clone, "worktree", "add", "-q", "-b", "shared", theirs);
    expect(await cli(["env", "--worktree", theirs])).toMatchObject({ code: 2, err: expect.stringContaining(`it belongs to ${ours}`) });
    removeWorktree(ours);
    await ok("env", "--worktree", theirs);
    git(repo, "worktree", "add", "-q", ours, "shared");
    await ok("env", "--worktree", ours);
    git(clone, "worktree", "remove", "--force", theirs);
    const inClone = await cli(["prune", "--yes", "--json", "--worktree", clone]);

    expect((JSON.parse(inClone.out) as Result).skipped).toEqual([
      { message: "another clone of the repo may use it too", name: "shop_dev_shared", reason: "clone" },
    ]);

    // A new worktree goes on with what a removed one left, and then leaves the branch.
    removeWorktree(await worktree("reused"));
    const next = join(tmp, "next");

    git(repo, "worktree", "add", "-q", next, "reused");
    await ok("env", "--worktree", next);
    git(next, "switch", "-q", "--detach");
    expect(await prune("--yes")).toMatchObject({ dropped: [], orphans: [] });
    expect(await branchDbs()).toEqual(["shop_dev_reused", "shop_dev_shared"]);
  }, 90_000);

  it("shows what it does know of a database that does not say everything", async () => {
    const path = await worktree("bare");

    git(repo, "switch", "-q", "-c", "here");
    await ok("new", "--worktree", repo);
    git(repo, "switch", "-q", "main");
    git(repo, "branch", "-D", "here");
    removeWorktree(path);
    await editMeta("shop_dev_bare", { clonedAt: undefined, worktreeBranch: undefined, worktreeBranchId: undefined });
    // Its size is for those who may connect to it.
    await sql('REVOKE CONNECT ON DATABASE "shop_dev_bare" FROM PUBLIC');
    await sql("CREATE ROLE looker LOGIN PASSWORD 'looker'");
    const url = new URL(uriFor("shop_development"));

    url.username = "looker";
    url.password = "looker";

    const { code, err, out } = await cli(["prune", "--dry-run", "--worktree", repo, "--url", url.toString()]);

    expect(code, err).toBe(0);

    expect(out.split("\n")).toEqual([
      "2 databases whose worktree or branch is gone:",
      "",
      "  shop_dev_bare",
      "    ",
      `    worktree was ${path}`,
      "  shop_dev_here",
      expect.stringMatching(/^ {4}[\d.]+ MB · created .* · branch here is gone$/),
    ]);
  }, 60_000);

  it("says which one it is at, and why it leaves one that was named", async () => {
    for (const branch of ["one", "two", "busy"]) {
      removeWorktree(await worktree(branch));
    }

    await sql('CREATE DATABASE "shop_snapshot_next"');
    const client = new Client({ connectionString: uriFor("shop_dev_busy") });

    await client.connect();
    const shown = new Set<string>();
    let line: (() => string) | null = null as (() => string) | null;
    const timer = setInterval(() => line && shown.add(line()), 1);
    const [err, out]: [string[], string[]] = [[], []];

    const io: Io = {
      color: false,
      confirm: () => Promise.resolve(true),
      err: (text) => {
        err.push(text);
      },
      loading: (what) => {
        line = what;
      },
      out: (text) => out.push(text),
    };

    clearGitCaches();
    const named = ["shop_dev_one", "shop_dev_two", "shop_dev_busy", "shop_snapshot_next"];
    const code = await runCli(["prune", ...named, "--worktree", repo], io);

    clearInterval(timer);
    expect(code, err.join("\n")).toBe(0);
    expect([...shown]).toEqual(["1 of 3: shop_dev_one", "2 of 3: shop_dev_two", "3 of 3: shop_snapshot_next"]);
    expect(line).toBeNull();
    expect(err.join("\n")).toContain("Left alone:\n  shop_dev_busy  1 open connection (unnamed)\n");
    expect(out).toEqual(["dropped 3 databases\n  shop_dev_one\n  shop_dev_two\n  shop_snapshot_next"]);
    await client.end();
  }, 60_000);

  /** The snapshot, and what a copy left beside it. */
  const snapshots = async (): Promise<string[]> =>
    (await sql("SELECT datname FROM pg_database WHERE datname LIKE 'shop\\_snapshot%' ORDER BY datname")).map((row) => String(row.datname));

  it("lists what a copy that was stopped left, and drops it with the rest on a yes", async () => {
    removeWorktree(await worktree("old"));
    await sql('CREATE DATABASE "shop_snapshot_next"');
    await sql('CREATE DATABASE "shop_snapshot_next_bak"');

    const listed = await prune("--dry-run");
    const size = expect.any(Number) as number;

    expect(listed).toMatchObject({ code: 0, dropped: [], orphans: [{ name: "shop_dev_old" }] });

    expect(listed.unfinished).toEqual([
      { name: "shop_snapshot_next", sizeBytes: size },
      { name: "shop_snapshot_next_bak", sizeBytes: size },
    ]);

    const refused = await cli(["prune", "--worktree", repo]);

    expect(refused).toMatchObject({ code: 2, out: "" });

    expect(refused.err).toMatch(
      /\n {4}worktree was .+\/old\n\n2 unfinished copies, left by a stopped command:\n\n {2}shop_snapshot_next\n {4}[\d.]+ MB\n {2}shop_snapshot_next_bak\n {4}[\d.]+ MB\n\nnote: `branchkit prune shop_dev_old shop_snapshot_next shop_snapshot_next_bak --yes` drops only these\. .+\nThis DROPS 1 database and 2 unfinished copies\. There is no backup of them\.\n/
    );

    // One that is named, and nothing else.
    const one = await prune("shop_snapshot_next_bak", "--yes");

    expect(one).toMatchObject({ code: 0, dropped: [{ checkpoints: [], name: "shop_snapshot_next_bak" }], orphans: [], skipped: [] });
    expect(one.unfinished).toEqual([{ name: "shop_snapshot_next_bak", sizeBytes: size }]);
    expect(await snapshots()).toEqual(["shop_snapshot", "shop_snapshot_next"]);

    const done = await cli(["prune", "--yes", "--worktree", repo]);

    expect(done).toMatchObject({ code: 0, out: "dropped 2 databases\n  shop_dev_old\n  shop_snapshot_next" });
    expect(done.err).toMatch(/\n→ drop 1 database and 1 unfinished copy$/);
    expect([await snapshots(), await branchDbs()]).toEqual([["shop_snapshot"], []]);
  }, 90_000);

  it("asks about an unfinished copy alone, and leaves one that is being made right now", async () => {
    await worktree("first");
    await sql('CREATE DATABASE "shop_snapshot_next"');

    const refused = await cli(["prune", "--worktree", repo]);

    expect(refused.err).toMatch(
      /^1 unfinished copy, left by a stopped command:\n\n {2}shop_snapshot_next\n {4}[\d.]+ MB\n\nnote: .+\nThis DROPS 1 unfinished copy\.\n/
    );

    const line = /^Unfinished: shop_snapshot_next \([\d.]+ MB\), left by a stopped command\. `branchkit prune` drops it\.$/m;
    const listOf = async (): Promise<string> => (await cli(["ls", "--worktree", repo])).out;

    const list = await listOf();

    expect(list).toMatch(line);
    expect(list).toMatch(/ {2}· {2}4 databases {2}· /);

    // As a command does while it copies: it holds the lock of the snapshot on a connection of its own.
    const copying = new Client({ connectionString: uriFor("postgres") });

    await copying.connect();
    await copying.query("SELECT pg_advisory_lock(hashtextextended('branchkit:shop_snapshot', 0))");

    try {
      expect((await prune("--dry-run")).unfinished).toEqual([]);
      const during = await listOf();

      expect(during).not.toMatch(line);
      expect(during).toMatch(/ {2}· {2}3 databases {2}· /);
    } finally {
      await copying.end();
    }

    const { unfinished } = JSON.parse((await cli(["ls", "--json", "--worktree", repo])).out) as Pick<Result, "unfinished">;

    expect(unfinished).toEqual([{ name: "shop_snapshot_next", sizeBytes: expect.any(Number) as number }]);
    expect(await snapshots()).toEqual(["shop_snapshot", "shop_snapshot_next"]);
  }, 90_000);

  it("says so when an unfinished copy is gone by the time of the yes, or can't be dropped", async () => {
    await worktree("first");
    await sql('CREATE DATABASE "shop_snapshot_next"');

    const gone = await cli(["prune", "--worktree", repo], {
      // The next copy drops it, while the question is open.
      confirm: async () => {
        await sql('DROP DATABASE "shop_snapshot_next"');

        return true;
      },
    });

    expect(gone).toMatchObject({ code: 0, out: "dropped 0 databases\n\nLeft alone:\n  shop_snapshot_next  it is no longer there" });

    await sql('CREATE DATABASE "shop_snapshot_next"');
    // Postgres refuses to drop a template.
    await sql('ALTER DATABASE "shop_snapshot_next" IS_TEMPLATE true');
    const failed = await prune("--yes");

    expect(failed).toMatchObject({
      code: 1,
      dropped: [],
      failed: [{ code: "POSTGRES_ERROR", error: "cannot drop a template database", name: "shop_snapshot_next" }],
    });

    await sql('ALTER DATABASE "shop_snapshot_next" IS_TEMPLATE false');
  }, 90_000);

  it("leaves an unfinished copy alone while something is connected to it", async () => {
    await worktree("first");
    await sql('CREATE DATABASE "shop_snapshot_next"');

    const looking = new Client({ connectionString: uriFor("shop_snapshot_next") });

    await looking.connect();

    try {
      const result = await prune("--yes");

      expect(result).toMatchObject({ code: 0, dropped: [], failed: [] });
      expect(result.skipped).toEqual([{ message: "something is connected to it", name: "shop_snapshot_next", reason: "in-use" }]);
      expect((await looking.query("SELECT 1 AS still")).rows).toEqual([{ still: 1 }]);
    } finally {
      await looking.end();
    }

    expect(await snapshots()).toEqual(["shop_snapshot", "shop_snapshot_next"]);
  }, 90_000);

  it("drops only the databases that are named", async () => {
    for (const branch of ["a", "b"]) {
      removeWorktree(await worktree(branch));
    }

    await worktree("c");

    const result = await prune("shop_dev_a", "shop_dev_c", "shop_dev_typo", "--yes");

    expect(result.orphans.map(({ name }) => name)).toEqual(["shop_dev_a"]);
    expect(result.dropped).toEqual([{ checkpoints: [], name: "shop_dev_a" }]);
    expect(reasons(result.skipped)).toEqual({ shop_dev_c: "claimed", shop_dev_typo: "missing" });
    expect(await branchDbs()).toEqual(["shop_dev_b", "shop_dev_c"]);
  }, 60_000);

  it("drops nothing in a repo that is not the databases' own, while their worktrees are there", async () => {
    await worktree("feature");
    const unrelated = join(tmp, "unrelated");

    execFileSync("git", ["init", "-q", "-b", "main", unrelated]);

    const { code, out } = await cli(["prune", "--yes", "--json", "--worktree", unrelated, "--url", uriFor("shop_development")]);

    expect(code).toBe(0);
    expect(reasons((JSON.parse(out) as Result).skipped)).toEqual({ shop_dev_feature: "clone" });
    expect(await branchDbs()).toEqual(["shop_dev_feature"]);
  }, 60_000);

  it("stops when git's records can't be read, instead of taking every database for an orphan", async () => {
    await worktree("feature");
    const records = join(repo, ".git", "worktrees");

    chmodSync(records, 0o000);

    try {
      expect((await cli(["prune", "--yes", "--worktree", repo])).code).toBe(1);
    } finally {
      chmodSync(records, 0o755);
    }

    expect(await branchDbs()).toEqual(["shop_dev_feature"]);
  }, 60_000);

  it("looks again after the yes: drops only what is still as it was shown", async () => {
    for (const branch of ["taken", "saved", "gone", "still"]) {
      removeWorktree(await worktree(branch));
    }

    const done = await cli(["prune", "--worktree", repo], {
      confirm: async () => {
        git(repo, "worktree", "add", "-q", join(tmp, "taken"), "taken");
        await ok("new", "--worktree", join(tmp, "taken"));
        // From the interactive view, or the desktop app.
        await sql('CREATE DATABASE "ckpt_shop_dev_saved_late" TEMPLATE "shop_dev_saved"');
        await sql(`COMMENT ON DATABASE "ckpt_shop_dev_saved_late" IS '{"checkpointOf":"shop_dev_saved","checkpointName":"late"}'`);
        await sql('DROP DATABASE "shop_dev_gone"');

        return true;
      },
    });

    expect(done.code, done.err).toBe(0);

    expect(done.out.split("\n")).toEqual([
      "dropped 1 database",
      "  shop_dev_still",
      "",
      "Left alone:",
      "  shop_dev_gone   there is no branch database with this name",
      "  shop_dev_saved  it changed after it was listed",
      "  shop_dev_taken  a worktree or a branch uses it",
    ]);

    expect(await branchDbs()).toEqual(["ckpt_shop_dev_saved_late", "shop_dev_saved", "shop_dev_taken"]);
  }, 90_000);

  it("counts a client of a checkpoint or of the shadow database as one of the database", async () => {
    for (const branch of ["saved", "shadowed"]) {
      const path = await worktree(branch);

      await ok("checkpoint", "save", "one", "--worktree", path);
      removeWorktree(path);
    }

    await sql('CREATE DATABASE "shop_dev_shadowed_shadow"');
    await sql(`COMMENT ON DATABASE "shop_dev_shadowed_shadow" IS '{"shadowOf":"shop_dev_shadowed"}'`);
    const before = await branchDbs();

    const clients = ["ckpt_shop_dev_saved_one", "shop_dev_shadowed_shadow"].map(
      (name) => new Client({ application_name: "my app", connectionString: uriFor(name) })
    );

    await Promise.all(clients.map((client) => client.connect()));

    const { dropped, skipped } = await prune("--yes");

    expect(dropped).toEqual([]);

    expect(skipped).toEqual([
      { message: "1 open connection (my app in ckpt_shop_dev_saved_one)", name: "shop_dev_saved", reason: "in-use" },
      { message: "1 open connection (my app in shop_dev_shadowed_shadow)", name: "shop_dev_shadowed", reason: "in-use" },
    ]);

    expect(await branchDbs()).toEqual(before);
    await Promise.all(clients.map((client) => client.end()));
    expect((await prune("--yes")).dropped).toHaveLength(2);
    expect(await branchDbs()).toEqual([]);
  }, 90_000);

  it("does not disconnect a client that it can't see: Postgres refuses the drop, and it says so", async () => {
    removeWorktree(await worktree("busy"));
    // To a role of its own, the connections of another one are hidden.
    await sql("CREATE ROLE dev LOGIN CREATEDB PASSWORD 'dev'");
    await sql('ALTER DATABASE "shop_dev_busy" OWNER TO dev');
    const client = new Client({ connectionString: uriFor("shop_dev_busy") });

    await client.connect();
    const url = new URL(uriFor("shop_development"));

    url.username = "dev";
    url.password = "dev";

    const { code, out } = await cli(["prune", "--yes", "--json", "--worktree", repo, "--url", url.toString()]);

    const result = JSON.parse(out) as Result;

    expect([code, result.orphans.length, result.dropped, reasons(result.skipped)]).toEqual([0, 1, [], { shop_dev_busy: "in-use" }]);
    expect((await client.query("SELECT 1")).rows).toHaveLength(1);
    await client.end();
  }, 60_000);

  it("never prints a control character that is in a database's name, and doesn't drop such a one", async () => {
    removeWorktree(await worktree("old"));
    await sql('ALTER DATABASE "shop_dev_old" RENAME TO "shop_dev_old\u001B[2J"');

    const { code, err, out } = await cli(["prune", "--yes", "--worktree", repo]);

    expect(code).toBe(1);
    expect(err).toContain("shop_dev_old");
    expect(`${err}${out}`).not.toContain("\u001B");
    expect(await branchDbs()).toHaveLength(1);
  }, 60_000);

  it("goes on after a drop that fails, names it, and exits 1", async () => {
    for (const branch of ["a", "b", "c"]) {
      const path = await worktree(branch);

      await ok("checkpoint", "save", "one", "--worktree", path);
      removeWorktree(path);
    }

    // Postgres refuses to drop a template.
    await sql('ALTER DATABASE "shop_dev_a" IS_TEMPLATE true');
    await sql('ALTER DATABASE "ckpt_shop_dev_b_one" IS_TEMPLATE true');

    const result = await prune("--yes");

    expect(result.code).toBe(1);

    expect(result.dropped).toEqual([
      { checkpoints: [], name: "shop_dev_b" },
      { checkpoints: ["one"], name: "shop_dev_c" },
    ]);

    expect(result.failed).toEqual([
      { code: "POSTGRES_ERROR", error: "cannot drop a template database", name: "shop_dev_a" },
      { code: "POSTGRES_ERROR", error: "cannot drop a template database", name: "ckpt_shop_dev_b_one" },
    ]);

    // Its checkpoint is kept with it.
    expect(await branchDbs()).toEqual(["ckpt_shop_dev_a_one", "ckpt_shop_dev_b_one", "shop_dev_a"]);
  }, 90_000);
});
