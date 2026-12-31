import type { MigrationStatus } from "@branchkit/core/promote-presentation";
import { defaultNamingForBase } from "@branchkit/core/worktree-naming";
import { describe, expect, it } from "vitest";

import { type Status, statusLines } from "./status";

const NOW = Date.parse("2026-12-23T12:00:00Z");
const DB = "shop_dev_feature_add_sale";

const own: Status = {
  about: null,
  apps: { clients: [{ command: "node", connections: 2, databases: [DB], pid: 49_807 }], state: "ok", wrong: [] },
  base: "shop_development",
  branch: "feature/add-sale",
  checkpoints: [{ name: "before_migration", savedAt: "2026-12-23T11:46:00Z" }],
  clonedAt: "2026-12-23T10:00:00Z",
  database: DB,
  from: "shop_snapshot",
  migrations: {
    ahead: ["20261220140000_add_coupons"],
    aheadMergedUpstream: [],
    behind: [],
    behindOrigin: [],
    guarded: true,
    pending: [],
    promotable: false,
    state: "ahead",
  },
  settings: [],
  sharedIds: true,
  state: "own",
  uncheckedMigrations: [],
  worktree: "/code/shop-add-sale",
};

/** A worktree without a database of its own has nothing to say about one. */
const none: Status = {
  ...own,
  apps: { clients: [], state: "none", wrong: [] },
  checkpoints: [],
  clonedAt: null,
  database: null,
  from: null,
  migrations: null,
  sharedIds: null,
  state: "undecided",
};

const lines = (
  status: Status,
  branchDbs = 1,
  inPrimary = false,
  onBase: Status["settings"] = [],
  refusal: string | null = null,
  sharesIds = true,
  more: { appsIssue?: string; waited?: number } = {}
): string[] =>
  statusLines(status, {
    appsIssue: null,
    branchDbs,
    color: false,
    inPrimary,
    isMainBranch: status.branch === "main",
    leftOver: [],
    naming: defaultNamingForBase("shop_development"),
    now: NOW,
    onBase,
    pinned: false,
    refusal,
    sharesIds,
    ...more,
  });

/** What it says of the apps. */
const app = (apps: Status["apps"], more: { appsIssue?: string; waited?: number } = {}, status = own): string | undefined =>
  lines({ ...status, apps }, 1, false, [], null, true, more)
    .join("\n")
    .match(/^ {2}App +(.*)$/m)?.[1];

describe("statusLines", () => {
  it("says when a database gives out ids by itself, unless it is meant to", () => {
    const alone = { ...own, sharedIds: false };

    expect(lines(alone)).toContain(
      "! this database gives out ids by itself, so a new row can get one that the base has too. Before you add rows: branchkit sync"
    );

    expect(lines(alone, 1, false, [], null, false)).toEqual(lines(own));
  });

  it("says what this worktree's own database is and how it is doing", () => {
    expect(lines(own)).toEqual([
      "This worktree has its own database: shop_dev_feature_add_sale",
      "",
      "  Branch       feature/add-sale",
      "  Copied from  shop_development, 2h ago",
      "  Migrations   ▲ 1 not on main",
      "  App          ✓ node (pid 49807) uses shop_dev_feature_add_sale",
      "  Checkpoints  before_migration (14m ago)",
      "",
      "See what changed: branchkit diff",
    ]);

    expect(lines({ ...own, from: "shop_dev_api" }).join("\n")).toContain("Copied from  shop_dev_api, 2h ago");
  });

  it("says of the base only what is wrong with its migrations", () => {
    const migrations = { ...(own.migrations as MigrationStatus), ahead: [], state: "in_sync" as const };
    const primary: Status = { ...own, checkpoints: [], clonedAt: null, database: "shop_development", from: null, state: "primary" };

    expect(lines({ ...own, migrations }).join("\n")).toContain("✓ same migrations");
    expect(lines({ ...primary, migrations }).join("\n")).not.toContain("Migrations");

    expect(lines({ ...primary, migrations: { ...migrations, pending: ["1"], state: "pending" } }).join("\n")).toMatch(
      /Migrations +⚠ 1 pending/
    );
  });

  it("says which migrations its verdict is not about", () => {
    const uncheckedMigrations = ["packages/auth/drizzle", "packages/shop/prisma/migrations"];

    expect(lines({ ...own, uncheckedMigrations }).slice(-4)).toEqual([
      "",
      "! not checked here: the migrations in packages/auth/drizzle, packages/shop/prisma/migrations. merge, sync and diff do check them. promote can't, so it refuses",
      "",
      "See what changed: branchkit diff",
    ]);

    const base = lines({ ...own, state: "primary", uncheckedMigrations }).join("\n");

    expect(base).toContain("merge, sync and diff do check them\n");
  });

  it("says which settings lead to the database of another branch, and what points them back", () => {
    const setting = { branch: "feature/search", database: "shop_dev_feature_search", file: ".env.local", key: "DATABASE_URL" };
    const settings = [setting, { ...setting, key: "DIRECT_URL" }, { ...setting, file: "apps/web/.env" }];

    const line =
      "you're on feature/add-sale, but DATABASE_URL and DIRECT_URL in .env.local and DATABASE_URL in apps/web/.env lead to shop_dev_feature_search, the database of feature/search";

    expect(lines({ ...own, settings }).slice(-4)).toEqual([
      "",
      `! ${line} — \`branchkit new\` points this worktree to ${DB}`,
      "",
      "See what changed: branchkit diff",
    ]);

    expect(lines({ ...none, database: "shop_development", settings: [setting], state: "base" }).join("\n")).toContain(
      "leads to shop_dev_feature_search, the database of feature/search — `branchkit use-base` points this worktree to shop_development"
    );

    expect(lines({ ...none, settings: [setting] })).toContain(
      "! you're on feature/add-sale, but DATABASE_URL in .env.local leads to shop_dev_feature_search, the database of feature/search"
    );

    // One that leads to the base only counts when nothing overrides it.
    const onBase = [{ ...setting, branch: null, database: "shop_development" }];

    expect(lines({ ...own, settings: onBase })).toEqual(lines(own));

    expect(lines({ ...own, settings: onBase }, 1, false, onBase)).toContain(
      `! DATABASE_URL in .env.local leads to the shared shop_development — \`branchkit new\` points this worktree to ${own.database}`
    );
  });

  it("shows no control character of a file, a branch or a program as it is", () => {
    const setting = { branch: "b", database: "shop_dev_b", file: ".env.\u001B[2Ax", key: "DATABASE_URL" };
    const clients = [{ command: "no\u001B[2Ade", connections: 1, databases: [DB], pid: 1 }];
    const text = lines({ ...own, apps: { clients, state: "ok", wrong: [] }, branch: "a\u009B2A", settings: [setting] }).join("\n");

    expect(text).toContain(String.raw`DATABASE_URL in .env.\x1b[2Ax leads to`);
    expect(text).toContain(String.raw`✓ no\x1b[2Ade (pid 1) uses`);
    expect(text).toContain(String.raw`Branch       a\x9b2A`);
    expect(text).not.toMatch(/[^\P{Cc}\n]/u);
  });

  it("says what to run without a database of its own", () => {
    expect(
      lines({ ...none, branch: null })
        .join("\n")
        .split("\n")
    ).toEqual([
      "This worktree has no database of its own yet",
      "",
      "  Branch  (detached)",
      "  App     none connected",
      "",
      "Create one: branchkit new. Or keep the shared shop_development: branchkit use-base",
    ]);

    const shared = lines({ ...none, database: "shop_development", state: "base" });

    expect([shared[0], shared.at(-1)]).toEqual([
      "This worktree uses the shared database: shop_development",
      "Give it its own database: branchkit new",
    ]);
  });

  it("says in the primary checkout how many databases the branches have", () => {
    const primary: Status = { ...none, branch: "main", database: "shop_development", state: "primary" };

    expect(lines(primary, 3)).toEqual([
      "This is the primary checkout, which works on the base database: shop_development",
      "",
      "  Branch    main",
      "  App       none connected",
      "  Branches  3 databases",
      "",
      "See them all: branchkit ls",
    ]);

    expect(lines(primary, 0).join("\n")).not.toContain("Branches");
    expect(lines(primary, 0).at(-1)).toContain("git worktree add <path> -b <branch>, then branchkit new on it");
    expect(lines({ ...primary, branch: "feature/search" }, 3).at(-1)).toBe("Give this branch its own database: branchkit new");
  });

  it("does not offer a database where `new` refuses, and says why", () => {
    const refusal = 'refusing to use "shop_dev_test": it is a\u001B[2A test';
    const shown = String.raw`refusing to use "shop_dev_test": it is a\x1b[2A test`;
    const base: Status = { ...none, branch: "test", database: "shop_development", state: "base" };

    expect(lines(base, 1, false, [], refusal).at(-1)).toBe(`This worktree can't get its own database: ${shown}`);
    expect(lines({ ...base, state: "primary" }, 1, true, [], refusal).at(-1)).toBe(`This branch can't get its own database: ${shown}`);
  });

  it("speaks of the branch in the primary checkout, where the database goes with that", () => {
    expect(lines(own, 1, true)[0]).toBe("This branch has its own database: shop_dev_feature_add_sale");
    expect(lines(none, 1, true)[0]).toBe("This branch has no database of its own yet");
  });

  it("names the apps that are on another database, and says so when that can't be seen", () => {
    const client = (pid: number, databases: string[] | null) => ({ command: "node", connections: 1, databases, pid });
    const base = ["shop_development"];

    expect(app({ clients: [client(1, base), client(2, [DB])], state: "wrong", wrong: base })).toBe(
      `✗ node (pid 1) uses shop_development, not ${DB}: run \`branchkit new\` and restart it, or start it with \`branchkit run <command>\``
    );

    const wrong = { clients: [client(1, [DB])], state: "wrong" as const, wrong: [DB] };
    const shared: Status = { ...none, database: "shop_development", state: "base" };

    expect(app(wrong, {}, shared)).toContain("not shop_development: run `branchkit use-base` and restart it");
    // The last line says what to choose from.
    expect(app(wrong, {}, none)).toBe(`✗ node (pid 1) uses ${DB}, not shop_development`);

    expect(app({ clients: [1, 2, 3, 4, 5].map((pid) => client(pid, [DB])), state: "ok", wrong: [] })).toBe(
      `✓ node (pid 1), node (pid 2), node (pid 3) and 2 more use ${DB}`
    );

    expect(app({ clients: [client(1, null)], state: "unknown", wrong: [] })).toContain("the server hides to which database");
    expect(app(null)).toBe("not known");
    expect(app(null, { appsIssue: "no l\u001B[2Asof" })).toBe(String.raw`not known: no l\x1b[2Asof`);

    expect(app({ clients: [], state: "none", wrong: [] }, { waited: 30 })).toBe(
      "✗ none connected in 30s: start your app, or open a page of it that reads the database"
    );
  });
});
