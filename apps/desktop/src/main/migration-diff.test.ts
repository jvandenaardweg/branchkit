import type { MigrationAdapter } from "@branchkit/core/adapters/adapter";
import { NoneAdapter } from "@branchkit/core/adapters/none";
import type { PgConnector } from "@branchkit/core/pg-ports";
import { FakePg } from "@branchkit/core/testing/fake-pg";
import type { NamingConfig } from "@branchkit/core/worktree-naming";
import type { DbMeta } from "@branchkit/core/worktree-ops";
import type { WorktreeInfo } from "@branchkit/node/git";
import { describe, expect, it } from "vitest";

import { type MigrationDiffDeps, worktreeMigrationDiff } from "./migration-diff";

const NAMING: NamingConfig = { baseDbName: "app_dev", snapshotDbName: "app_snap", devDbPrefix: "app_dev_wt_", backupInfix: "_bak_" };

class FakeAdapter implements MigrationAdapter {
  readonly guardsPromote = true;
  readonly migrateCommand = null;
  readonly migrationsRelativePath = null;
  /** journalDirs received per db name in the last listAppliedMigrations call — for propagation assertions. */
  readonly journalDirsByDb: Record<string, readonly string[] | undefined> = {};
  private readonly onDisk: Record<string, string[]>;
  private readonly appliedByDb: Record<string, string[] | null>;
  private readonly sqlByKey: Record<string, string>;
  constructor(onDisk: Record<string, string[]>, appliedByDb: Record<string, string[] | null>, sqlByKey: Record<string, string> = {}) {
    this.onDisk = onDisk;
    this.appliedByDb = appliedByDb;
    this.sqlByKey = sqlByKey;
  }
  hasMigrationsSource(): Promise<boolean> {
    return Promise.resolve(true);
  }
  listOnDiskMigrations(dir: string): Promise<string[]> {
    return Promise.resolve(this.onDisk[dir] ?? []);
  }
  listMigrationsOnRef(): Promise<string[]> {
    return Promise.resolve([]);
  }
  migrationsDir(dir: string): string {
    return dir;
  }
  readMigrationSql(dir: string, name: string): Promise<string | null> {
    return Promise.resolve(this.sqlByKey[`${dir}\0${name}`] ?? null);
  }
  listAppliedMigrations(_c: PgConnector, db: string, journalDirs?: readonly string[]): Promise<string[] | null> {
    this.journalDirsByDb[db] = journalDirs;

    return Promise.resolve(db in this.appliedByDb ? this.appliedByDb[db] : null);
  }
}

/** A server with these databases, all made by Branchkit. */
function serverWith(dbs: Record<string, DbMeta>): FakePg {
  const pg = new FakePg();

  for (const [name, meta] of Object.entries(dbs)) {
    pg.dbs.add(name);
    pg.comments.set(name, { clonedFrom: "app_snap", ...meta });
  }

  return pg;
}

const CONNECTOR = serverWith({ app_dev_wt_feature: {} });

const WORKTREES: WorktreeInfo[] = [
  { path: "/repo", branch: "main", isMain: true, head: "aaa" },
  { path: "/repo/wt-feature", branch: "feature", isMain: false, head: "bbb" },
];

function deps(adapter: MigrationAdapter, worktrees: WorktreeInfo[] = WORKTREES): MigrationDiffDeps {
  return {
    adapter,
    connector: CONNECTOR,
    getMainWorktreeRoot: () => Promise.resolve("/repo"),
    listWorktrees: () => Promise.resolve(worktrees),
    naming: NAMING,
  };
}

describe("worktreeMigrationDiff", () => {
  it("rejects the main worktree", async () => {
    await expect(worktreeMigrationDiff(deps(new FakeAdapter({}, {})), "/repo")).rejects.toThrow(/not a linked worktree/);
  });

  it("rejects an unknown path (the renderer is never trusted)", async () => {
    await expect(worktreeMigrationDiff(deps(new FakeAdapter({}, {})), "/repo/elsewhere")).rejects.toThrow(/not a linked worktree/);
  });

  it("builds the diff: pending SQL from the worktree, behind SQL from main", async () => {
    const adapter = new FakeAdapter(
      { "/repo": ["m0", "m1"], "/repo/wt-feature": ["m1", "m2"] },
      { app_dev_wt_feature: ["m1"] },
      { "/repo/wt-feature\0m2": 'DROP TABLE "x";', "/repo\0m0": 'CREATE INDEX "i" ON "t" ("x");' }
    );

    const diff = await worktreeMigrationDiff(deps(adapter), "/repo/wt-feature");

    // applied [m1]; worktree disk [m1,m2] → pending [m2]; main disk [m0,m1] → behind [m0].
    expect(diff.migrations.map((m) => [m.migration, m.relation, m.counts.destructive])).toEqual([
      ["m2", "pending", 1],
      ["m0", "behind", 0],
    ]);

    expect(diff.counts).toEqual({ destructive: 1, total: 2, warn: 0 });
    // journalDirs propagation: [...(mainDir ? [mainDir] : []), target.path].
    expect(adapter.journalDirsByDb.app_dev_wt_feature).toEqual(["/repo", "/repo/wt-feature"]);
  });

  it("goes by the main branch while the primary checkout's files are another branch's", async () => {
    const adapter = new FakeAdapter({ "/repo": ["m1", "m2"], "/repo/wt-feature": ["m1", "m2"] }, { app_dev_wt_feature: ["m1", "m2"] });
    const getOriginMigrations = () => Promise.resolve({ mainBranch: { migrations: ["m1"], name: "main" }, migrations: null });
    const { migrations } = await worktreeMigrationDiff({ ...deps(adapter), getOriginMigrations }, "/repo/wt-feature");

    expect(migrations.map((m) => [m.migration, m.relation])).toEqual([["m2", "ahead"]]);
  });

  it("returns an empty diff for a detached-HEAD worktree", async () => {
    const worktrees: WorktreeInfo[] = [
      { path: "/repo", branch: "main", isMain: true, head: "aaa" },
      { path: "/repo/wt-detached", branch: null, isMain: false, head: "bbb" },
    ];

    const diff = await worktreeMigrationDiff(deps(new FakeAdapter({}, {}), worktrees), "/repo/wt-detached");

    expect(diff).toEqual({ counts: { destructive: 0, total: 0, warn: 0 }, migrations: [] });
  });

  it("returns an empty diff, and reads no database, for a worktree without one of its own", async () => {
    const worktrees = [
      ...WORKTREES,
      // Linked to the database whose name the branch of the first one derives.
      { branch: "renamed", head: "ccc", isMain: false, path: "/repo/wt-renamed", token: "wt_aaaaaaaaaaaa" },
    ];

    const held = serverWith({
      app_dev_wt_feature: { worktreeBranch: "renamed", worktreePath: "/repo/wt-renamed", worktreeToken: "wt_aaaaaaaaaaaa" },
    });

    for (const connector of [serverWith({}), held]) {
      const adapter = new FakeAdapter({ "/repo": ["m1"], "/repo/wt-feature": ["m1", "m2"] }, { app_dev_wt_feature: ["m1"] });
      const diff = await worktreeMigrationDiff({ ...deps(adapter, worktrees), connector }, "/repo/wt-feature");

      expect(diff).toEqual({ counts: { destructive: 0, total: 0, warn: 0 }, migrations: [] });
      expect(adapter.journalDirsByDb).toEqual({});
    }
  });

  it("returns an empty diff with the none adapter (applied history unknown)", async () => {
    const diff = await worktreeMigrationDiff(deps(new NoneAdapter()), "/repo/wt-feature");

    expect(diff.migrations).toEqual([]);
  });

  it("falls back to getMainWorktreeRoot when the worktree list has no main entry", async () => {
    const worktrees: WorktreeInfo[] = [{ path: "/repo/wt-feature", branch: "feature", isMain: false, head: "bbb" }];

    const adapter = new FakeAdapter(
      { "/repo": ["m0", "m1"], "/repo/wt-feature": ["m1"] },
      { app_dev_wt_feature: ["m1"] },
      { "/repo\0m0": 'DROP TABLE "x";' }
    );

    const diff = await worktreeMigrationDiff(deps(adapter, worktrees), "/repo/wt-feature");

    // No main in the list → mainDir comes from getMainWorktreeRoot ("/repo"); main disk [m0,m1] vs applied [m1] → behind [m0].
    expect(diff.migrations.map((m) => [m.migration, m.relation])).toEqual([["m0", "behind"]]);
  });

  it("treats a failed getMainWorktreeRoot as no main dir (no behind, no main SQL read)", async () => {
    const worktrees: WorktreeInfo[] = [{ path: "/repo/wt-feature", branch: "feature", isMain: false, head: "bbb" }];

    const adapter = new FakeAdapter(
      { "/repo/wt-feature": ["m1", "m2"] },
      { app_dev_wt_feature: ["m1"] },
      { "/repo/wt-feature\0m2": 'DROP TABLE "y";' }
    );

    const badDeps: MigrationDiffDeps = {
      adapter,
      connector: CONNECTOR,
      getMainWorktreeRoot: () => Promise.reject(new Error("no repo")),
      listWorktrees: () => Promise.resolve(worktrees),
      naming: NAMING,
    };

    const diff = await worktreeMigrationDiff(badDeps, "/repo/wt-feature");

    // mainDir null → main disk []; applied [m1] not on the (empty) main disk → ahead [m1]; worktree disk [m1,m2] → pending [m2].
    expect(diff.migrations.map((m) => [m.migration, m.relation])).toEqual([
      ["m1", "ahead"],
      ["m2", "pending"],
    ]);
  });
});
