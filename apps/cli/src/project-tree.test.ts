import { NO_RECORD } from "@branchkit/core/branch-id";
import type { Doubt } from "@branchkit/core/orphans";
import { assessMigrationStatus } from "@branchkit/core/worktree-migrations";
import { assertSafeIdentifier, defaultNamingForBase } from "@branchkit/core/worktree-naming";
import type { DbMeta } from "@branchkit/core/worktree-ops";
import { describe, expect, it } from "vitest";

import { tableView } from "./output/table-view";
import { type RenderOptions, renderList } from "./output/tree-lines";
import { type ListedRow, type TreeDb, type TreeInput, worktreeOf, worktreeUses } from "./project-tree";
import { treeOf } from "./testing/tree";
import { detailLines } from "./view/details";

const naming = defaultNamingForBase("shop_development");
const NOW = Date.parse("2026-12-15T12:00:00Z");
const ago = (minutes: number): string => new Date(NOW - minutes * 60_000).toISOString();
const MB = 1024 * 1024;

const db = (name: string, meta: DbMeta = {}, mb = 400) => ({ meta, name, sizeBytes: mb * MB });
const worktree = (branch: string | null, path: string, isMain = false) => ({ branch, isMain, path });
const fork = (name: string, from: string) => db(name, { clonedAt: ago(5), clonedFrom: from });

function input(overrides: Partial<Omit<TreeInput, "holders">> = {}): Omit<TreeInput, "holders"> {
  return {
    catalog: [db("shop_development"), db("shop_snapshot", { snapshotAt: ago(120) })],
    checkpoints: [],
    currentDb: null,
    naming,
    worktrees: [worktree("main", "/home/me/shop", true)],
    ...overrides,
  };
}

const options: RenderOptions = {
  color: false,
  home: "/home/me",
  naming,
  now: NOW,
  project: "shop",
  server: "localhost:5432  ·  PostgreSQL 18",
  startCopies: [],
  unfinished: [],
};

const parents = (dbs: TreeDb[]): Record<string, string | null> => Object.fromEntries(dbs.map((row) => [row.name, row.parent]));
const lineOf = (text: string, name: string): string => text.split("\n").find((line) => line.includes(name)) ?? "";

describe("buildTree", () => {
  it("hangs clones under the snapshot and forks under the branch they were forked from", () => {
    const dbs = treeOf(input({ catalog: [...input().catalog, fork("shop_dev_a", "shop_snapshot"), fork("shop_dev_b", "shop_dev_a")] }));

    expect(parents(dbs)).toEqual({
      shop_dev_a: "shop_snapshot",
      shop_dev_b: "shop_dev_a",
      shop_development: null,
      shop_snapshot: "shop_development",
    });
  });

  it("keeps a fork whose source was dropped, under the snapshot", () => {
    const dbs = treeOf(input({ catalog: [...input().catalog, fork("shop_dev_b", "shop_dev_gone")] }));

    expect(parents(dbs).shop_dev_b).toBe("shop_snapshot");
    expect(lineOf(renderList(dbs, options), "shop_dev_b")).toContain("forked from shop_dev_gone");
  });

  it("shows no control character of a folder or a branch as it is", () => {
    // A repo or a worktree can bring these: this one clears the screen, and \u009B does what ESC [ does.
    const worktrees = [worktree("main", "/home/me/s\u001B[2Jhop", true), worktree("a\u009B2Jb", "/home/me/w\u001B[2Jx")];
    const dbs = treeOf(input({ worktrees }));
    const shown = { ...options, project: "s\u001B[2Jhop" };

    for (const row of dbs.filter(({ role }) => role === "worktree")) {
      row.about = { number: null, source: "commit", text: "Add\u001B[2J a sale" };
    }

    const view = tableView(dbs, { ...shown, columns: 200 });
    const odd = dbs.find((row) => row.role === "worktree") as ListedRow;
    const details = detailLines(odd, dbs, { env: null, home: "/home/me", now: NOW, url: "" });
    const texts = [renderList(dbs, shown), view.rows.map(({ text }) => text).join("\n"), details.map(({ value }) => value).join("\n")];

    expect(texts[1]).toContain(String.raw`Add\x1b[2J a sale`);
    expect([texts[0], texts[2]]).toEqual([0, 2].map(() => expect.stringContaining(String.raw`~/w\x1b[2Jx`)));

    for (const text of texts) {
      expect(text).toContain(String.raw`a\x9b2Jb`);
      expect(text).not.toMatch(/[^\P{Cc}\n]/u);
    }

    expect(texts[0].split("\n")[0]).toContain(String.raw`s\x1b[2Jhop`);
    expect(odd).toMatchObject({ path: "/home/me/w\u001B[2Jx" });
  });

  it("draws every database once when two name each other as their source", () => {
    // `rm` in a, then `new --from b` there: a ← b ← a.
    const dbs = treeOf(
      input({
        catalog: [
          ...input().catalog,
          fork("shop_dev_a", "shop_dev_b"),
          fork("shop_dev_b", "shop_dev_a"),
          fork("shop_dev_c", "shop_dev_b"),
          fork("shop_dev_self", "shop_dev_self"),
        ],
      })
    );

    const text = renderList(dbs, options);

    expect(parents(dbs)).toMatchObject({
      shop_dev_a: "shop_snapshot",
      shop_dev_b: "shop_dev_a",
      shop_dev_c: "shop_dev_b",
      shop_dev_self: "shop_snapshot",
    });

    for (const name of ["shop_dev_a ", "shop_dev_b ", "shop_dev_c ", "shop_dev_self "]) {
      expect(text.split("\n").filter((line) => line.includes(`● ${name}`) || line.includes(`○ ${name}`))).toHaveLength(1);
    }
  });

  it("draws what is known when Postgres or a database's own record leaves something out", () => {
    const dbs = treeOf(input({ catalog: [db("shop_snapshot"), db("shop_dev_a")], checkpoints: [], worktrees: [] }));

    expect(dbs.map(({ at, from, name, parent, path, sizeBytes }) => ({ at, from, name, parent, path, sizeBytes }))).toEqual([
      { at: null, from: null, name: "shop_development", parent: null, path: null, sizeBytes: null },
      { at: null, from: null, name: "shop_snapshot", parent: "shop_development", path: null, sizeBytes: 400 * MB },
      { at: null, from: null, name: "shop_dev_a", parent: "shop_snapshot", path: null, sizeBytes: 400 * MB },
    ]);
  });

  it("only takes a directory from a row that has one", () => {
    const [base] = treeOf(input());

    expect(worktreeOf(base)).toBe("/home/me/shop");
    expect(() => worktreeOf({ ...base, path: null })).toThrow("no worktree uses shop_development");
  });

  it("falls back to base as the root when there is no snapshot", () => {
    const dbs = treeOf(input({ catalog: [db("shop_development"), fork("shop_dev_a", "shop_snapshot")] }));

    expect(parents(dbs)).toEqual({ shop_dev_a: "shop_development", shop_development: null });
    expect(renderList(dbs, options)).not.toContain("forked from");
  });

  it("keeps a checkpoint whose database was dropped elsewhere", () => {
    const checkpoint = { dbName: "ckpt_shop_dev_gone_x", name: "x", of: "shop_dev_gone", savedAt: ago(1), sizeBytes: MB };
    const dbs = treeOf(input({ checkpoints: [checkpoint] }));

    expect(parents(dbs).ckpt_shop_dev_gone_x).toBe("shop_snapshot");
    expect(renderList(dbs, options)).toContain("checkpoint · of shop_dev_gone (dropped) · 1m ago");
  });

  it("marks a branch database as an orphan only when it is left over for certain, and hides what is no branch's", () => {
    const dbs = treeOf(
      input({
        catalog: [
          ...input().catalog,
          fork("shop_dev_a", "shop_snapshot"),
          db("shop_dev_a_shadow", { shadowOf: "shop_dev_a" }),
          db("shop_dev_old"),
          // The snapshot of a base that is called shop_dev_tools.
          db("shop_dev_tools_snapshot", { kind: "snapshot", snapshotAt: ago(120) }),
        ],
        // A worktree's row wins from a verdict: it was there a moment ago.
        leftOver: new Map([
          ["shop_dev_a", null],
          ["shop_dev_old", null],
        ]),
        worktrees: [worktree("main", "/home/me/shop", true), worktree("a", "/home/me/shop-a"), worktree(null, "/home/me/detached")],
      })
    );

    expect(dbs.filter((row) => row.role === "branch").map((row) => [row.name, row.orphan, row.path])).toEqual([
      ["shop_dev_a", false, "/home/me/shop-a"],
      ["shop_dev_old", true, null],
    ]);
  });

  it("calls none an orphan that another clone may use, or that nothing is known about", () => {
    const clone = { message: "made for a worktree of another clone: /code/x", reason: "clone" } as const;
    const older = { message: "nothing records which clone it was made in", reason: "older" } as const;
    const switched = { message: "its worktree is still there: /code/y", reason: "switched" } as const;

    const dbs = treeOf(
      input({
        catalog: [
          ...input().catalog,
          fork("shop_dev_older", "shop_snapshot"),
          fork("shop_dev_theirs", "shop_snapshot"),
          db("shop_dev_switched", { clonedAt: ago(5), clonedFrom: "shop_snapshot", worktreeBranch: "search" }),
          db("shop_dev_unjudged", { worktreeBranch: "main" }),
        ],
        localBranches: new Map([["main", NO_RECORD]]),
        leftOver: new Map<string, Doubt>([
          ["shop_dev_switched", switched],
          ["shop_dev_older", older],
          ["shop_dev_theirs", clone],
        ]),
      })
    );

    const text = renderList(dbs, options);

    expect(dbs.filter((row) => row.role === "branch").map((row) => [row.name, row.orphan, row.doubt])).toEqual([
      ["shop_dev_older", false, older],
      ["shop_dev_switched", false, switched],
      ["shop_dev_theirs", false, clone],
      ["shop_dev_unjudged", false, null],
    ]);

    expect(lineOf(text, "shop_dev_theirs")).toMatch(/no worktree here · created 5m ago +other clone$/);
    expect(lineOf(text, "shop_dev_older")).toMatch(/no worktree here · created 5m ago +unclear$/);
    expect(lineOf(text, "shop_dev_switched")).toMatch(/search was deleted or renamed · created 5m ago +left over$/);
    expect(lineOf(text, "shop_dev_unjudged")).toMatch(/main · not checked out$/);
  });
});

describe("a branch with a database of its own in the primary checkout", () => {
  const ID = "br_aaaaaaaaaaaa@/home/me/shop/.git";
  const made = { worktreeBranch: "search", worktreeBranchId: ID, worktreePath: "/home/me/shop", worktreeToken: ID };

  const tree = (branch: string, token: string | null, branches = ["main", "search"]): TreeDb[] =>
    treeOf(
      input({
        catalog: [...input().catalog, db("shop_dev_search", { clonedAt: ago(5), clonedFrom: "shop_snapshot", ...made })],
        currentDb: token === null ? "shop_development" : "shop_dev_search",
        leftOver: branches.includes("search") ? undefined : new Map([["shop_dev_search", null]]),
        localBranches: new Map(
          branches.map((name) => [name, name === "main" ? NO_RECORD : { dbName: "shop_dev_search", ids: [ID], recordedAs: name }])
        ),
        worktrees: [{ ...worktree(branch, "/home/me/shop", true), token }],
      })
    );

  it("has the checkout while it is on that branch, and the base has none", () => {
    const text = renderList(tree("search", ID), options);

    expect(lineOf(text, "shop_dev_search")).toMatch(/search · ~\/shop +← here$/);
    expect(lineOf(text, "shop_development")).toMatch(/base$/);
  });

  it("is not checked out while the checkout is on another one, and an orphan once it is deleted", () => {
    const text = renderList(tree("main", null), options);

    expect(lineOf(text, "shop_dev_search")).toMatch(/search · not checked out$/);
    expect(lineOf(text, "shop_development")).toContain("main · ~/shop");

    expect(lineOf(renderList(tree("main", null, ["main"]), options), "shop_dev_search")).toMatch(/search is gone · created 5m ago$/);
  });
});

it("says of a database that nothing uses what there is no more", () => {
  const gone = (meta: DbMeta, branches?: string[]): string | undefined =>
    treeOf(
      input({
        catalog: [...input().catalog, db("shop_dev_a", meta)],
        leftOver: new Map([["shop_dev_a", null]]),
        localBranches: branches && new Map(branches.map((name) => [name, NO_RECORD])),
      })
    ).find(({ name }) => name === "shop_dev_a")?.gone;

  expect(gone({ worktreeBranch: "a", worktreeBranchId: "br_aaaaaaaaaaaa@/home/me/shop/.git" }, ["main"])).toBe("a is gone");
  // One that was made before branches had an id.
  expect(gone({ worktreeBranch: "a" }, ["main"])).toBe("a was deleted or renamed");
  expect(gone({ worktreeBranch: "a" }, ["main", "a"])).toBe("the worktree of a is gone");
  expect(gone({}, ["main"])).toBe("its worktree is gone");
  expect(gone({ worktreeBranch: "a" })).toBe("its worktree is gone");
});

describe("worktrees without a database of their own", () => {
  const tree = (): TreeDb[] =>
    treeOf(
      input({
        catalog: [...input().catalog, fork("shop_dev_add_sale", "shop_snapshot")],
        currentDb: "shop_dev_fix_typo",
        herePath: "/home/me/shop-typo",
        sharing: new Set(["/home/me/shop-typo"]),
        worktrees: [
          worktree("main", "/home/me/shop", true),
          worktree("add-sale", "/home/me/shop-pay"),
          worktree("fix/typo", "/home/me/shop-typo"),
          worktree("spike/search", "/home/me/shop-spike"),
          worktree(null, "/home/me/shop-bisect"),
        ],
      })
    );

  it("get a row each under the base, saying whether they chose it", () => {
    const rows = tree().filter((row) => row.role === "worktree");

    expect(rows.map((row) => [row.branch, row.parent, row.usesBase, row.current])).toEqual([
      ["fix/typo", "shop_development", true, true],
      ["spike/search", "shop_development", false, false],
      [null, "shop_development", false, false],
    ]);

    // No database can have such a name: core refuses it before any SQL is built from it.
    for (const row of rows) {
      expect(() => assertSafeIdentifier("database", row.name)).toThrow(/invalid database/);
    }
  });

  it("are drawn after the branches, and are not counted as databases", () => {
    expect(renderList(tree(), options)).toBe(
      [
        "shop  ·  localhost:5432  ·  PostgreSQL 18  ·  3 databases  ·  1.2 GB",
        "",
        "● shop_development      400 MB  main · ~/shop",
        "├─ ● shop_dev_add_sale  400 MB  add-sale · ~/shop-pay",
        "├─ ○ fix/typo                -  uses shop_development · ~/shop-typo  ← here",
        "├─ ○ spike/search            -  not chosen yet · ~/shop-spike",
        "└─ ○ (detached)              -  not chosen yet · ~/shop-bisect",
        "",
        "Not listed: shop_snapshot (400 MB), which Branchkit needs for new databases and merges",
      ].join("\n")
    );
  });

  it("say what they use in the view's status column", () => {
    const { rows } = tableView(tree(), { ...options, columns: 100 });

    expect(rows.find((row) => row.db.branch === "fix/typo")?.text).toMatch(/├─ ○ fix\/typo +– +– +uses base +–$/);
    expect(rows.find((row) => row.db.branch === "spike/search")?.text).toMatch(/○ spike\/search +– +– +not chosen yet +–$/);
  });

  it("are listed with every other linked worktree, each with its database", () => {
    const { worktrees } = input({
      worktrees: [worktree("main", "/shop", true), worktree("a", "/a"), worktree("b", "/b"), worktree("c", "/c")],
    });

    expect(worktreeUses(worktrees, new Map([["shop_dev_a", { path: "/a" }]]), new Set(["/a", "/b"]))).toEqual([
      // Its own database wins over a choice for the base that was left behind.
      { branch: "a", database: "shop_dev_a", path: "/a", usesBase: false },
      { branch: "b", database: null, path: "/b", usesBase: true },
      { branch: "c", database: null, path: "/c", usesBase: false },
    ]);
  });
});

describe("renderList", () => {
  const full = (onBase = ["1"]): TreeDb[] => {
    const dbs = treeOf({
      catalog: [
        db("shop_development", {}, 412),
        db("shop_development_bak_20261213120000", {}, 412),
        db("shop_snapshot", { snapshotAt: ago(120) }, 412),
        db("shop_dev_feature_add_sale", { clonedAt: ago(3000), clonedFrom: "shop_snapshot" }, 428),
        db("shop_dev_hotfix", { clonedAt: ago(14), clonedFrom: "shop_dev_feature_add_sale", protectedAt: ago(1) }, 428),
        db("shop_dev_old", { clonedAt: ago(21 * 24 * 60), clonedFrom: "shop_snapshot" }, 398),
      ],
      checkpoints: [
        { dbName: "ckpt_1", name: "seeded", of: "shop_dev_feature_add_sale", savedAt: ago(2900), sizeBytes: 420 * MB },
        { dbName: "ckpt_2", name: "before", of: "shop_dev_feature_add_sale", savedAt: ago(14), sizeBytes: null },
      ],
      currentDb: "shop_dev_hotfix",
      leftOver: new Map([["shop_dev_old", null]]),
      naming,
      worktrees: [
        worktree("main", "/home/me/shop", true),
        worktree("feature/add-sale", "/home/me/shop-add-sale"),
        worktree("hotfix", "/srv/shop-hotfix"),
      ],
    });

    const migrated = (name: string, applied: string[]): void => {
      const target = dbs.find((row) => row.name === name);

      if (target) {
        target.migrations = {
          ...assessMigrationStatus({ applied, mainOnDisk: ["1"], worktreeOnDisk: ["1"] }),
          guarded: true,
        };
      }
    };

    migrated("shop_development", onBase);
    migrated("shop_dev_feature_add_sale", ["1"]);
    migrated("shop_dev_hotfix", ["1", "2"]);

    return dbs;
  };

  it("draws the whole project", () => {
    expect(renderList(full(), options)).toBe(
      [
        "shop  ·  localhost:5432  ·  PostgreSQL 18  ·  6 databases, 2 checkpoints  ·  2.8 GB",
        "",
        "● shop_development                        412 MB  main · ~/shop",
        "├─ ● shop_dev_feature_add_sale            428 MB  feature/add-sale · ~/shop-add-sale      ✓ same migrations",
        "│  ├─ ◆ before                                 -  checkpoint · 14m ago",
        "│  ├─ ◆ seeded                            420 MB  checkpoint · 2d ago",
        "│  └─ ● shop_dev_hotfix 🔒                428 MB  hotfix · /srv/shop-hotfix               ▲ 1 not on main  ← here",
        "├─ ○ shop_dev_old                         398 MB  its worktree is gone · created 21d ago",
        "└─ ◇ shop_development_bak_20261213120000  412 MB  backup · 2d ago",
        "",
        "Not listed: shop_snapshot (412 MB), which Branchkit needs for new databases and merges",
      ].join("\n")
    );
  });

  it("says of the base only what is wrong with its migrations", () => {
    const base = (applied: string[]) => lineOf(renderList(full(applied), options), "shop_development ");

    expect(base(["1"])).toMatch(/~\/shop$/);
    expect(base([])).toMatch(/~\/shop +⚠ 1 pending$/);
    expect(base(["1", "2"])).toMatch(/~\/shop +▲ 1 not on main$/);
  });

  it("counts the databases it doesn't list, and says below the list what they take", () => {
    const startCopies = [
      { name: "start_shop_development_1a2b", sizeBytes: 100 * 1024 ** 2, usedBy: ["shop_dev_feature_add_sale", "shop_dev_old"] },
      { name: "start_shop_development_3c4d", sizeBytes: null, usedBy: [] },
    ];

    const lines = renderList(full(), { ...options, startCopies }).split("\n");

    expect(lines[0]).toMatch(/ 8 databases, 2 checkpoints {2}· {2}2\.9 GB$/);
    expect(lines.at(-1)).toBe("Not listed: shop_snapshot and 2 more copies (512 MB), which Branchkit needs for new databases and merges");
    const one = renderList(full(), { ...options, startCopies: startCopies.slice(0, 1) });

    expect(one.split("\n").at(-1)).toContain("shop_snapshot and 1 more copy (512 MB)");
  });

  it("counts what a copy that was stopped left, and says below the list how to drop it", () => {
    const unfinished = [
      { name: "shop_snapshot_next", sizeBytes: 700 * 1024 ** 2 },
      { name: "shop_snapshot_next_base", sizeBytes: null },
    ];

    const lines = renderList(full(), { ...options, unfinished }).split("\n");

    expect(lines[0]).toMatch(/ 8 databases, 2 checkpoints {2}· {2}3\.5 GB$/);

    expect(lines.slice(-2)).toEqual([
      "Not listed: shop_snapshot (412 MB), which Branchkit needs for new databases and merges",
      "Unfinished: shop_snapshot_next and 1 more copy (700 MB), left by a stopped command. `branchkit prune` drops them.",
    ]);

    const one = renderList(full(), { ...options, unfinished: unfinished.slice(0, 1) });

    expect(one.split("\n").at(-1)).toBe("Unfinished: shop_snapshot_next (700 MB), left by a stopped command. `branchkit prune` drops it.");
  });

  it("knows a snapshot that base has written rows past", () => {
    const at = { baseWrites: "100", snapshotAt: ago(120) };

    const tree = (baseWrites: string) =>
      treeOf(input({ catalog: [{ ...db("shop_development"), writes: baseWrites }, db("shop_snapshot", at)] }));

    const snapshot = (rows: TreeDb[]) => rows.find((row) => row.role === "snapshot");

    expect(snapshot(tree("100"))?.freshness).toMatchObject({ state: "fresh" });
    expect(snapshot(tree("142"))?.freshness).toMatchObject({ changedRows: 42, state: "stale" });
  });

  it("colours only when asked", () => {
    expect(renderList(full(), { ...options, color: true })).toContain("\u001B[");
  });

  it("shortens the detail column to fit the terminal, never the status or the marker", () => {
    const text = renderList(full(), { ...options, columns: 95 });

    expect(Math.max(...text.split("\n").map((line) => line.length))).toBeLessThanOrEqual(95);
    expect(lineOf(text, "shop_dev_hotfix")).toMatch(/shop_dev_hotfix 🔒 .*….* {2}▲ 1 not on main {2}← here$/);
  });
});
