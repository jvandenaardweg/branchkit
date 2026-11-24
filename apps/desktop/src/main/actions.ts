import { resolve } from "node:path";

import type { MigrationAdapter } from "@branchkit/core/adapters/adapter";
import { RefusalError } from "@branchkit/core/errors";
import { runMigrateCommand } from "@branchkit/core/migration-runner";
import type { OnEvent, PgConnector, PgToolRunner } from "@branchkit/core/pg-ports";
import { findOrphanDbNames, isBackupDbName, isWorktreeCloneDbName, type NamingConfig } from "@branchkit/core/worktree-naming";
import {
  backupBase,
  dropBackupDb,
  dropWorktreeDb,
  listWorktreeDbs,
  promoteWorktreeDb,
  purgeProjectDbs,
  refreshSnapshot,
  repairCollation,
  restoreBackupDb,
  sweepOrphanDbs,
  type WorktreeOpsContext,
} from "@branchkit/core/worktree-ops";
import { type ProvisionOutcome, type ProvisionRequest, provisionWorktreeDb } from "@branchkit/core/worktree-provision";
import { type FetchOriginResult, fetchOutcomeLabel, type WorktreeInfo } from "@branchkit/node/git";
import { type OriginMigrations, resolveOriginMigrations } from "@branchkit/node/origin-migrations";
import { resolveWorktreeDbName } from "@branchkit/node/worktree-db-name";

import type { ActionRequest, InjectionSettings, ProvisioningSettings } from "../shared/domain";

/** The subset of core ops the runner calls — injectable so the mapping is unit-testable. */
export interface WorktreeOps {
  backupBase(ctx: WorktreeOpsContext): Promise<string>;
  dropBackupDb(ctx: WorktreeOpsContext, name: string): Promise<void>;
  dropWorktreeDb(ctx: WorktreeOpsContext, dbName: string): Promise<void>;
  listWorktreeDbs(connector: PgConnector, naming: NamingConfig): Promise<string[]>;
  promoteWorktreeDb(
    ctx: WorktreeOpsContext,
    args: {
      source: string;
      worktreePath: string;
      mainWorktreePath: string;
      defaultBranch?: string | null;
      originMigrations?: string[] | null;
    }
  ): Promise<void>;
  provisionWorktreeDb(ctx: WorktreeOpsContext, dbName: string, req: ProvisionRequest): Promise<ProvisionOutcome>;
  purgeProjectDbs(ctx: WorktreeOpsContext): Promise<string[]>;
  refreshSnapshot(ctx: WorktreeOpsContext): Promise<void>;
  repairCollation(ctx: WorktreeOpsContext): Promise<void>;
  restoreBackupDb(ctx: WorktreeOpsContext, name: string, mainWorktreePath: string): Promise<void>;
  sweepOrphanDbs(ctx: WorktreeOpsContext, dbNames: string[]): Promise<{ dropped: string[]; skipped: string[] }>;
}

const DEFAULT_OPS: WorktreeOps = {
  refreshSnapshot,
  repairCollation,
  backupBase,
  dropBackupDb,
  dropWorktreeDb,
  listWorktreeDbs,
  promoteWorktreeDb,
  provisionWorktreeDb,
  purgeProjectDbs,
  restoreBackupDb,
  sweepOrphanDbs,
};

export interface RunActionDeps {
  adapter: MigrationAdapter;
  connectionStringForDb(dbName: string): string;
  connector: PgConnector;
  /** Manual "Fetch now": `git fetch origin` for the project repo, resolving with the outcome, rejecting with git's stderr. */
  fetchOrigin(): Promise<FetchOriginResult>;
  getBranchForPath(worktreePath: string): Promise<string | null>;
  getMainWorktreeRoot(): Promise<string>;
  injection: InjectionSettings;
  listWorktrees(): Promise<WorktreeInfo[]>;
  naming: NamingConfig;
  /** Forwarded to core: fires when an op is about to mutate the snapshot DB. */
  onSnapshotRebuildStart?: () => void;
  provisioning: ProvisioningSettings;
  /** Origin state for the promote guard; defaults to the real git-backed resolver, injectable for tests. */
  resolveOriginMigrations?: (adapter: MigrationAdapter, mainWorktreePath: string) => Promise<OriginMigrations>;
  tools: PgToolRunner;
}

/**
 * The CURRENT orphan set, recomputed from a fresh catalog + git worktree list at
 * execution time. The renderer's graph is a poll-interval snapshot, so its orphan
 * list is advisory only — recomputing here closes the render-to-click race where a
 * new worktree claims a database the UI still shows as orphaned.
 */
async function computeOrphans(deps: RunActionDeps, ops: WorktreeOps): Promise<string[]> {
  const [dbNames, worktrees] = await Promise.all([ops.listWorktreeDbs(deps.connector, deps.naming), deps.listWorktrees()]);
  return findOrphanDbNames(
    dbNames,
    worktrees.flatMap((wt) => (wt.branch ? [wt.branch] : [])),
    deps.naming
  );
}

function assertNotAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted) {
    throw new Error("action cancelled");
  }
}

/**
 * Mask the password before echoing a connection string into the activity log,
 * which is shown in the renderer and kept in scrollback. The full string (needed
 * to actually connect) remains available in the topology's connection field and,
 * in file mode, in the file written into the worktree.
 */
function redactConnectionString(connectionString: string): string {
  try {
    const url = new URL(connectionString);
    if (!url.password) {
      return connectionString;
    }
    url.password = "***";
    return url.toString();
  } catch {
    return connectionString;
  }
}

/**
 * The request's worktree path, refused unless it is a checkout of THIS project:
 * provisioning writes an env file under it and migrateBase / injection commands run
 * with it as cwd, so a renderer-supplied path must never reach those sinks
 * unchecked (the diff/reveal handlers apply the same membership rule).
 */
async function requireProjectWorktree(deps: RunActionDeps, request: ActionRequest, missing: string): Promise<string> {
  if (!request.worktreePath) {
    throw new Error(missing);
  }
  const target = resolve(request.worktreePath);
  const worktrees = await deps.listWorktrees();
  if (!worktrees.some((wt) => resolve(wt.path) === target)) {
    throw new RefusalError(`refusing ${request.kind} for "${request.worktreePath}" — not a worktree of this project`);
  }
  return request.worktreePath;
}

/**
 * Execute an action against a project's Postgres, streaming progress via `onEvent`.
 * Cancellation is delivered through `signal` (the tool runner kills spawned
 * pg_dump/pg_restore; SQL-only ops finish quickly).
 */
export async function runAction(
  deps: RunActionDeps,
  request: ActionRequest,
  onEvent: OnEvent,
  signal?: AbortSignal,
  ops: WorktreeOps = DEFAULT_OPS
): Promise<void> {
  const ctx: WorktreeOpsContext = {
    connector: deps.connector,
    tools: deps.tools,
    naming: deps.naming,
    migrations: deps.adapter,
    onEvent,
    onSnapshotRebuildStart: deps.onSnapshotRebuildStart,
  };

  onEvent({ type: "start", data: `${request.kind}${request.worktreePath ? ` (${request.worktreePath})` : ""}` });
  assertNotAborted(signal);

  switch (request.kind) {
    case "refresh":
      await ops.refreshSnapshot(ctx);
      break;
    case "backup":
      await ops.backupBase(ctx);
      break;
    case "repairCollation":
      await ops.repairCollation(ctx);
      break;
    case "dropBackup": {
      if (!request.dbName || !isBackupDbName(request.dbName, deps.naming)) {
        throw new Error("dropBackup requires a valid backup database name");
      }
      await ops.dropBackupDb(ctx, request.dbName);
      break;
    }
    case "restoreBackup": {
      if (!request.dbName || !isBackupDbName(request.dbName, deps.naming)) {
        throw new Error("restoreBackup requires a valid backup database name");
      }
      await ops.restoreBackupDb(ctx, request.dbName, await deps.getMainWorktreeRoot());
      break;
    }
    case "create":
    case "ensure": {
      const worktreePath = await requireProjectWorktree(deps, request, `${request.kind} requires a worktree`);
      const dbName = await resolveWorktreeDbName(worktreePath, deps.naming, deps.getBranchForPath);
      const outcome = await ops.provisionWorktreeDb(ctx, dbName, {
        connectionStringForDb: deps.connectionStringForDb,
        destructive: request.kind === "create",
        injection: deps.injection,
        shadowDb: deps.provisioning.shadowDb,
        worktreePath,
      });
      onEvent({ type: "log", data: `connection string: ${redactConnectionString(outcome.connectionString)}` });
      break;
    }
    case "drop": {
      const worktreePath = await requireProjectWorktree(deps, request, "drop requires a worktree");
      const dbName = await resolveWorktreeDbName(worktreePath, deps.naming, deps.getBranchForPath);
      await ops.dropWorktreeDb(ctx, dbName);
      break;
    }
    case "dropOrphan": {
      if (!request.dbName || !isWorktreeCloneDbName(request.dbName, deps.naming)) {
        throw new Error("dropOrphan requires a worktree-clone database name");
      }
      const orphans = await computeOrphans(deps, ops);
      if (!orphans.includes(request.dbName)) {
        throw new RefusalError(`refusing to drop "${request.dbName}" — a live worktree claims it (it is not orphaned)`);
      }
      await ops.dropWorktreeDb(ctx, request.dbName);
      break;
    }
    case "sweepOrphans": {
      const orphans = await computeOrphans(deps, ops);
      if (orphans.length === 0) {
        onEvent({ type: "log", data: "no orphaned databases" });
        break;
      }
      await ops.sweepOrphanDbs(ctx, orphans);
      break;
    }
    case "purgeProject":
      // Delete-project cleanup: drops every managed DB except base. The op
      // enumerates the catalog itself, so the request carries no names.
      await ops.purgeProjectDbs(ctx);
      break;
    case "promote": {
      const worktreePath = await requireProjectWorktree(deps, request, "promote requires a worktree");
      const dbName = await resolveWorktreeDbName(worktreePath, deps.naming, deps.getBranchForPath);
      const mainWorktreePath = await deps.getMainWorktreeRoot();
      // Same origin state the CLI's promote resolves, so the two guards cannot diverge.
      const origin = await (deps.resolveOriginMigrations ?? resolveOriginMigrations)(deps.adapter, mainWorktreePath);
      await ops.promoteWorktreeDb(ctx, {
        source: dbName,
        worktreePath,
        mainWorktreePath,
        defaultBranch: origin.defaultBranch,
        originMigrations: origin.migrations,
      });
      break;
    }
    case "fetchOrigin": {
      // Git-only: no database is touched. A failure throws with git's stderr and
      // rides the standard error/exit event stream.
      onEvent({ type: "log", data: "fetching origin…" });
      const { refUpdates } = await deps.fetchOrigin();
      for (const line of refUpdates) {
        onEvent({ type: "log", data: line });
      }
      onEvent({ type: "log", data: fetchOutcomeLabel({ refUpdates }) });
      break;
    }
    case "migrateBase": {
      const worktreePath = await requireProjectWorktree(
        deps,
        request,
        "migrateBase requires a worktree with the default branch checked out"
      );
      const command = deps.adapter.migrateCommand;
      if (!command) {
        throw new Error("no migration command configured for this project");
      }
      const connectionString = deps.connectionStringForDb(deps.naming.baseDbName);
      await runMigrateCommand({ command, connectionString, cwd: worktreePath, onEvent, signal });
      onEvent({ type: "log", data: "migrations applied — refreshing snapshot…" });
      deps.onSnapshotRebuildStart?.();
      await ops.refreshSnapshot(ctx);
      break;
    }
    default:
      throw new Error(`unknown action: ${(request as ActionRequest).kind}`);
  }

  onEvent({ type: "exit", data: "0" });
}
