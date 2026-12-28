/**
 * Single entry point for running a project action, shared by the window (via the
 * action:run IPC handler) and the tray. Extracted from the old inline ipc.ts handler so
 * both surfaces build identical `RunActionDeps`, share ONE in-flight/cancel registry, and
 * fire native notifications on completion regardless of where the action was triggered.
 *
 * Factory-over-ports like topology-service: `createActionService(ports)` takes every
 * side-effecting collaborator, and the module-level default instance below wires the
 * real ones — so tests inject fakes instead of module-mocking, and call sites keep
 * `import * as actionService`.
 */
import type { OnEvent } from "@branchkit/core/pg-ports";
import type { WorktreeOpsContext } from "@branchkit/core/worktree-ops";
import { type FetchOriginResult, getBranchForPath, getMainWorktreeRoot, type WorktreeInfo } from "@branchkit/node/git";
import { connectionStringForDb, type DisposableConnector } from "@branchkit/node/pg-client";
import { listWorktreesWithTokens } from "@branchkit/node/worktree-link";
import { createWorktreeOpsContext, type WorktreeOpsContextOptions } from "@branchkit/node/worktree-ops-factory";

import { type ActionKind, type ActionRequest, type ActionResult, type ProjectConfig, snapshotRebuildKind } from "../shared/domain";
import { type RunActionDeps, runAction } from "./actions";
import { clearAppliedMigrationsCache } from "./applied-migrations-cache";
import { invalidateDataDiffCache } from "./data-diff";
import * as fetchService from "./fetch-service";
import { type NotificationSpec, notificationFor, showNotification } from "./notifications";
import { pgRootDir } from "./pg-tools";
import { snapshotRuns } from "./snapshot-run-state";
import { getConfigStore } from "./store";
import * as topologyService from "./topology-service";

/** One in-flight run: its AbortController plus enough identity to detect conflicts. */
interface RegisteredRun {
  controller: AbortController;
  kind: ActionKind;
  projectId: string;
}

/**
 * fetchOrigin is git-only: it touches no database and never takes .git/index.lock, so it
 * is exempt from the per-project mutex, the Postgres probe, and the busy flag.
 */
function isGitOnly(kind: ActionKind): boolean {
  return kind === "fetchOrigin";
}

/** Close a run's event stream as failed: the error line, then a non-zero exit. */
function emitFailure(onEvent: OnEvent, message: string): void {
  onEvent({ type: "error", data: message });
  onEvent({ type: "exit", data: "1" });
}

/** Every side-effecting collaborator the service orchestrates — injectable for tests. */
export interface ActionServicePorts {
  clearAppliedMigrationsCache(): void;
  connectionStringForDb(connectionString: string, database: string): string;
  /** The shared composition root (@branchkit/node worktree-ops-factory). */
  createOpsContext(opts: WorktreeOpsContextOptions): { connector: DisposableConnector; ctx: WorktreeOpsContext };
  /** The fetch-service's fetch+record, so manual failures feed the same quiet hint as background ones. */
  fetchOriginForProject(projectId: string, repoDir: string): Promise<FetchOriginResult>;
  getBranchForPath(worktreePath: string): Promise<string | null>;
  getMainWorktreeRoot(repoDir: string): Promise<string>;
  getProject(id: string): ProjectConfig | null;
  invalidateDataDiffCache(projectId: string): void;
  /** The repo's live worktrees, each with its link token. */
  listWorktrees(repoDir: string): Promise<Array<WorktreeInfo & { token?: string | null }>>;
  notificationFor(kind: ActionKind, code: number): NotificationSpec | null;
  /** Root of the app-bundled pg tools (electron-resolved). */
  pgRootDir(): string;
  refreshTopology(): void;
  runAction(deps: RunActionDeps, request: ActionRequest, onEvent: OnEvent, signal: AbortSignal): Promise<void>;
  showNotification(spec: NotificationSpec | null): void;
  snapshotRuns: Pick<typeof snapshotRuns, "fail" | "start" | "succeed">;
}

export interface RunProjectActionArgs {
  /**
   * Overrides the default per-kind completion notification (auto-provision runs
   * bring their own copy). Return null to stay silent for that outcome.
   */
  notify?: (result: ActionResult) => NotificationSpec | null;
  /** Progress sink: the renderer's per-run channel, or a tray listener. */
  onEvent: OnEvent;
  projectId: string;
  request: ActionRequest;
  runId: string;
}

export interface ActionService {
  cancel(runId: string): void;
  /** True while any conflicting action is running (fetchOrigin never counts) — the tray disables destructive items while busy. */
  isBusy(): boolean;
  runProjectAction(args: RunProjectActionArgs): Promise<ActionResult>;
}

export function createActionService(ports: ActionServicePorts): ActionService {
  /** Per-run registry so an action can be cancelled from either surface and conflicting runs refused. */
  const runControllers = new Map<string, RegisteredRun>();

  async function runProjectActionImpl({ projectId, runId, request, onEvent, notify }: RunProjectActionArgs): Promise<ActionResult> {
    const notifier = notify ?? ((result: ActionResult) => ports.notificationFor(request.kind, result.code));
    const project = ports.getProject(projectId);

    if (!project) {
      const error = `project not found: ${projectId}`;

      emitFailure(onEvent, error);

      return { code: 1, error };
    }

    // Mutual exclusion, per project: dump/restore-based actions rewrite base/snapshot, so
    // two concurrent runs against the same project (window + tray + auto-provision are
    // independent entry points) could interleave destructively. Refuse — never queue — so
    // a destructive op can't fire later than the user expects. Other projects may run.
    // fetchOrigin is exempt in BOTH directions: a git fetch touches no database and never
    // takes .git/index.lock, so it can neither corrupt a running DB action nor be corrupted
    // by one — and a hung fetch (up to 120s) must not block a promote, or vice versa.
    const conflict = isGitOnly(request.kind)
      ? undefined
      : [...runControllers.values()].find((run) => run.projectId === projectId && !isGitOnly(run.kind));

    if (conflict) {
      const error = `another action (${conflict.kind}) is already running for this project — wait for it to finish`;

      emitFailure(onEvent, error);
      const result: ActionResult = { code: 1, error };

      ports.showNotification(notifier(result));

      return result;
    }

    const connectionString = project.baseConnectionString;
    const controller = new AbortController();

    runControllers.set(runId, { controller, kind: request.kind, projectId });

    // Pre-abort any running data-diff compute: a promote/drop terminates its
    // connections mid-query, and an early abort reads as a clean cancellation
    // instead of a raw server error. The finally below clears the cache again
    // because the action just changed what the diff was computed against.
    ports.invalidateDataDiffCache(projectId);

    // Snapshot-rebuilding actions drop + recreate the snapshot DB; record the run so
    // every topology consumer renders a truthful pending/failed snapshot (the catalog
    // alone would show it as missing mid-rebuild), and re-push immediately — the poll
    // is 8s. Which kinds qualify is decided once, in snapshotRebuildKind.
    const rebuildKind = snapshotRebuildKind(request.kind);

    if (rebuildKind) {
      // Promote carries its source so the canvas can animate worktree → base.
      ports.snapshotRuns.start(projectId, rebuildKind, runId, request.kind === "promote" ? request.worktreePath : undefined);
      ports.refreshTopology();
    }

    // Flipped by core the moment the snapshot DB is actually dropped for rebuild.
    // Failures before that (connection probe, promote safety refusals, a promote dying
    // while replacing base) leave the snapshot intact — they must not be recorded as a
    // failed snapshot rebuild; the activity log + notification carry them instead.
    let snapshotMutationStarted = false;

    // Maintenance-pooled for the run's lifetime: a promote's ~13 postgres-DB
    // micro-steps reuse one connection (worktree/base DBs still connect fresh per
    // call); the finally below tears the pool down so nothing stays parked
    // between actions. The lazy runner inside defers the version probe +
    // createPgToolRunnerAt (which throws when no pg tools are bundled) to the first
    // dumpRestore — that happens inside runAction below, so it still surfaces as an
    // action error, not an unhandled IPC rejection.
    const { connector, ctx } = ports.createOpsContext({
      connectionString,
      migration: project.migration,
      naming: project.naming,
      onEvent,
      onSnapshotRebuildStart: () => {
        snapshotMutationStarted = true;
      },
      pool: { idleTimeoutMillis: 5000 },
      tools: { pgRootDir: ports.pgRootDir(), signal: controller.signal },
    });

    try {
      // Renderer/tray reachability is a poll-interval snapshot, so a click can race a
      // dying server. Probe before doing any work: the failure is then the connector's
      // friendly connect error, not raw pg_dump/pg_restore stderr mid-action.
      // fetchOrigin is git-only and must keep working with Postgres down — no probe.
      if (!isGitOnly(request.kind)) {
        await connector.withClient("postgres", async (client) => {
          await client.query("SELECT 1;");
        });
      }

      const deps: RunActionDeps = {
        ctx,
        injection: project.injection,
        provisioning: project.provisioning,
        getBranchForPath: ports.getBranchForPath,
        getMainWorktreeRoot: () => ports.getMainWorktreeRoot(project.repoDir),
        listWorktrees: () => ports.listWorktrees(project.repoDir),
        connectionStringForDb: (database) => ports.connectionStringForDb(connectionString, database),
        fetchOrigin: () => ports.fetchOriginForProject(project.id, project.repoDir),
      };

      await ports.runAction(deps, request, onEvent, controller.signal);

      if (rebuildKind) {
        ports.snapshotRuns.succeed(projectId, runId);
      }

      const result: ActionResult = { code: 0 };

      ports.showNotification(notifier(result));

      return result;
    } catch (error) {
      const message = error instanceof Error ? error.message : "action failed";

      if (rebuildKind) {
        if (snapshotMutationStarted) {
          ports.snapshotRuns.fail(projectId, runId, message);
        } else {
          // Nothing touched the snapshot — clear the pending state instead of pinning a
          // false "rebuild failed" on it for the rest of the session.
          ports.snapshotRuns.succeed(projectId, runId);
        }
      }

      emitFailure(onEvent, message);
      const result: ActionResult = { code: 1, error: message };

      ports.showNotification(notifier(result));

      return result;
    } finally {
      runControllers.delete(runId);
      await connector.end().catch(() => {});
      ports.invalidateDataDiffCache(projectId);
      // Success AND failure: even a failed promote may have mutated databases,
      // so the poll must requery applied migrations instead of serving its TTL cache.
      ports.clearAppliedMigrationsCache();

      if (rebuildKind) {
        ports.refreshTopology();
      }
    }
  }

  return {
    cancel: (runId) => runControllers.get(runId)?.controller.abort(),
    // fetchOrigin doesn't count as busy: it conflicts with nothing (see the mutex
    // exemption above), so it must not disable tray items, defer an update install,
    // or pause the auto-provision backstop for up to its 120s runtime.
    isBusy: () => [...runControllers.values()].some((run) => !isGitOnly(run.kind)),
    runProjectAction: runProjectActionImpl,
  };
}

// The default instance over the real collaborators. getProject defers the store
// lookup to call time (the store is initialized during app startup).
const defaultService = createActionService({
  clearAppliedMigrationsCache,
  connectionStringForDb,
  createOpsContext: createWorktreeOpsContext,
  fetchOriginForProject: (projectId, repoDir) => fetchService.fetchOriginForProject(projectId, repoDir),
  getBranchForPath,
  getMainWorktreeRoot,
  getProject: (id) => getConfigStore().get(id),
  invalidateDataDiffCache,
  listWorktrees: listWorktreesWithTokens,
  notificationFor,
  pgRootDir,
  refreshTopology: () => topologyService.refreshNow(),
  runAction,
  showNotification,
  snapshotRuns,
});

export function isBusy(): boolean {
  return defaultService.isBusy();
}

export function cancel(runId: string): void {
  defaultService.cancel(runId);
}

export function runProjectAction(args: RunProjectActionArgs): Promise<ActionResult> {
  return defaultService.runProjectAction(args);
}
