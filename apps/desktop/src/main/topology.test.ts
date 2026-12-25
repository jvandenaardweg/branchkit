import type { MigrationAdapter, RefTreeReader } from "@branchkit/core/adapters/adapter";
import { NoneAdapter } from "@branchkit/core/adapters/none";
import { PRISMA_MIGRATION_DIR_PATTERN } from "@branchkit/core/adapters/prisma";
import { NO_RECORD } from "@branchkit/core/branch-id";
import type { PgConnector } from "@branchkit/core/pg-ports";
import type { NamingConfig } from "@branchkit/core/worktree-naming";
import type { WorktreeGitInfo, WorktreeInfo } from "@branchkit/node/git";
import type { CatalogDb } from "@branchkit/node/pg-client";
import { beforeEach, describe, expect, it } from "vitest";

import { clearMigrationScanCache } from "./migration-scan-cache";
import { buildTopology, type TopologyDeps } from "./topology";

const NAMING: NamingConfig = {
  baseDbName: "app_dev",
  snapshotDbName: "app_snap",
  devDbPrefix: "app_dev_wt_",
  backupInfix: "_bak_",
};

const NEVER_CONNECTOR: PgConnector = {
  withClient: () => Promise.reject(new Error("connector should not be used by the fake adapter")),
};

class FakeAdapter implements MigrationAdapter {
  readonly guardsPromote: boolean;
  readonly migrateCommand = null;
  readonly migrationsRelativePath = "prisma/migrations";
  /** Every db name whose applied history was queried — the poll must never touch backups. */
  readonly appliedQueries: string[] = [];
  /** journalDirs received per db name in the last listAppliedMigrations call — for propagation assertions. */
  readonly journalDirsByDb: Record<string, readonly string[] | undefined> = {};
  /** How many times a migration's SQL was actually read — used to assert the scan cache. */
  readCount = 0;
  private readonly onDisk: Record<string, string[]>;
  private readonly appliedByDb: Record<string, string[] | null>;
  /** Migration SQL keyed `${migrationsDir}\0${name}`. */
  private readonly sqlByKey: Record<string, string>;
  constructor(
    onDisk: Record<string, string[]>,
    appliedByDb: Record<string, string[] | null>,
    guardsPromote = true,
    sqlByKey: Record<string, string> = {}
  ) {
    this.onDisk = onDisk;
    this.appliedByDb = appliedByDb;
    this.guardsPromote = guardsPromote;
    this.sqlByKey = sqlByKey;
  }
  hasMigrationsSource(): Promise<boolean> {
    return Promise.resolve(true);
  }
  listOnDiskMigrations(dir: string): Promise<string[]> {
    return Promise.resolve(this.onDisk[dir] ?? []);
  }
  async listMigrationsOnRef(reader: RefTreeReader, repoDir: string, ref: string): Promise<string[]> {
    const names = await reader.listTreeDirectories(repoDir, ref, this.migrationsRelativePath);
    return names.filter((n) => PRISMA_MIGRATION_DIR_PATTERN.test(n)).sort();
  }
  migrationsDir(dir: string): string {
    return dir;
  }
  readMigrationSql(dir: string, name: string): Promise<string | null> {
    this.readCount += 1;
    return Promise.resolve(this.sqlByKey[`${dir}\0${name}`] ?? null);
  }
  listAppliedMigrations(_c: PgConnector, db: string, journalDirs?: readonly string[]): Promise<string[] | null> {
    this.appliedQueries.push(db);
    this.journalDirsByDb[db] = journalDirs;
    return Promise.resolve(db in this.appliedByDb ? this.appliedByDb[db] : null);
  }
}

const GIT_INFO: WorktreeGitInfo = {
  ahead: 1,
  behind: 0,
  dirtyCount: 2,
  lastCommitAt: 1_700_000_000,
  lastCommitSubject: "wip",
};

function deps(
  overrides: Partial<TopologyDeps> & { adapter: MigrationAdapter; databases: CatalogDb[]; worktrees: WorktreeInfo[]; throwOnList?: boolean }
): TopologyDeps {
  const { adapter, databases, worktrees, throwOnList, ...rest } = overrides;
  return {
    naming: NAMING,
    adapter,
    connector: NEVER_CONNECTOR,
    listDatabases: () =>
      throwOnList
        ? Promise.reject(new Error("Could not connect to Postgres at localhost:5432 — is the database running?"))
        : Promise.resolve(databases),
    leftOver: () => Promise.resolve(new Map()),
    listWorktrees: () => Promise.resolve(worktrees),
    listLocalBranches: () => Promise.resolve(undefined),
    seenFromClone: (dbs) => Promise.resolve(dbs.map((db) => ({ ...db, branchDeleted: false, usedElsewhere: false }))),
    getDefaultBranchRef: () => Promise.resolve(null),
    getLastFetchAt: () => Promise.resolve(null),
    getWorktreeGitInfo: () => Promise.resolve(GIT_INFO),
    connectionStringForDb: (db) => `postgres://u:p@localhost:5432/${db}`,
    listTreeDirectories: () => Promise.resolve([]),
    readTreeFile: () => Promise.resolve(null),
    ...rest,
  };
}

const GONE: TopologyDeps["leftOver"] = () => Promise.resolve(new Map([["app_dev_wt_gone", null]]));

const WORKTREES: WorktreeInfo[] = [
  { path: "/repo", branch: "main", isMain: true, head: "aaa" },
  { path: "/repo/wt-feature", branch: "feature", isMain: false, head: "bbb" },
];

// The scan cache is process-global; reset it so cross-build cache assertions are isolated.
beforeEach(() => {
  clearMigrationScanCache();
});

/** The record of a branch database. */
const MADE = JSON.stringify({ clonedFrom: "app_snap" });

describe("buildTopology", () => {
  it("follows a worktree's link to its database after a branch rename, and orphans a dead link", async () => {
    const row = (name: string, comment: Record<string, string> | null): CatalogDb => ({
      actualCollversion: null,
      comment: comment ? JSON.stringify(comment) : null,
      connections: 0,
      name,
      recordedCollversion: null,
      sizeBytes: 1,
    });
    const databases: CatalogDb[] = [
      row("app_dev", null),
      row("app_snap", null),
      row("app_dev_wt_jordy_abc", {
        clonedFrom: "app_snap",
        worktreeBranch: "jordy/abc",
        worktreePath: "/repo/wt-a",
        worktreeToken: "wt_aaaaaaaaaaaa",
      }),
      row("app_dev_wt_gone", { clonedFrom: "app_snap", worktreeToken: "wt_deaddeaddead" }),
    ];
    const worktrees = [
      { branch: "main", head: "aaa", isMain: true, path: "/repo", token: null },
      { branch: "jordy/eng-42", head: "bbb", isMain: false, path: "/repo/wt-a", token: "wt_aaaaaaaaaaaa" },
    ];

    const graph = await buildTopology(deps({ adapter: new FakeAdapter({}, {}), databases, leftOver: GONE, worktrees }));

    expect(graph.worktrees.map((wt) => [wt.branch, wt.dbName, wt.dbExists])).toEqual([["jordy/eng-42", "app_dev_wt_jordy_abc", true]]);
    expect(graph.orphans.map((o) => o.name)).toEqual(["app_dev_wt_gone"]);
  });

  it("gives a worktree no database when its derived name is another live worktree's (slug collision)", async () => {
    const row = (name: string, comment: Record<string, string> | null): CatalogDb => ({
      actualCollversion: null,
      comment: comment ? JSON.stringify(comment) : null,
      connections: 0,
      name,
      recordedCollversion: null,
      sizeBytes: 1,
    });
    const databases = [
      row("app_dev", null),
      row("app_snap", null),
      row("app_dev_wt_feat_x", { clonedFrom: "app_snap", worktreeBranch: "feat/x", worktreeToken: "wt_aaaaaaaaaaaa" }),
    ];
    const worktrees = [
      { branch: "feat/x", head: "a", isMain: false, path: "/repo/a", token: "wt_aaaaaaaaaaaa" },
      { branch: "feat-x", head: "b", isMain: false, path: "/repo/b", token: "wt_bbbbbbbbbbbb" },
    ];

    const graph = await buildTopology(
      deps({
        adapter: new FakeAdapter({}, {}),
        databases,
        listLocalBranches: () =>
          Promise.resolve(
            new Map([
              ["feat/x", NO_RECORD],
              ["feat-x", NO_RECORD],
            ])
          ),
        worktrees,
      })
    );

    expect(graph.worktrees.map((wt) => [wt.path, wt.dbName])).toEqual([
      ["/repo/a", "app_dev_wt_feat_x"],
      ["/repo/b", ""],
    ]);
  });

  it("assembles base, snapshot, backups, and worktree nodes when reachable", async () => {
    const databases: CatalogDb[] = [
      {
        name: "app_dev",
        sizeBytes: 1024,
        comment: JSON.stringify({ snapshotAt: "2026-06-01T00:00:00Z" }),
        connections: 1,
        recordedCollversion: null,
        actualCollversion: null,
      },
      { name: "app_snap", sizeBytes: 512, comment: null, connections: 0, recordedCollversion: null, actualCollversion: null },
      {
        name: "app_dev_wt_feature",
        sizeBytes: 2048,
        comment: JSON.stringify({ clonedFrom: "app_snap" }),
        connections: 0,
        recordedCollversion: null,
        actualCollversion: null,
      },
      {
        name: "app_dev_bak_20260101000000",
        sizeBytes: 4096,
        comment: null,
        connections: 0,
        recordedCollversion: null,
        actualCollversion: null,
      },
    ];
    const adapter = new FakeAdapter(
      { "/repo": ["m1"], "/repo/wt-feature": ["m1"] },
      { app_dev: ["m1"], app_snap: ["m1"], app_dev_wt_feature: ["m1"] }
    );

    const graph = await buildTopology(deps({ adapter, databases, worktrees: WORKTREES }));

    expect(graph.reachable).toBe(true);
    expect(graph.base?.name).toBe("app_dev");
    expect(graph.snapshot?.name).toBe("app_snap");
    expect(graph.snapshot?.drift).toEqual({ ahead: 0, behind: 0 });
    expect(graph.backups).toHaveLength(1);
    expect(graph.backups[0].createdAt).toBe("2026-01-01T00:00:00.000Z");
    expect(graph.worktrees).toHaveLength(1);

    const node = graph.worktrees[0];
    expect(node.branch).toBe("feature");
    expect(node.dbName).toBe("app_dev_wt_feature");
    expect(node.dbExists).toBe(true);
    expect(node.connectionString).toBe("postgres://u:p@localhost:5432/app_dev_wt_feature");
    expect(node.migrations.promotable).toBe(true);
    expect(node.migrations.guarded).toBe(true);
    expect(node.ahead).toBe(1);
    expect(node.dirtyCount).toBe(2);
    // journalDirs propagation: base/snapshot get [main.path], the worktree gets [wt.path, main.path].
    expect(adapter.journalDirsByDb.app_dev).toEqual(["/repo"]);
    expect(adapter.journalDirsByDb.app_snap).toEqual(["/repo"]);
    expect(adapter.journalDirsByDb.app_dev_wt_feature).toEqual(["/repo/wt-feature", "/repo"]);
  });

  it("reports a worktree ahead of main as not promotable", async () => {
    const databases: CatalogDb[] = [
      { name: "app_dev", sizeBytes: 1, comment: null, connections: 0, recordedCollversion: null, actualCollversion: null },
      { name: "app_snap", sizeBytes: 1, comment: null, connections: 0, recordedCollversion: null, actualCollversion: null },
      { name: "app_dev_wt_feature", sizeBytes: 1, comment: MADE, connections: 0, recordedCollversion: null, actualCollversion: null },
    ];
    const adapter = new FakeAdapter({ "/repo": ["m1"], "/repo/wt-feature": ["m1", "m2"] }, { app_dev_wt_feature: ["m1", "m2"] });

    const graph = await buildTopology(deps({ adapter, databases, worktrees: WORKTREES }));
    expect(graph.worktrees[0].migrations.state).toBe("ahead");
    expect(graph.worktrees[0].migrations.promotable).toBe(false);
  });

  it("degrades gracefully when Postgres is unreachable but still lists worktrees", async () => {
    const adapter = new FakeAdapter({ "/repo": [], "/repo/wt-feature": [] }, {});
    const graph = await buildTopology(deps({ adapter, databases: [], worktrees: WORKTREES, throwOnList: true }));

    expect(graph.reachable).toBe(false);
    expect(graph.error).toMatch(/Could not connect to Postgres/);
    expect(graph.base).toBeNull();
    expect(graph.snapshot).toBeNull();
    // Worktrees still surface (from git) so the repo structure is visible.
    expect(graph.worktrees).toHaveLength(1);
    expect(graph.worktrees[0].dbExists).toBe(false);
    expect(graph.worktrees[0].migrations.state).toBe("unknown");
  });

  it("starts listDatabases and listWorktrees in parallel (stage 1 has no serial dependency)", async () => {
    const calls: string[] = [];
    let releaseDbs: (value: CatalogDb[]) => void = () => {};
    let releaseWts: (value: WorktreeInfo[]) => void = () => {};
    const adapter = new FakeAdapter({}, {});
    const promise = buildTopology(
      deps({
        adapter,
        databases: [],
        worktrees: [],
        listDatabases: () => {
          calls.push("databases");
          return new Promise<CatalogDb[]>((resolve) => {
            releaseDbs = resolve;
          });
        },
        listWorktrees: () => {
          calls.push("worktrees");
          return new Promise<WorktreeInfo[]>((resolve) => {
            releaseWts = resolve;
          });
        },
      })
    );
    await new Promise((resolve) => setImmediate(resolve));
    // Both were invoked before either resolved — a serial await would show only one.
    expect(calls).toEqual(["databases", "worktrees"]);
    releaseDbs([]);
    releaseWts([]);
    await expect(promise).resolves.toMatchObject({ reachable: true });
  });

  it("surfaces databases that are left over as orphans", async () => {
    const databases: CatalogDb[] = [
      { name: "app_dev", sizeBytes: 1, comment: null, connections: 0, recordedCollversion: null, actualCollversion: null },
      { name: "app_snap", sizeBytes: 1, comment: null, connections: 0, recordedCollversion: null, actualCollversion: null },
      { name: "app_dev_wt_feature", sizeBytes: 1, comment: MADE, connections: 0, recordedCollversion: null, actualCollversion: null },
      {
        name: "app_dev_wt_gone",
        sizeBytes: 2048,
        comment: JSON.stringify({ clonedFrom: "app_snap" }),
        connections: 3,
        recordedCollversion: null,
        actualCollversion: null,
      },
      {
        name: "app_dev_bak_20260101000000",
        sizeBytes: 1,
        comment: null,
        connections: 0,
        recordedCollversion: null,
        actualCollversion: null,
      },
    ];
    const adapter = new FakeAdapter({}, {});

    const graph = await buildTopology(deps({ adapter, databases, leftOver: GONE, worktrees: WORKTREES }));

    expect(graph.orphans).toHaveLength(1);
    expect(graph.orphans[0]).toEqual({
      connectionString: "postgres://u:p@localhost:5432/app_dev_wt_gone",
      connections: 3,
      meta: { clonedFrom: "app_snap" },
      name: "app_dev_wt_gone",
      sizeLabel: "2.0 KB",
    });
  });

  it("lists a database that may still be in use apart, and none that a worktree here has or git can't judge", async () => {
    const row = (name: string): CatalogDb => ({
      actualCollversion: null,
      comment: MADE,
      connections: 0,
      name,
      recordedCollversion: null,
      sizeBytes: 1,
    });
    const databases = ["app_dev", "app_dev_wt_feature", "app_dev_wt_gone", "app_dev_wt_theirs"].map(row);
    const graphFor = (leftOver: TopologyDeps["leftOver"]) =>
      buildTopology(deps({ adapter: new FakeAdapter({}, {}), databases, leftOver, worktrees: WORKTREES }));

    const graph = await graphFor(() =>
      Promise.resolve(
        new Map([
          ["app_dev_wt_feature", null],
          ["app_dev_wt_gone", null],
          ["app_dev_wt_theirs", { message: "made for a worktree of another clone: /x", reason: "clone" as const }],
        ])
      )
    );
    expect(graph.orphans.map((o) => o.name)).toEqual(["app_dev_wt_gone"]);
    expect(graph.unclaimed.map((o) => [o.name, o.doubt])).toEqual([["app_dev_wt_theirs", "made for a worktree of another clone: /x"]]);

    const unknown = await graphFor((dbs) =>
      Promise.resolve(new Map(dbs.map((db) => [db.name, { message: "git failed", reason: "unknown" as const }])))
    );
    expect([unknown.orphans, unknown.unclaimed]).toEqual([[], []]);
  });

  it("does not ask git about the databases while each has a worktree", async () => {
    const databases: CatalogDb[] = [
      { name: "app_dev_wt_feature", sizeBytes: 1, comment: MADE, connections: 0, recordedCollversion: null, actualCollversion: null },
    ];
    const leftOver = (): never => {
      throw new Error("asked");
    };
    const graph = await buildTopology(deps({ adapter: new FakeAdapter({}, {}), databases, leftOver, worktrees: WORKTREES }));

    expect(graph.orphans).toEqual([]);
  });

  it("reports no orphans when Postgres is unreachable", async () => {
    const adapter = new FakeAdapter({}, {});
    const graph = await buildTopology(deps({ adapter, databases: [], worktrees: WORKTREES, throwOnList: true }));

    expect(graph.orphans).toEqual([]);
  });

  it("never queries a backup's migration history from the poll (behind-main is on-demand only)", async () => {
    const databases: CatalogDb[] = [
      { name: "app_dev", sizeBytes: 1, comment: null, connections: 0, recordedCollversion: null, actualCollversion: null },
      {
        name: "app_dev_bak_20260101000000",
        sizeBytes: 1,
        comment: null,
        connections: 0,
        recordedCollversion: null,
        actualCollversion: null,
      },
    ];
    const adapter = new FakeAdapter({ "/repo": ["m1", "m2"] }, { app_dev: ["m1", "m2"], app_dev_bak_20260101000000: ["m1"] });

    const graph = await buildTopology(deps({ adapter, databases, worktrees: WORKTREES }));

    expect(graph.backups.map((b) => b.name)).toEqual(["app_dev_bak_20260101000000"]);
    // Backups accumulate without bound; one lookup per backup per tick is the regression this guards against.
    expect(adapter.appliedQueries).not.toContain("app_dev_bak_20260101000000");
  });

  it("disables drift + promote guard with the none adapter", async () => {
    const databases: CatalogDb[] = [
      { name: "app_dev", sizeBytes: 1, comment: null, connections: 0, recordedCollversion: null, actualCollversion: null },
      { name: "app_snap", sizeBytes: 1, comment: null, connections: 0, recordedCollversion: null, actualCollversion: null },
      { name: "app_dev_wt_feature", sizeBytes: 1, comment: MADE, connections: 0, recordedCollversion: null, actualCollversion: null },
    ];
    const graph = await buildTopology(deps({ adapter: new NoneAdapter(), databases, worktrees: WORKTREES }));

    expect(graph.snapshot?.drift).toBeNull();
    expect(graph.worktrees[0].migrations.guarded).toBe(false);
    expect(graph.baseMigrationStatus).toBeNull();
  });

  it("computes baseMigrationStatus: pending = default-branch migrations not applied in base", async () => {
    const databases: CatalogDb[] = [
      { name: "app_dev", sizeBytes: 1, comment: null, connections: 0, recordedCollversion: null, actualCollversion: null },
      { name: "app_snap", sizeBytes: 1, comment: null, connections: 0, recordedCollversion: null, actualCollversion: null },
    ];
    // Migration names must match PRISMA_MIGRATION_DIR_PATTERN (leading 14-digit timestamp);
    // migrateCommand set so canMigrate is true. baseRef "origin/main" → default branch "main" → /repo worktree.
    const adapter = Object.assign(
      new FakeAdapter({ "/repo": [] }, { app_dev: ["20260101000000_init"], app_snap: ["20260101000000_init"] }),
      { migrateCommand: "npx prisma migrate deploy" }
    );

    const graph = await buildTopology(
      deps({
        adapter,
        databases,
        worktrees: WORKTREES,
        getDefaultBranchRef: () => Promise.resolve("origin/main"),
        listTreeDirectories: () => Promise.resolve(["20260101000000_init", "20260630000000_feature"]),
      })
    );

    expect(graph.baseMigrationStatus).toEqual({
      canMigrate: true,
      defaultBranchWorktreePath: "/repo",
      pending: ["20260630000000_feature"],
    });
  });

  it("reports canMigrate=false in baseMigrationStatus when the adapter has no migrate command", async () => {
    const databases: CatalogDb[] = [
      { name: "app_dev", sizeBytes: 1, comment: null, connections: 0, recordedCollversion: null, actualCollversion: null },
      { name: "app_snap", sizeBytes: 1, comment: null, connections: 0, recordedCollversion: null, actualCollversion: null },
    ];
    const adapter = new FakeAdapter({ "/repo": [] }, { app_dev: [], app_snap: [] });

    const graph = await buildTopology(
      deps({
        adapter,
        databases,
        worktrees: WORKTREES,
        getDefaultBranchRef: () => Promise.resolve("origin/main"),
        listTreeDirectories: () => Promise.resolve(["20260101000000_init"]),
      })
    );

    expect(graph.baseMigrationStatus?.canMigrate).toBe(false);
    expect(graph.baseMigrationStatus?.pending).toEqual(["20260101000000_init"]);
    expect(graph.baseMigrationStatus?.defaultBranchWorktreePath).toBe("/repo");
  });

  it("computes mainCheckoutStatus: drift of the main checkout vs origin's default branch", async () => {
    const databases: CatalogDb[] = [
      { name: "app_dev", sizeBytes: 1, comment: null, connections: 0, recordedCollversion: null, actualCollversion: null },
      { name: "app_dev_wt_feature", sizeBytes: 1, comment: MADE, connections: 0, recordedCollversion: null, actualCollversion: null },
    ];
    // Origin has a migration the main checkout's disk lacks (stale checkout) and the
    // checkout has one origin lacks (unpushed).
    const adapter = new FakeAdapter(
      { "/repo": ["20260101000000_init", "20260701000000_local"], "/repo/wt-feature": ["20260101000000_init"] },
      { app_dev: ["20260101000000_init"], app_dev_wt_feature: ["20260101000000_init"] }
    );

    const graph = await buildTopology(
      deps({
        adapter,
        databases,
        worktrees: WORKTREES,
        getDefaultBranchRef: () => Promise.resolve("origin/main"),
        getLastFetchAt: () => Promise.resolve(1_752_800_000_000),
        listTreeDirectories: () => Promise.resolve(["20260101000000_init", "20260615000000_m3"]),
      })
    );

    expect(graph.mainCheckoutStatus).toEqual({
      defaultBranch: "origin/main",
      drift: { localOnly: ["20260701000000_local"], originOnly: ["20260615000000_m3"] },
      lastFetchedAt: 1_752_800_000_000,
    });
    // The same origin list reclassifies the worktree: origin's m3 is missing everywhere locally.
    expect(graph.worktrees[0].migrations.behindOrigin).toEqual(["20260615000000_m3"]);
    expect(graph.worktrees[0].migrations.promotable).toBe(false);
  });

  it("leaves mainCheckoutStatus null and worktrees origin-unaware when origin/HEAD is unresolvable", async () => {
    const databases: CatalogDb[] = [
      { name: "app_dev_wt_feature", sizeBytes: 1, comment: MADE, connections: 0, recordedCollversion: null, actualCollversion: null },
    ];
    const adapter = new FakeAdapter(
      { "/repo": ["20260101000000_init"], "/repo/wt-feature": ["20260101000000_init"] },
      { app_dev_wt_feature: ["20260101000000_init"] }
    );

    // Default deps resolve no baseRef; listTreeDirectories would even return names,
    // but without a ref they must never count as origin state.
    const graph = await buildTopology(
      deps({ adapter, databases, worktrees: WORKTREES, listTreeDirectories: () => Promise.resolve(["20260615000000_m3"]) })
    );

    expect(graph.mainCheckoutStatus).toBeNull();
    expect(graph.worktrees[0].migrations.behindOrigin).toEqual([]);
    expect(graph.worktrees[0].migrations.promotable).toBe(true);
  });

  it("marks a worktree's ahead migrations as merged upstream when origin already has them", async () => {
    const databases: CatalogDb[] = [
      { name: "app_dev_wt_feature", sizeBytes: 1, comment: MADE, connections: 0, recordedCollversion: null, actualCollversion: null },
    ];
    const adapter = new FakeAdapter(
      { "/repo": ["20260101000000_init"], "/repo/wt-feature": ["20260101000000_init", "20260630000000_feature"] },
      { app_dev_wt_feature: ["20260101000000_init", "20260630000000_feature"] }
    );

    const graph = await buildTopology(
      deps({
        adapter,
        databases,
        worktrees: WORKTREES,
        getDefaultBranchRef: () => Promise.resolve("origin/main"),
        listTreeDirectories: () => Promise.resolve(["20260101000000_init", "20260630000000_feature"]),
      })
    );

    expect(graph.worktrees[0].migrations.state).toBe("ahead");
    expect(graph.worktrees[0].migrations.aheadMergedUpstream).toEqual(["20260630000000_feature"]);
  });

  it("reports base rows written since the snapshot on the snapshot node only", async () => {
    const snapshotAt = "2026-06-01T00:00:00Z";
    const databases: CatalogDb[] = [
      { name: "app_dev", sizeBytes: 1, comment: null, connections: 1, recordedCollversion: null, actualCollversion: null, writes: "150" },
      {
        name: "app_snap",
        sizeBytes: 1,
        comment: JSON.stringify({ baseWrites: "100", snapshotAt }),
        connections: 0,
        recordedCollversion: null,
        actualCollversion: null,
        writes: "0",
      },
    ];
    const graph = await buildTopology(deps({ adapter: new NoneAdapter(), databases, worktrees: WORKTREES }));

    expect(graph.snapshot?.dataFreshness).toEqual({ changedRows: 50, snapshotAt, state: "stale" });
    expect(graph.base?.dataFreshness).toBeNull();
  });

  it("flags a collation version mismatch on base and snapshot when recorded and actual differ", async () => {
    const databases: CatalogDb[] = [
      { name: "app_dev", sizeBytes: 1, comment: null, connections: 0, recordedCollversion: "2.36", actualCollversion: "2.41" },
      { name: "app_snap", sizeBytes: 1, comment: null, connections: 0, recordedCollversion: "2.36", actualCollversion: "2.41" },
    ];
    const graph = await buildTopology(deps({ adapter: new NoneAdapter(), databases, worktrees: WORKTREES }));

    expect(graph.base?.collationMismatch).toEqual({ recorded: "2.36", actual: "2.41" });
    expect(graph.snapshot?.collationMismatch).toEqual({ recorded: "2.36", actual: "2.41" });
  });

  it("reports no collation mismatch when versions match or are unknown (PG < 15)", async () => {
    const databases: CatalogDb[] = [
      { name: "app_dev", sizeBytes: 1, comment: null, connections: 0, recordedCollversion: "2.41", actualCollversion: "2.41" },
      { name: "app_snap", sizeBytes: 1, comment: null, connections: 0, recordedCollversion: null, actualCollversion: null },
    ];
    const graph = await buildTopology(deps({ adapter: new NoneAdapter(), databases, worktrees: WORKTREES }));

    expect(graph.base?.collationMismatch).toBeNull();
    expect(graph.snapshot?.collationMismatch).toBeNull();
  });
});

describe("buildTopology migrationDiffCounts", () => {
  const DBS: CatalogDb[] = [
    { name: "app_dev", sizeBytes: 1, comment: null, connections: 0, recordedCollversion: null, actualCollversion: null },
    { name: "app_snap", sizeBytes: 1, comment: null, connections: 0, recordedCollversion: null, actualCollversion: null },
    { name: "app_dev_wt_feature", sizeBytes: 1, comment: MADE, connections: 0, recordedCollversion: null, actualCollversion: null },
  ];

  it("populates counts from the worktree's pending migration SQL", async () => {
    const adapter = new FakeAdapter({ "/repo": ["m1"], "/repo/wt-feature": ["m1", "m2"] }, { app_dev_wt_feature: ["m1"] }, true, {
      "/repo/wt-feature\0m2": 'DROP TABLE "x";',
    });
    const graph = await buildTopology(deps({ adapter, databases: DBS, worktrees: WORKTREES }));
    expect(graph.worktrees[0].migrations.state).toBe("pending");
    expect(graph.worktrees[0].migrationDiffCounts).toEqual({ destructive: 1, total: 1, warn: 0 });
  });

  it("is null with the none adapter (no SQL to inspect)", async () => {
    const graph = await buildTopology(deps({ adapter: new NoneAdapter(), databases: DBS, worktrees: WORKTREES }));
    expect(graph.worktrees[0].migrationDiffCounts).toBeNull();
  });

  it("reports zero counts and reads nothing for an in-sync worktree", async () => {
    const adapter = new FakeAdapter({ "/repo": ["m1"], "/repo/wt-feature": ["m1"] }, { app_dev_wt_feature: ["m1"] });
    const graph = await buildTopology(deps({ adapter, databases: DBS, worktrees: WORKTREES }));
    expect(graph.worktrees[0].migrations.state).toBe("in_sync");
    expect(graph.worktrees[0].migrationDiffCounts).toEqual({ destructive: 0, total: 0, warn: 0 });
    expect(adapter.readCount).toBe(0);
  });

  it("caches a migration scan across builds (reads its SQL once)", async () => {
    const adapter = new FakeAdapter({ "/repo": ["m1"], "/repo/wt-feature": ["m1", "m2"] }, { app_dev_wt_feature: ["m1"] }, true, {
      "/repo/wt-feature\0m2": 'DROP INDEX "i";',
    });
    await buildTopology(deps({ adapter, databases: DBS, worktrees: WORKTREES }));
    await buildTopology(deps({ adapter, databases: DBS, worktrees: WORKTREES }));
    expect(adapter.readCount).toBe(1);
  });

  it("is null when the guarding adapter cannot resolve a migrations dir", async () => {
    // A guarding adapter whose migrationsDir returns null (e.g. the worktree has no
    // migrations folder) short-circuits diff counting even though state is known.
    const nullDirAdapter: MigrationAdapter = {
      guardsPromote: true,
      migrateCommand: null,
      migrationsRelativePath: null,
      listOnDiskMigrations: () => Promise.resolve(["m1"]),
      hasMigrationsSource: () => Promise.resolve(true),
      listMigrationsOnRef: () => Promise.resolve([]),
      migrationsDir: () => null,
      readMigrationSql: () => Promise.resolve(null),
      listAppliedMigrations: (_c, db) => Promise.resolve(db === "app_dev_wt_feature" ? ["m1"] : null),
    };
    const graph = await buildTopology(deps({ adapter: nullDirAdapter, databases: DBS, worktrees: WORKTREES }));
    expect(graph.worktrees[0].migrations.state).toBe("in_sync");
    expect(graph.worktrees[0].migrationDiffCounts).toBeNull();
  });

  it("counts a behind migration from main's dir (not the worktree's)", async () => {
    // main has m2 on disk, the worktree neither applied nor committed it → behind; its
    // SQL is read from main's migrations dir, exercising the behind branch of the scan.
    const adapter = new FakeAdapter({ "/repo": ["m1", "m2"], "/repo/wt-feature": ["m1"] }, { app_dev_wt_feature: ["m1"] }, true, {
      "/repo\0m2": 'DROP TABLE "x";',
    });
    const graph = await buildTopology(deps({ adapter, databases: DBS, worktrees: WORKTREES }));
    expect(graph.worktrees[0].migrations.state).toBe("behind");
    expect(graph.worktrees[0].migrationDiffCounts).toEqual({ destructive: 1, total: 1, warn: 0 });
  });
});

describe("buildTopology edge branches", () => {
  it("degrades to no worktrees when git's worktree list rejects", async () => {
    const databases: CatalogDb[] = [
      { name: "app_dev", sizeBytes: 1, comment: null, connections: 0, recordedCollversion: null, actualCollversion: null },
      { name: "app_snap", sizeBytes: 1, comment: null, connections: 0, recordedCollversion: null, actualCollversion: null },
    ];
    const graph = await buildTopology(
      deps({
        adapter: new FakeAdapter({}, {}),
        databases,
        worktrees: [],
        listWorktrees: () => Promise.reject(new Error("git failed")),
      })
    );
    // Postgres is still reachable, so base/snapshot surface; git degradation only empties worktrees.
    expect(graph.reachable).toBe(true);
    expect(graph.base?.name).toBe("app_dev");
    expect(graph.worktrees).toEqual([]);
  });

  it("sorts multiple backups newest-first", async () => {
    const databases: CatalogDb[] = [
      { name: "app_dev", sizeBytes: 1, comment: null, connections: 0, recordedCollversion: null, actualCollversion: null },
      {
        name: "app_dev_bak_20260101000000",
        sizeBytes: 1,
        comment: null,
        connections: 0,
        recordedCollversion: null,
        actualCollversion: null,
      },
      {
        name: "app_dev_bak_20260301000000",
        sizeBytes: 1,
        comment: null,
        connections: 0,
        recordedCollversion: null,
        actualCollversion: null,
      },
      {
        name: "app_dev_bak_20260201000000",
        sizeBytes: 1,
        comment: null,
        connections: 0,
        recordedCollversion: null,
        actualCollversion: null,
      },
    ];
    const graph = await buildTopology(deps({ adapter: new FakeAdapter({}, {}), databases, worktrees: WORKTREES }));
    expect(graph.backups.map((b) => b.name)).toEqual([
      "app_dev_bak_20260301000000",
      "app_dev_bak_20260201000000",
      "app_dev_bak_20260101000000",
    ]);
  });

  it("uses the raw message fallback when Postgres rejects with a non-Error value", async () => {
    const graph = await buildTopology(
      deps({
        adapter: new FakeAdapter({}, {}),
        databases: [],
        worktrees: WORKTREES,
        // oxlint-disable-next-line prefer-promise-reject-errors -- the non-Error rejection IS the case under test
        listDatabases: () => Promise.reject("kaboom"),
      })
    );
    expect(graph.reachable).toBe(false);
    expect(graph.error).toBe("Postgres is unreachable");
  });

  it("diffs a worktree even when the repo has no main worktree (mainDir null)", async () => {
    // No main worktree → mainDir resolves to null, so the behind-scan dir is skipped and
    // every applied migration is 'ahead' (nothing on main to compare against).
    const databases: CatalogDb[] = [
      { name: "app_dev_wt_feature", sizeBytes: 1, comment: MADE, connections: 0, recordedCollversion: null, actualCollversion: null },
    ];
    const worktrees: WorktreeInfo[] = [{ path: "/repo/wt-feature", branch: "feature", isMain: false, head: "bbb" }];
    const adapter = new FakeAdapter({ "/repo/wt-feature": ["m1"] }, { app_dev_wt_feature: ["m1"] }, true, {
      "/repo/wt-feature\0m1": 'DROP TABLE "y";',
    });
    const graph = await buildTopology(deps({ adapter, databases, worktrees }));
    expect(graph.worktrees[0].migrations.state).toBe("ahead");
    expect(graph.worktrees[0].migrationDiffCounts).toEqual({ destructive: 1, total: 1, warn: 0 });
  });

  it("lists the other colliding branches on each slug-collision worktree", async () => {
    // `feature/foo` and `feature-foo` both slugify to `feature_foo` → one dev DB, two branches.
    const databases: CatalogDb[] = [
      { name: "app_dev_wt_feature_foo", sizeBytes: 1, comment: null, connections: 0, recordedCollversion: null, actualCollversion: null },
    ];
    const worktrees: WorktreeInfo[] = [
      { path: "/repo", branch: "main", isMain: true, head: "aaa" },
      { path: "/repo/wt-a", branch: "feature/foo", isMain: false, head: "bbb" },
      { path: "/repo/wt-b", branch: "feature-foo", isMain: false, head: "ccc" },
    ];
    const graph = await buildTopology(deps({ adapter: new FakeAdapter({}, {}), databases, worktrees }));
    const byBranch = new Map(graph.worktrees.map((w) => [w.branch, w.slugCollisionBranches]));
    expect(byBranch.get("feature/foo")).toEqual(["feature-foo"]);
    expect(byBranch.get("feature-foo")).toEqual(["feature/foo"]);
  });
});

it("gives a worktree no database that another clone of the repo still uses", async () => {
  const row = (name: string): CatalogDb => ({
    actualCollversion: null,
    comment: MADE,
    connections: 0,
    name,
    recordedCollversion: null,
    sizeBytes: 1,
  });
  const graph = await buildTopology(
    deps({
      adapter: new FakeAdapter({}, {}),
      databases: ["app_dev", "app_snap", "app_dev_wt_feature"].map(row),
      seenFromClone: (dbs) => Promise.resolve(dbs.map((db) => ({ ...db, branchDeleted: false, usedElsewhere: true }))),
      worktrees: WORKTREES,
    })
  );
  expect(graph.worktrees.map((wt) => wt.dbExists)).toEqual([false]);
});

describe("while the primary checkout is on a branch with a database of its own", () => {
  const row = (name: string, comment: Record<string, string> | null = null): CatalogDb => ({
    actualCollversion: null,
    comment: comment && JSON.stringify(comment),
    connections: 0,
    name,
    recordedCollversion: null,
    sizeBytes: 1,
  });
  const databases = [row("app_dev"), row("app_snap"), row("app_dev_wt_feature", { clonedFrom: "app_snap" })];
  // Its files are that branch's: they have m2, which is not on the main branch.
  const adapter = new FakeAdapter({ "/repo": ["m1", "m2"], "/repo/wt-feature": ["m1", "m2"] }, { app_dev_wt_feature: ["m1", "m2"] });
  const statesOf = async (token: string | null, asked: string[] = []): Promise<string[]> => {
    const worktrees = WORKTREES.map((wt) => ({ ...wt, token: wt.isMain ? token : null }));
    const getMainBranch = (path: string) => {
      asked.push(path);
      return Promise.resolve({ migrations: ["m1"], name: "main" });
    };
    return (await buildTopology(deps({ adapter, databases, getMainBranch, worktrees }))).worktrees.map((wt) => wt.migrations.state);
  };

  it("goes by the main branch, as the promote guard does", async () => {
    expect(await statesOf("br_a")).toEqual(["ahead"]);
  });

  it("goes by the checkout's files otherwise, without asking git", async () => {
    const asked: string[] = [];
    expect(await statesOf(null, asked)).toEqual(["in_sync"]);
    expect(asked).toEqual([]);
  });
});
