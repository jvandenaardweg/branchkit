import { resolve } from "node:path";

import type { MigrationAdapter } from "@branchkit/core/adapters/adapter";
import type { DbMeta } from "@branchkit/core/db-meta";
import { RefusalError } from "@branchkit/core/errors";
import { runMigrateCommand } from "@branchkit/core/migration-runner";
import type { Doubt } from "@branchkit/core/orphans";
import type { OnEvent, PgConnector } from "@branchkit/core/pg-ports";
import type { WorktreeLink } from "@branchkit/core/worktree-link";
import { isBackupDbName, isWorktreeCloneDbName, type NamingConfig } from "@branchkit/core/worktree-naming";
import {
  backupBase,
  dropBackupDb,
  dropWorktreeDb,
  listWorktreeDbs,
  listWorktreeDbsWithMeta,
  promoteWorktreeDb,
  type PromoteRequest,
  purgeProjectDbs,
  readDbMeta,
  refreshSnapshot,
  repairCollation,
  restoreBackupDb,
  sweepOrphanDbs,
  type WorktreeOpsContext,
} from "@branchkit/core/worktree-ops";
import { type ProvisionOutcome, type ProvisionRequest, provisionWorktreeDb } from "@branchkit/core/worktree-provision";
import { worktreeDbAt, type WorktreeLinkState } from "@branchkit/node/checkout";
import { type FetchOriginResult, fetchOutcomeLabel, type WorktreeInfo } from "@branchkit/node/git";
import { leftOverDbs } from "@branchkit/node/left-over";
import { type OriginMigrations, promoteRequest } from "@branchkit/node/origin-migrations";
import { resolveWorktreeBranch } from "@branchkit/node/worktree-db-name";

import type { ActionRequest, InjectionSettings, ProvisioningSettings } from "../shared/domain";

/** The subset of core ops the runner calls — injectable so the mapping is unit-testable. */
export interface WorktreeOps {
  backupBase(ctx: WorktreeOpsContext): Promise<string>;
  dropBackupDb(ctx: WorktreeOpsContext, name: string): Promise<void>;
  dropWorktreeDb(ctx: WorktreeOpsContext, dbName: string): Promise<unknown>;
  listWorktreeDbs(connector: PgConnector, naming: NamingConfig): Promise<string[]>;
  listWorktreeDbsWithMeta(connector: PgConnector, naming: NamingConfig): Promise<Array<{ meta: DbMeta; name: string }>>;
  promoteWorktreeDb(ctx: WorktreeOpsContext, request: PromoteRequest): Promise<unknown>;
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
  listWorktreeDbsWithMeta,
  promoteWorktreeDb,
  provisionWorktreeDb,
  purgeProjectDbs,
  restoreBackupDb,
  sweepOrphanDbs,
};

export interface RunActionDeps {
  connectionStringForDb(dbName: string): string;
  /**
   * Core's ops context exactly as the shared factory (@branchkit/node/worktree-ops-factory)
   * built it for this run — connector, tools, adapter, naming, plus the run's onEvent and
   * onSnapshotRebuildStart — handed through unchanged so no second assembly path exists.
   */
  ctx: WorktreeOpsContext;
  /** Manual "Fetch now": `git fetch origin` for the project repo, resolving with the outcome, rejecting with git's stderr. */
  fetchOrigin(): Promise<FetchOriginResult>;
  getBranchForPath(worktreePath: string): Promise<string | null>;
  getMainWorktreeRoot(): Promise<string>;
  injection: InjectionSettings;
  /** Which databases no worktree uses; defaults to the real git-backed judgment, injectable for tests. */
  leftOver?: typeof leftOverDbs;
  /** The worktree's link identity + live tokens; defaults to the real git-backed reader (which never throws). */
  linkState?: (worktreePath: string) => Promise<WorktreeLinkState>;
  /** `token`: the worktree's link token, when the listing read it. */
  listWorktrees(): Promise<Array<WorktreeInfo & { token?: string | null }>>;
  provisioning: ProvisioningSettings;
  /** Origin state for the promote guard; defaults to the real git-backed resolver, injectable for tests. */
  resolveOriginMigrations?: (adapter: MigrationAdapter, mainWorktreePath: string) => Promise<OriginMigrations>;
}

/**
 * The databases no worktree uses NOW, from a fresh catalog and then git: null for one that is left over for certain,
 * else why that can't be said. The renderer's graph is a poll-interval snapshot, so its lists are advisory only —
 * looking again here closes the render-to-click race where a new worktree claims a database the UI still shows as orphaned.
 */
async function currentLeftOver(deps: RunActionDeps, ops: WorktreeOps): Promise<ReadonlyMap<string, Doubt | null>> {
  const { connector, naming } = deps.ctx;
  const dbs = await ops.listWorktreeDbsWithMeta(connector, naming);
  return (deps.leftOver ?? leftOverDbs)(await deps.getMainWorktreeRoot(), naming, dbs);
}

/**
 * The worktree's database — the one linked to it, so a renamed branch keeps its
 * database, else the name its branch derives — and the link to record on it; the
 * same resolution the CLIs use. Refuses a detached HEAD, and another database than the one the user was `asked` about.
 */
async function resolveActionDb(
  deps: RunActionDeps,
  worktreePath: string,
  asked?: string
): Promise<{ dbName: string; link: WorktreeLink | null }> {
  const branch = await resolveWorktreeBranch(worktreePath, deps.getBranchForPath);
  const found = await worktreeDbAt(deps.ctx, worktreePath, branch, { readState: deps.linkState });
  if (asked !== undefined && asked !== found.dbName) {
    throw new RefusalError(`${worktreePath} is on ${branch} now, whose database is "${found.dbName}" and not "${asked}" — try again`, {
      code: "CHANGED_MEANWHILE",
    });
  }
  return found;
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
    throw new RefusalError(`refusing ${request.kind} for "${request.worktreePath}" — not a worktree of this project`, {
      code: "WRONG_CHECKOUT",
    });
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
  const { ctx } = deps;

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
      if (!request.dbName || !isBackupDbName(request.dbName, ctx.naming)) {
        throw new Error("dropBackup requires a valid backup database name");
      }
      await ops.dropBackupDb(ctx, request.dbName);
      break;
    }
    case "restoreBackup": {
      if (!request.dbName || !isBackupDbName(request.dbName, ctx.naming)) {
        throw new Error("restoreBackup requires a valid backup database name");
      }
      await ops.restoreBackupDb(ctx, request.dbName, await deps.getMainWorktreeRoot());
      break;
    }
    case "create":
    case "ensure": {
      const worktreePath = await requireProjectWorktree(deps, request, `${request.kind} requires a worktree`);
      const { dbName, link } = await resolveActionDb(deps, worktreePath, request.dbName);
      const outcome = await ops.provisionWorktreeDb(ctx, dbName, {
        connectionStringForDb: deps.connectionStringForDb,
        destructive: request.kind === "create",
        injection: deps.injection,
        link: link ?? undefined,
        shadowDb: deps.provisioning.shadowDb,
        worktreePath,
      });
      onEvent({ type: "log", data: `connection string: ${redactConnectionString(outcome.connectionString)}` });
      break;
    }
    case "drop": {
      const worktreePath = await requireProjectWorktree(deps, request, "drop requires a worktree");
      const { dbName } = await resolveActionDb(deps, worktreePath, request.dbName);
      await ops.dropWorktreeDb(ctx, dbName);
      break;
    }
    case "dropOrphan": {
      if (!request.dbName || !isWorktreeCloneDbName(request.dbName, ctx.naming)) {
        throw new Error("dropOrphan requires a worktree-clone database name");
      }
      const doubt = (await currentLeftOver(deps, ops)).get(request.dbName);
      if (doubt && (doubt.reason === "unknown" || request.acceptDoubt !== true)) {
        throw new RefusalError(`refusing to drop "${request.dbName}" — it may still be in use: ${doubt.message}`, { code: "IN_USE" });
      }
      if (doubt === undefined) {
        throw new RefusalError(`refusing to drop "${request.dbName}" — a live worktree claims it (it is not orphaned)`, { code: "IN_USE" });
      }
      if (request.unattended && (await readDbMeta(ctx.connector, request.dbName)).leftBehind !== undefined) {
        throw new RefusalError(`keeping "${request.dbName}" — it has rows that its last merge left only there`, { code: "IN_USE" });
      }
      await ops.dropWorktreeDb(ctx, request.dbName);
      break;
    }
    case "sweepOrphans": {
      const orphans = [...(await currentLeftOver(deps, ops))].flatMap(([name, doubt]) => (doubt === null ? [name] : []));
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
      const { dbName } = await resolveActionDb(deps, worktreePath, request.dbName);
      const mainWorktreePath = await deps.getMainWorktreeRoot();
      const what = { source: dbName, worktreePath };
      await ops.promoteWorktreeDb(ctx, await promoteRequest(ctx.migrations, mainWorktreePath, what, deps.resolveOriginMigrations));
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
      const command = ctx.migrations.migrateCommand;
      if (!command) {
        throw new Error("no migration command configured for this project");
      }
      const connectionString = deps.connectionStringForDb(ctx.naming.baseDbName);
      await runMigrateCommand({ command, connectionString, cwd: worktreePath, onEvent, signal });
      onEvent({ type: "log", data: "migrations applied — refreshing snapshot…" });
      ctx.onSnapshotRebuildStart?.();
      await ops.refreshSnapshot(ctx);
      break;
    }
    default:
      throw new Error(`unknown action: ${(request as ActionRequest).kind}`);
  }

  onEvent({ type: "exit", data: "0" });
}
