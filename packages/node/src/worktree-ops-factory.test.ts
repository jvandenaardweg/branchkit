import { beforeEach, describe, expect, it, vi } from "vitest";

// The factory is pure orchestration over pg-client / pg-tool-runner /
// migration-factory; mock the leaves and assert the wiring (each leaf's real
// behavior is covered by its own tests).
const mocks = vi.hoisted(() => ({
  buildMigrationAdapter: vi.fn(),
  createDbLock: vi.fn(),
  createDbLockHeld: vi.fn(),
  createPooledConnector: vi.fn(),
  databaseSizeBytes: vi.fn(),
  serverMajorVersion: vi.fn(),
  createPgToolRunnerAt: vi.fn(),
  runnerDumpRestore: vi.fn(),
  runnerDumpSchema: vi.fn(),
}));

vi.mock("./migration-factory", () => ({ buildMigrationAdapter: mocks.buildMigrationAdapter }));

vi.mock("./pg-client", () => ({
  createDbLock: mocks.createDbLock,
  createDbLockHeld: mocks.createDbLockHeld,
  createPooledConnector: mocks.createPooledConnector,
  databaseSizeBytes: mocks.databaseSizeBytes,
  serverMajorVersion: mocks.serverMajorVersion,
}));

vi.mock("./pg-tool-runner", () => ({ createPgToolRunnerAt: mocks.createPgToolRunnerAt }));

import { createLazyPgToolRunner, createWorktreeOpsContext } from "./worktree-ops-factory";

const CONNECTION = "postgres://u:p@h:5432/app_dev";
const CONNECTOR = { connector: true } as never;

beforeEach(() => {
  vi.clearAllMocks();
  mocks.createPooledConnector.mockReturnValue(CONNECTOR);
  mocks.buildMigrationAdapter.mockReturnValue({ adapter: true });
  mocks.serverMajorVersion.mockResolvedValue(16);
  mocks.createPgToolRunnerAt.mockReturnValue({ dumpRestore: mocks.runnerDumpRestore, dumpSchema: mocks.runnerDumpSchema });
});

describe("createLazyPgToolRunner", () => {
  it("probes the server major and builds the runner once, then reuses it", async () => {
    const signal = new AbortController().signal;
    const tools = createLazyPgToolRunner(CONNECTION, CONNECTOR, { pgRootDir: "/pg/root", signal });

    await tools.dumpRestore("app_snap", "app_wt_x", () => {});

    expect(mocks.serverMajorVersion).toHaveBeenCalledTimes(1);
    expect(mocks.serverMajorVersion).toHaveBeenCalledWith(CONNECTOR);
    expect(mocks.createPgToolRunnerAt).toHaveBeenCalledTimes(1);

    expect(mocks.createPgToolRunnerAt).toHaveBeenCalledWith("/pg/root", CONNECTION, {
      serverMajor: 16,
      signal,
      sourceSizeBytes: expect.any(Function),
    });

    expect(mocks.runnerDumpRestore).toHaveBeenCalledWith("app_snap", "app_wt_x", expect.any(Function));

    await tools.dumpRestore("app_snap", "app_wt_y", () => {});
    expect(mocks.serverMajorVersion).toHaveBeenCalledTimes(1);
    expect(mocks.createPgToolRunnerAt).toHaveBeenCalledTimes(1);
    expect(mocks.runnerDumpRestore).toHaveBeenCalledTimes(2);
  });

  it("probes only once even when the first two dumpRestore calls race before the runner exists", async () => {
    const tools = createLazyPgToolRunner(CONNECTION, CONNECTOR, { pgRootDir: "/pg/root" });

    await Promise.all([tools.dumpRestore("a", "b", () => {}), tools.dumpRestore("c", "d", () => {})]);

    expect(mocks.serverMajorVersion).toHaveBeenCalledTimes(1);
    expect(mocks.runnerDumpRestore).toHaveBeenCalledTimes(2);
  });

  it("wires the progress size probe to databaseSizeBytes over the given connector", async () => {
    const tools = createLazyPgToolRunner(CONNECTION, CONNECTOR, { pgRootDir: "/pg/root" });

    await tools.dumpRestore("a", "b", () => {});

    mocks.databaseSizeBytes.mockResolvedValue(42);

    const { sourceSizeBytes } = mocks.createPgToolRunnerAt.mock.calls[0][2] as {
      sourceSizeBytes: (db: string) => Promise<number | null>;
    };

    await expect(sourceSizeBytes("app_dev")).resolves.toBe(42);
    expect(mocks.databaseSizeBytes).toHaveBeenCalledWith(CONNECTOR, "app_dev");
  });
});

describe("createWorktreeOpsContext", () => {
  const OPTS = {
    connectionString: CONNECTION,
    migration: { type: "none" } as never,
    naming: { baseDbName: "app_dev", snapshotDbName: "app_snap", devDbPrefix: "app_wt_", backupInfix: "_bak_" },
    onEvent: () => {},
    pool: { allowExitOnIdle: true, idleTimeoutMillis: 10_000 },
    tools: { pgRootDir: "/pg/root" },
  };

  it("assembles the connector, lazy tools, naming, adapter and event sink into one context", async () => {
    const onSnapshotRebuildStart = () => {};

    const withLock = () => {};
    const isLocked = () => {};

    mocks.createDbLock.mockReturnValue(withLock);
    mocks.createDbLockHeld.mockReturnValue(isLocked);
    const { connector, ctx } = createWorktreeOpsContext({ ...OPTS, onSnapshotRebuildStart });

    expect(mocks.createPooledConnector).toHaveBeenCalledWith(CONNECTION, OPTS.pool);
    expect(connector).toBe(CONNECTOR);
    expect(ctx.connector).toBe(CONNECTOR);
    expect(ctx.naming).toBe(OPTS.naming);
    expect(ctx.migrations).toEqual({ adapter: true });
    expect(mocks.buildMigrationAdapter).toHaveBeenCalledWith(OPTS.migration, CONNECTION);
    expect(ctx.onEvent).toBe(OPTS.onEvent);
    expect(ctx.onSnapshotRebuildStart).toBe(onSnapshotRebuildStart);
    expect(mocks.createDbLock).toHaveBeenCalledWith(CONNECTION);
    expect(ctx.withLock).toBe(withLock);
    expect(mocks.createDbLockHeld).toHaveBeenCalledWith(CONNECTOR);
    expect(ctx.isLocked).toBe(isLocked);

    expect(ctx.snapshotSync).toBeUndefined();

    // The tools are the lazy runner over this same connector and root.
    await ctx.tools.dumpRestore("a", "b", () => {});

    expect(mocks.createPgToolRunnerAt).toHaveBeenCalledWith("/pg/root", CONNECTION, {
      serverMajor: 16,
      sourceSizeBytes: expect.any(Function),
    });
  });

  it("builds the snapshot sync on the same connection string and tools", async () => {
    const sync = { check: vi.fn(), readPoint: vi.fn(), readStartPoint: vi.fn(), update: vi.fn() };
    const snapshotSync = vi.fn(() => sync);

    mocks.runnerDumpSchema.mockResolvedValue("CREATE TABLE t ();");
    const { ctx } = createWorktreeOpsContext({ ...OPTS, snapshotSync });

    expect(ctx.snapshotSync).toBe(sync);
    expect(snapshotSync).toHaveBeenCalledWith(CONNECTION, expect.any(Function));
    const [, dumpSchema] = snapshotSync.mock.calls[0] as unknown as [string, (db: string) => Promise<string>];

    await expect(dumpSchema("app_dev")).resolves.toBe("CREATE TABLE t ();");
    expect(mocks.runnerDumpSchema).toHaveBeenCalledWith("app_dev");
  });
});
