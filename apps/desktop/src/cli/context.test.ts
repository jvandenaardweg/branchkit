import type { OnEvent } from "@branchkit/core/pg-ports";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { CliProjectEntry } from "./config";

// The whole collaborator graph is mocked — buildCliContext is pure orchestration
// over git / pg-client / config / pg-tool-runner, so we assert the wiring, not the
// real DB/git behavior (which each collaborator's own tests already cover).
const mocks = vi.hoisted(() => ({
  getMainWorktreeRoot: vi.fn(),
  buildMigrationAdapter: vi.fn(),
  connectionStringForDb: vi.fn(),
  createPooledConnector: vi.fn(),
  databaseSizeBytes: vi.fn(),
  serverMajorVersion: vi.fn(),
  createPgToolRunnerAt: vi.fn(),
  runnerDumpRestore: vi.fn(),
  cliProjectsPath: vi.fn(),
  fallbackEntry: vi.fn(),
  readCliProjects: vi.fn(),
  resolveConnectionString: vi.fn(),
  resolveProjectEntry: vi.fn(),
  pgRootDirForCli: vi.fn(),
}));

vi.mock("@branchkit/node/git", () => ({ getMainWorktreeRoot: mocks.getMainWorktreeRoot }));
vi.mock("@branchkit/node/migration-factory", () => ({ buildMigrationAdapter: mocks.buildMigrationAdapter }));
vi.mock("@branchkit/node/pg-client", () => ({
  createDbLock: vi.fn(),
  connectionStringForDb: mocks.connectionStringForDb,
  createPooledConnector: mocks.createPooledConnector,
  databaseSizeBytes: mocks.databaseSizeBytes,
  serverMajorVersion: mocks.serverMajorVersion,
}));
vi.mock("@branchkit/node/pg-tool-runner", () => ({ createPgToolRunnerAt: mocks.createPgToolRunnerAt }));
vi.mock("./config", () => ({
  cliProjectsPath: mocks.cliProjectsPath,
  fallbackEntry: mocks.fallbackEntry,
  readCliProjects: mocks.readCliProjects,
  resolveConnectionString: mocks.resolveConnectionString,
  resolveProjectEntry: mocks.resolveProjectEntry,
}));
vi.mock("./pg-root", () => ({ pgRootDirForCli: mocks.pgRootDirForCli }));

import { buildCliContext, stderrEvents } from "./context";

const EXPORTED_ENTRY: CliProjectEntry = {
  repoDir: "/repo",
  naming: { baseDbName: "app_dev", snapshotDbName: "app_snap", devDbPrefix: "app_wt_", backupInfix: "_bak_" },
  injection: { mode: "file", targetFile: ".env.local", key: "DATABASE_URL" },
  migration: { type: "none" },
  provisioning: { autoDrop: false, autoEnsure: false, notifyOnSuccess: true, shadowDb: false },
};

const FALLBACK_ENTRY: CliProjectEntry = {
  ...EXPORTED_ENTRY,
  naming: { baseDbName: "app_dev", snapshotDbName: "app_snap", devDbPrefix: "fallback_wt_", backupInfix: "_bak_" },
  migration: { type: "prisma", migrationsPath: "prisma/migrations" },
};

const CONNECTION = "postgres://u:p@h:5432/app_dev";

let stderrSpy: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  vi.clearAllMocks();
  mocks.getMainWorktreeRoot.mockResolvedValue("/repo");
  mocks.resolveConnectionString.mockReturnValue(CONNECTION);
  mocks.readCliProjects.mockReturnValue([EXPORTED_ENTRY]);
  mocks.resolveProjectEntry.mockReturnValue(EXPORTED_ENTRY);
  mocks.cliProjectsPath.mockReturnValue("/cfg/cli-projects.json");
  mocks.fallbackEntry.mockReturnValue(FALLBACK_ENTRY);
  mocks.createPooledConnector.mockReturnValue({ connector: true });
  mocks.buildMigrationAdapter.mockReturnValue({ adapter: true });
  mocks.connectionStringForDb.mockImplementation((cs: string, db: string) => `${cs}::${db}`);
  mocks.serverMajorVersion.mockResolvedValue(16);
  mocks.pgRootDirForCli.mockReturnValue("/pg/root");
  mocks.runnerDumpRestore.mockResolvedValue(undefined);
  mocks.createPgToolRunnerAt.mockReturnValue({ dumpRestore: mocks.runnerDumpRestore });
  stderrSpy = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
});

afterEach(() => {
  stderrSpy.mockRestore();
});

describe("stderrEvents", () => {
  it("prefixes non-log events with [type] and writes bare data for log events", () => {
    const onEvent = stderrEvents();
    onEvent({ type: "error", data: "boom" });
    onEvent({ type: "start", data: "cloning" });
    onEvent({ type: "log", data: "plain line" });

    expect(stderrSpy).toHaveBeenNthCalledWith(1, "[error] boom\n");
    expect(stderrSpy).toHaveBeenNthCalledWith(2, "[start] cloning\n");
    expect(stderrSpy).toHaveBeenNthCalledWith(3, "plain line\n");
  });
});

describe("buildCliContext", () => {
  it("uses the app-exported entry and wires the ops context without a divergence note", async () => {
    const onEvent: OnEvent = () => {};
    const result = await buildCliContext("/repo/wt", undefined, onEvent);

    expect(mocks.getMainWorktreeRoot).toHaveBeenCalledWith("/repo/wt");
    expect(mocks.resolveConnectionString).toHaveBeenCalledWith("/repo", undefined);
    expect(mocks.resolveProjectEntry).toHaveBeenCalledWith([EXPORTED_ENTRY], "/repo");

    expect(result.connectionString).toBe(CONNECTION);
    expect(result.mainWorktreeRoot).toBe("/repo");
    expect(result.entry).toBe(EXPORTED_ENTRY);
    expect(result.connectionStringForDb("clone_db")).toBe(`${CONNECTION}::clone_db`);

    expect(result.ctx.connector).toEqual({ connector: true });
    // Maintenance-pooled, no query timeout, and never holding the process open.
    expect(mocks.createPooledConnector).toHaveBeenCalledWith(CONNECTION, { allowExitOnIdle: true, idleTimeoutMillis: 10_000 });
    expect(result.ctx.naming).toBe(EXPORTED_ENTRY.naming);
    expect(result.ctx.migrations).toEqual({ adapter: true });
    expect(mocks.buildMigrationAdapter).toHaveBeenCalledWith(EXPORTED_ENTRY.migration, CONNECTION);
    expect(result.ctx.onEvent).toBe(onEvent);

    // No exported-entry miss → no note written to stderr.
    expect(stderrSpy).not.toHaveBeenCalled();
    expect(mocks.fallbackEntry).not.toHaveBeenCalled();
  });

  it("passes the --url flag through to connection resolution", async () => {
    await buildCliContext("/repo/wt", "postgres://u@h/flag_db");
    expect(mocks.resolveConnectionString).toHaveBeenCalledWith("/repo", "postgres://u@h/flag_db");
  });

  it("falls back to derived defaults and warns on stderr when the export exists but lacks this repo", async () => {
    mocks.resolveProjectEntry.mockReturnValue(null);

    const result = await buildCliContext("/repo/wt");

    expect(mocks.fallbackEntry).toHaveBeenCalledWith("/repo", CONNECTION);
    expect(result.entry).toBe(FALLBACK_ENTRY);
    expect(result.ctx.naming).toBe(FALLBACK_ENTRY.naming);
    expect(mocks.buildMigrationAdapter).toHaveBeenCalledWith(FALLBACK_ENTRY.migration, CONNECTION);

    expect(stderrSpy).toHaveBeenCalledTimes(1);
    const note = stderrSpy.mock.calls[0][0] as string;
    expect(note).toContain("/repo is not in the app's exported settings");
    expect(note).toContain("/cfg/cli-projects.json");
  });

  it("stays silent on derived defaults when no export file exists at all (app-free install)", async () => {
    mocks.cliProjectsPath.mockReturnValue(null);
    mocks.readCliProjects.mockReturnValue([]);
    mocks.resolveProjectEntry.mockReturnValue(null);

    const result = await buildCliContext("/repo/wt");

    expect(result.entry).toBe(FALLBACK_ENTRY);
    expect(stderrSpy).not.toHaveBeenCalled();
  });

  it("defaults onEvent to stderrEvents, so ops progress lands on stderr", async () => {
    const result = await buildCliContext("/repo/wt");
    result.ctx.onEvent({ type: "log", data: "progress" });
    expect(stderrSpy).toHaveBeenCalledWith("progress\n");
  });
});

describe("lazy tool runner", () => {
  it("probes the server major and builds the runner once, then reuses it", async () => {
    const { ctx } = await buildCliContext("/repo/wt");

    // First dumpRestore: probe + build + delegate.
    await ctx.tools.dumpRestore("app_snap", "app_wt_x", () => {});

    expect(mocks.serverMajorVersion).toHaveBeenCalledTimes(1);
    expect(mocks.serverMajorVersion).toHaveBeenCalledWith({ connector: true });
    expect(mocks.createPgToolRunnerAt).toHaveBeenCalledTimes(1);
    expect(mocks.createPgToolRunnerAt).toHaveBeenCalledWith("/pg/root", CONNECTION, {
      serverMajor: 16,
      sourceSizeBytes: expect.any(Function),
    });
    // The progress size probe delegates to pg-client's databaseSizeBytes over this context's connector.
    mocks.databaseSizeBytes.mockResolvedValue(42);
    const { sourceSizeBytes } = mocks.createPgToolRunnerAt.mock.calls[0][2] as {
      sourceSizeBytes: (db: string) => Promise<number | null>;
    };
    await expect(sourceSizeBytes("app_dev")).resolves.toBe(42);
    expect(mocks.databaseSizeBytes).toHaveBeenCalledWith({ connector: true }, "app_dev");
    expect(mocks.runnerDumpRestore).toHaveBeenCalledTimes(1);
    expect(mocks.runnerDumpRestore).toHaveBeenCalledWith("app_snap", "app_wt_x", expect.any(Function));

    // Second dumpRestore: no re-probe, no rebuild, just delegate again.
    await ctx.tools.dumpRestore("app_snap", "app_wt_y", () => {});

    expect(mocks.serverMajorVersion).toHaveBeenCalledTimes(1);
    expect(mocks.createPgToolRunnerAt).toHaveBeenCalledTimes(1);
    expect(mocks.runnerDumpRestore).toHaveBeenCalledTimes(2);
    expect(mocks.runnerDumpRestore).toHaveBeenLastCalledWith("app_snap", "app_wt_y", expect.any(Function));
  });
});
