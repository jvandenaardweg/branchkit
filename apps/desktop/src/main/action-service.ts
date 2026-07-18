/**
 * Single entry point for running a project action, shared by the window (via the
 * action:run IPC handler) and the tray. Extracted from the old inline ipc.ts handler so
 * both surfaces build identical `RunActionDeps`, share ONE in-flight/cancel registry, and
 * fire native notifications on completion regardless of where the action was triggered.
 */
import type { OnEvent } from "@branchkit/core/pg-ports";
import { getBranchForPath, getMainWorktreeRoot, listWorktrees } from "@branchkit/node/git";
import { connectionStringForDb } from "@branchkit/node/pg-client";
import { createWorktreeOpsContext } from "@branchkit/node/worktree-ops-factory";

import { type ActionKind, type ActionRequest, type ActionResult, snapshotRebuildKind } from "../shared/domain";
import { type RunActionDeps, runAction } from "./actions";
import { clearAppliedMigrationsCache } from "./applied-migrations-cache";
import { invalidateDataDiffCache } from "./data-diff";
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
  worktreePath?: string;
}

/** Per-run registry so an action can be cancelled from either surface and conflicting runs refused. */
const runControllers = new Map<string, RegisteredRun>();

/** True while any action is running — the tray disables destructive items while busy. */
export function isBusy(): boolean {
  return runControllers.size > 0;
}

export function cancel(runId: string): void {
  runControllers.get(runId)?.controller.abort();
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

export async function runProjectAction({ projectId, runId, request, onEvent, notify }: RunProjectActionArgs): Promise<ActionResult> {
  const notifier = notify ?? ((result: ActionResult) => notificationFor(request.kind, result.code));
  const project = getConfigStore().get(projectId);
  if (!project) {
    const error = `project not found: ${projectId}`;
    onEvent({ type: "error", data: error });
    onEvent({ type: "exit", data: "1" });
    return { code: 1, error };
  }

  // Mutual exclusion, per project: dump/restore-based actions rewrite base/snapshot, so
  // two concurrent runs against the same project (window + tray + auto-provision are
  // independent entry points) could interleave destructively. Refuse — never queue — so
  // a destructive op can't fire later than the user expects. Other projects may run.
  const conflict = [...runControllers.values()].find((run) => run.projectId === projectId);
  if (conflict) {
    const error = `another action (${conflict.kind}) is already running for this project — wait for it to finish`;
    onEvent({ type: "error", data: error });
    onEvent({ type: "exit", data: "1" });
    const result: ActionResult = { code: 1, error };
    showNotification(notifier(result));
    return result;
  }

  const connectionString = project.baseConnectionString;
  const controller = new AbortController();
  runControllers.set(runId, { controller, kind: request.kind, projectId, worktreePath: request.worktreePath });

  // Pre-abort any running data-diff compute: a promote/drop terminates its
  // connections mid-query, and an early abort reads as a clean cancellation
  // instead of a raw server error. The finally below clears the cache again
  // because the action just changed what the diff was computed against.
  invalidateDataDiffCache(projectId);

  // Snapshot-rebuilding actions drop + recreate the snapshot DB; record the run so
  // every topology consumer renders a truthful pending/failed snapshot (the catalog
  // alone would show it as missing mid-rebuild), and re-push immediately — the poll
  // is 8s. Which kinds qualify is decided once, in snapshotRebuildKind.
  const rebuildKind = snapshotRebuildKind(request.kind);
  if (rebuildKind) {
    // Promote carries its source so the canvas can animate worktree → base.
    snapshotRuns.start(projectId, rebuildKind, runId, request.kind === "promote" ? request.worktreePath : undefined);
    topologyService.refreshNow();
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
  const { connector, ctx } = createWorktreeOpsContext({
    connectionString,
    migration: project.migration,
    naming: project.naming,
    onEvent,
    onSnapshotRebuildStart: () => {
      snapshotMutationStarted = true;
    },
    pool: { idleTimeoutMillis: 5000 },
    tools: { pgRootDir: pgRootDir(), signal: controller.signal },
  });

  try {
    // Renderer/tray reachability is a poll-interval snapshot, so a click can race a
    // dying server. Probe before doing any work: the failure is then the connector's
    // friendly connect error, not raw pg_dump/pg_restore stderr mid-action.
    await connector.withClient("postgres", async (client) => {
      await client.query("SELECT 1;");
    });
    const deps: RunActionDeps = {
      naming: project.naming,
      injection: project.injection,
      provisioning: project.provisioning,
      connector,
      tools: ctx.tools,
      adapter: ctx.migrations,
      getBranchForPath,
      getMainWorktreeRoot: () => getMainWorktreeRoot(project.repoDir),
      listWorktrees: () => listWorktrees(project.repoDir),
      connectionStringForDb: (database) => connectionStringForDb(connectionString, database),
      onSnapshotRebuildStart: ctx.onSnapshotRebuildStart,
    };
    await runAction(deps, request, onEvent, controller.signal);
    if (rebuildKind) {
      snapshotRuns.succeed(projectId, runId);
    }
    const result: ActionResult = { code: 0 };
    showNotification(notifier(result));
    return result;
  } catch (error) {
    const message = error instanceof Error ? error.message : "action failed";
    if (rebuildKind) {
      if (snapshotMutationStarted) {
        snapshotRuns.fail(projectId, runId, message);
      } else {
        // Nothing touched the snapshot — clear the pending state instead of pinning a
        // false "rebuild failed" on it for the rest of the session.
        snapshotRuns.succeed(projectId, runId);
      }
    }
    onEvent({ type: "error", data: message });
    onEvent({ type: "exit", data: "1" });
    const result: ActionResult = { code: 1, error: message };
    showNotification(notifier(result));
    return result;
  } finally {
    runControllers.delete(runId);
    await connector.end().catch(() => {});
    invalidateDataDiffCache(projectId);
    // Success AND failure: even a failed promote may have mutated databases,
    // so the poll must requery applied migrations instead of serving its TTL cache.
    clearAppliedMigrationsCache();
    if (rebuildKind) {
      topologyService.refreshNow();
    }
  }
}
