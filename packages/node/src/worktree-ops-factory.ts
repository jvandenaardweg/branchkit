/**
 * The ONE composition root for core's {@link WorktreeOpsContext}, shared by the app's
 * action-service and the CLI's buildCliContext so neither process can wire the
 * connector/tools/adapter differently (the two used to carry near-identical copies of
 * this assembly, drifting one option at a time).
 */
import type { AlembicSettings } from "@branchkit/core/adapters/alembic";
import type { OnEvent, PgConnector, SnapshotSync } from "@branchkit/core/pg-ports";
import type { MigrationSettings } from "@branchkit/core/project-schema";
import type { NamingConfig } from "@branchkit/core/worktree-naming";
import type { WorktreeOpsContext } from "@branchkit/core/worktree-ops";

import { buildMigrationAdapter } from "./migration-factory";
import { createDbLock, createPooledConnector, databaseSizeBytes, type DisposableConnector, serverMajorVersion } from "./pg-client";
import { createPgToolRunnerAt, type NodePgToolRunner } from "./pg-tool-runner";

interface LazyToolRunnerOptions {
  /** Root of the bundled pg tool bundles (electron-resolved in the app, PATH/env in the CLI). */
  pgRootDir: string;
  /** Abort signal forwarded to spawned pg_dump/pg_restore (the app's cancel path). */
  signal?: AbortSignal;
}

/**
 * A {@link NodePgToolRunner} that probes the server major and builds the real
 * bundled-tools runner only on first use. Operations that never dump/restore
 * (drop, dropBackup) then skip both the probe connection and the runner
 * construction — with no kind→needs-tools allowlist to rot. Missing-binaries
 * errors surface at the first dump instead of up front, still inside the
 * caller's try, so the user-visible outcome is unchanged. The source-size probe
 * feeds progress totals; a failed probe never fails the copy.
 */
export function createLazyPgToolRunner(connectionString: string, connector: PgConnector, opts: LazyToolRunnerOptions): NodePgToolRunner {
  let serverMajorPromise: Promise<number | null> | null = null;
  let runner: NodePgToolRunner | null = null;

  async function resolveRunner(): Promise<NodePgToolRunner> {
    if (!runner) {
      // Match the bundled pg_dump/pg_restore to the server's major: older ones refuse it.
      serverMajorPromise ??= serverMajorVersion(connector);

      runner = createPgToolRunnerAt(opts.pgRootDir, connectionString, {
        serverMajor: await serverMajorPromise,
        signal: opts.signal,
        sourceSizeBytes: (db) => databaseSizeBytes(connector, db),
      });
    }

    return runner;
  }

  return {
    dumpRestore: async (fromDb: string, toDb: string, onEvent: OnEvent) => (await resolveRunner()).dumpRestore(fromDb, toDb, onEvent),
    dumpSchema: async (db: string) => (await resolveRunner()).dumpSchema(db),
  };
}

export interface WorktreeOpsContextOptions {
  connectionString: string;
  migration: AlembicSettings | MigrationSettings;
  naming: NamingConfig;
  onEvent: OnEvent;
  /** See {@link WorktreeOpsContext.onSnapshotRebuildStart}. */
  onSnapshotRebuildStart?: () => void;
  /** Maintenance-pool tuning — each call site keeps its own values (see the callers' comments). */
  pool: { allowExitOnIdle?: boolean; idleTimeoutMillis: number };
  /** Builds the context's {@link SnapshotSync}; omitted, the snapshot is updated only on request. */
  snapshotSync?: (connectionString: string, dumpSchema: NodePgToolRunner["dumpSchema"]) => SnapshotSync;
  tools: LazyToolRunnerOptions;
}

/**
 * Assemble a maintenance-pooled connector + lazy tool runner + migration adapter into
 * core's ops context. The connector is returned separately because the caller owns its
 * lifetime (`connector.end()` when the run/invocation finishes).
 */
export function createWorktreeOpsContext(opts: WorktreeOpsContextOptions): { connector: DisposableConnector; ctx: WorktreeOpsContext } {
  const connector = createPooledConnector(opts.connectionString, opts.pool);
  const tools = createLazyPgToolRunner(opts.connectionString, connector, opts.tools);

  return {
    connector,
    ctx: {
      connector,
      tools,
      naming: opts.naming,
      migrations: buildMigrationAdapter(opts.migration, opts.connectionString),
      onEvent: opts.onEvent,
      onSnapshotRebuildStart: opts.onSnapshotRebuildStart,
      snapshotSync: opts.snapshotSync?.(opts.connectionString, tools.dumpSchema),
      withLock: createDbLock(opts.connectionString),
    },
  };
}
