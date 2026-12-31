/** Test-only: the main process, for a renderer in a browser. One project in which every kind of database and every state is there. */
import type { Api, CliInstallStatus, IntegrationsStatus } from "@shared/api";
import type { BaseLikeNode, DataDiff, MigrationDiff, MigrationStatus, ProjectSummary, TopologyGraph, WorktreeNode } from "@shared/domain";
import { DEFAULT_PROVISIONING } from "@shared/domain";

const AT = "2026-12-01T10:00:00.000Z";
const url = (name: string): string => `postgres://me@localhost:5432/${name}`;

const PROJECT: ProjectSummary = {
  autoFetchIntervalMinutes: 0,
  hasConnection: true,
  id: "shop",
  injection: { autoDetect: false, format: "dotenv", key: "DATABASE_URL", mode: "file", targetFile: ".env" },
  migration: { migrateStrategy: "migrate-dev", migrationsPath: "prisma/migrations", type: "prisma" },
  name: "Shop",
  naming: { backupInfix: "_bak_", baseDbName: "shop_dev", devDbPrefix: "shop_dev_", snapshotDbName: "shop_snapshot" },
  provisioning: DEFAULT_PROVISIONING,
  repoDir: "/code/shop",
};

const migrations = (state: MigrationStatus["state"], more: Partial<MigrationStatus> = {}): MigrationStatus => ({
  ahead: [],
  aheadMergedUpstream: [],
  behind: [],
  behindOrigin: [],
  guarded: true,
  pending: [],
  promotable: state === "in_sync",
  state,
  ...more,
});

function worktree(branch: string | null, more: Partial<WorktreeNode> = {}): WorktreeNode {
  const dbName = `shop_dev_${(branch ?? "detached").replaceAll("-", "_")}`;

  return {
    ahead: 1,
    behind: 2,
    branch,
    connectionString: url(dbName),
    connections: 0,
    dbExists: true,
    dbName,
    dirtyCount: 0,
    isCurrent: false,
    lastCommitAt: 1_796_000_000,
    lastCommitSubject: "Add a sale",
    meta: { clonedAt: AT, clonedFrom: "shop_snapshot" },
    migrationDiffCounts: { destructive: 0, total: 0, warn: 0 },
    migrations: migrations("in_sync"),
    path: `/code/${branch ?? "detached"}`,
    sizeLabel: "12 MB",
    slugCollisionBranches: [],
    ...more,
  };
}

const baseLike = (name: string, more: Partial<BaseLikeNode> = {}): BaseLikeNode => ({
  collationMismatch: { actual: "2.39", recorded: "2.36" },
  connectionString: url(name),
  connections: 1,
  dataFreshness: null,
  drift: null,
  exists: true,
  meta: {},
  name,
  sizeLabel: "12 MB",
  ...more,
});

export const GRAPH: TopologyGraph = {
  backups: [{ connectionString: url("shop_dev_bak_1"), connections: 0, createdAt: AT, name: "shop_dev_bak_1", sizeLabel: "11 MB" }],
  base: baseLike("shop_dev"),
  baseMigrationStatus: { canMigrate: true, defaultBranchWorktreePath: "/code/shop", pending: ["20260101000000_sale"] },
  mainCheckoutStatus: {
    defaultBranch: "origin/main",
    drift: { localOnly: [], originOnly: ["20260102000000_tax"] },
    lastFetchedAt: Date.parse(AT),
  },
  orphans: [
    { connectionString: url("shop_dev_old"), connections: 1, meta: { worktreeBranch: "old" }, name: "shop_dev_old", sizeLabel: "12 MB" },
  ],
  reachable: true,
  snapshot: baseLike("shop_snapshot", { drift: { ahead: 0, behind: 1 }, meta: { snapshotAt: AT } }),
  unclaimed: [
    {
      connectionString: url("shop_dev_x"),
      connections: 0,
      doubt: "another clone made it",
      meta: {},
      name: "shop_dev_x",
      sizeLabel: "9 MB",
    },
  ],
  worktrees: [
    worktree("main", { dbExists: false, isCurrent: true, path: "/code/shop" }),
    worktree("add-sale", { connections: 2, dirtyCount: 3, migrationDiffCounts: { destructive: 1, total: 2, warn: 0 } }),
    worktree("fix-tax", { migrations: migrations("ahead", { ahead: ["20260103000000_net"] }) }),
    worktree("new-cart", { connectionString: null, dbExists: false }),
    worktree("add-login", { meta: { protectedAt: AT }, migrations: migrations("pending", { pending: ["20260101000000_sale"] }) }),
    worktree(null, { migrations: migrations("unknown"), slugCollisionBranches: ["detached"] }),
  ],
};

const CLI: CliInstallStatus = { installed: true, onPath: false, state: "installed", target: "/home/me/.local/bin/branchkit-desktop" };

const INTEGRATIONS: IntegrationsStatus = {
  cli: CLI,
  tools: (["not-configured", "configured", "stale", "manual"] as const).map((state, index) => ({
    description: `Runs when it is ${state}`,
    detected: state !== "manual",
    docsUrl: "https://example.com",
    label: ["Claude Code", "Codex", "Cursor", "Cursor too"][index],
    relativePath: `.tool/${state}.json`,
    state,
    tool: (["claude", "codex", "cursor", "cursor"] as const)[index],
  })),
};

const MIGRATION_DIFF: MigrationDiff = {
  counts: { destructive: 1, total: 2, warn: 0 },
  migrations: [
    {
      counts: { destructive: 1, total: 2, warn: 0 },
      migration: "20260103000000_net",
      relation: "ahead",
      statements: [
        { kind: "other", severity: "info", sql: 'ALTER TABLE "products" ADD COLUMN "net_price" int' },
        { kind: "drop_column", severity: "destructive", sql: 'ALTER TABLE "products" DROP COLUMN "price"' },
      ],
    },
  ],
};

const DATA_DIFF: DataDiff = {
  computedAt: AT,
  tables: [
    {
      columnsOnlyInBase: ["price"],
      columnsOnlyInWorktree: ["net_price"],
      counts: { added: 1, changed: 1, removed: 1 },
      mode: "rows",
      pk: ["id"],
      ref: { schema: "public", table: "products" },
      rowCount: { base: 3, worktree: 3 },
      status: "differs",
      truncated: false,
    },
    {
      columnsOnlyInBase: [],
      columnsOnlyInWorktree: [],
      counts: null,
      mode: "counts-only",
      pk: null,
      ref: { schema: "public", table: "logs" },
      rowCount: { base: null, worktree: 9 },
      status: "new",
      truncated: false,
    },
  ],
  totals: { addedRows: 1, baseRowsLost: 1, changedRows: 1, removedRows: 1, tablesDiffering: 2 },
};

/** What the main process answers when everything goes well. */
export function fakeApi({ graph = GRAPH, projects = [PROJECT] }: { graph?: TopologyGraph; projects?: ProjectSummary[] } = {}): Api {
  const off = (): (() => void) => () => {};
  const row = { base: { price: "1" }, pk: { id: "1" }, worktree: { price: null } };

  return {
    backupBehindMain: async () => ["20260101000000_sale"],
    cancelAction: () => {},
    cli: {
      install: async () => CLI,
      status: async () => CLI,
      uninstall: async () => ({ ...CLI, installed: false, state: "not-installed" }),
    },
    copyText: async () => true,
    dataDiff: () => ({
      cancel: () => {},
      done: Promise.resolve({
        computedAtMs: Date.parse(AT),
        fromCache: false,
        summary: DATA_DIFF,
      }),
    }),
    dataDiffRows: async () => ({ pksInPage: 1, rows: [row] }),
    integrations: {
      apply: async () => INTEGRATIONS,
      preview: async () => ({ after: "{}", changed: true, exists: true, relativePath: ".tool/config.json" }),
      remove: async () => INTEGRATIONS,
      status: async () => INTEGRATIONS,
    },
    loginItem: { get: async () => ({ status: "off" }), set: async () => ({ status: "on" }) },
    migrationDiff: async () => MIGRATION_DIFF,
    pickDirectory: async () => "/code/other",
    pickRepoDir: async () => ({
      defaultName: "other",
      detectedConnection: url("other_dev"),
      drizzleMigrationsPath: null,
      isGitRepo: true,
      path: "/code/other",
      prismaMigrationsPath: "prisma/migrations",
    }),
    platform: "darwin",
    projects: {
      add: async (input) => ({ ...PROJECT, ...input, id: "new" }),
      avatar: async () => null,
      connectionString: async () => url("shop_dev"),
      getLastActive: async () => projects[0]?.id ?? null,
      list: async () => projects,
      onActiveChanged: off,
      previewInjection: async () => ({ format: "dotenv", targetFile: ".env", willCreate: false, worktreeName: "shop" }),
      purgePreview: async () => [{ name: "shop_snapshot", pinned: false }],
      remoteUrl: async () => "https://github.com/example/shop",
      remove: async () => {},
      setActive: async () => {},
      testConnection: async () => ({ canCreateDatabase: true, ok: true, serverVersion: "18.1" }),
      update: async (_id, input) => ({ ...PROJECT, ...input }),
    },
    prune: async () => ["/code/gone"],
    reveal: async () => {},
    runAction: () => ({ cancel: () => {}, done: Promise.resolve({ code: 0 }) }),
    setDbProtected: async () => {},
    settings: { getRefreshInterval: async () => 8000, setRefreshInterval: async (ms) => ms },
    staleWorktrees: async () => [{ branch: "gone", path: "/code/gone", reason: "gone" }],
    topology: { get: async () => graph, onUpdate: off, refresh: async () => {} },
    update: {
      check: async () => {},
      download: async () => {},
      getAutoUpdate: async () => false,
      getStatus: async () => ({ releaseNotes: "## Fixes\n\n- One", state: "available", version: "9.9.9" }),
      install: async () => ({ ok: true }),
      onStatus: off,
      setAutoUpdate: async (enabled) => enabled,
    },
  };
}
