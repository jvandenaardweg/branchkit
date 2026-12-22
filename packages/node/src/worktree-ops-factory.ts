/**
 * The ONE composition root for core's {@link WorktreeOpsContext}, shared by the app's
 * action-service and the CLI's buildCliContext so neither process can wire the
 * connector/tools/adapter differently (the two used to carry near-identical copies of
 * this assembly, drifting one option at a time).
 */
import type { OnEvent, PgConnector, PgToolRunner } from "@branchkit/core/pg-ports";
import type { MigrationSettings } from "@branchkit/core/project-schema";
import type { NamingConfig } from "@branchkit/core/worktree-naming";
import type { WorktreeOpsContext } from "@branchkit/core/worktree-ops";

import { buildMigrationAdapter } from "./migration-factory";
import { createDbLock, createPooledConnector, databaseSizeBytes, type DisposableConnector, serverMajorVersion } from "./pg-client";
import { createPgToolRunnerAt } from "./pg-tool-runner";

export interface LazyToolRunnerOptions {
  /** Root of the bundled pg tool bundles (electron-resolved in the app, PATH/env in the CLI). */
  pgRootDir: string;
  /** Abort signal forwarded to spawned pg_dump/pg_restore (the app's cancel path). */
  signal?: AbortSignal;
}

/**
 * A {@link PgToolRunner} that probes the server major and builds the real
 * bundled-tools runner only on first use. Operations that never dump/restore
 * (drop, dropBackup) then skip both the probe connection and the runner
 * construction — with no kind→needs-tools allowlist to rot. Missing-binaries
 * errors surface at the first dump instead of up front, still inside the
 * caller's try, so the user-visible outcome is unchanged. The source-size probe
 * feeds progress totals; a failed probe never fails the copy.
 */
export function createLazyPgToolRunner(connectionString: string, connector: PgConnector, opts: LazyToolRunnerOptions): PgToolRunner {
  let serverMajorPromise: Promise<number | null> | null = null;
  let runner: PgToolRunner | null = null;
  return {
    async dumpRestore(fromDb: string, toDb: string, onEvent: OnEvent): Promise<void> {
      if (!runner) {
        // Match the bundled pg_dump/pg_restore to the server's major (version-skewed
        // tools break restores, e.g. pg_restore 18's SET transaction_timeout on a v16 server).
        serverMajorPromise ??= serverMajorVersion(connector);
        runner = createPgToolRunnerAt(opts.pgRootDir, connectionString, {
          serverMajor: await serverMajorPromise,
          signal: opts.signal,
          sourceSizeBytes: (db) => databaseSizeBytes(connector, db),
        });
      }
      return runner.dumpRestore(fromDb, toDb, onEvent);
    },
  };
}

export interface WorktreeOpsContextOptions {
  connectionString: string;
  migration: MigrationSettings;
  naming: NamingConfig;
  onEvent: OnEvent;
  /** See {@link WorktreeOpsContext.onSnapshotRebuildStart}. */
  onSnapshotRebuildStart?: () => void;
  /** Maintenance-pool tuning — each call site keeps its own values (see the callers' comments). */
  pool: { allowExitOnIdle?: boolean; idleTimeoutMillis: number };
  tools: LazyToolRunnerOptions;
}

/**
 * Assemble a maintenance-pooled connector + lazy tool runner + migration adapter into
 * core's ops context. The connector is returned separately because the caller owns its
 * lifetime (`connector.end()` when the run/invocation finishes).
 */
export function createWorktreeOpsContext(opts: WorktreeOpsContextOptions): { connector: DisposableConnector; ctx: WorktreeOpsContext } {
  const connector = createPooledConnector(opts.connectionString, opts.pool);
  return {
    connector,
    ctx: {
      connector,
      tools: createLazyPgToolRunner(opts.connectionString, connector, opts.tools),
      naming: opts.naming,
      migrations: buildMigrationAdapter(opts.migration),
      onEvent: opts.onEvent,
      onSnapshotRebuildStart: opts.onSnapshotRebuildStart,
      withLock: createDbLock(opts.connectionString),
    },
  };
}
