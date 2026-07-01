/**
 * Single entry point for running a project action, shared by the window (via the
 * action:run IPC handler) and the tray. Extracted from the old inline ipc.ts handler so
 * both surfaces build identical `RunActionDeps`, share ONE in-flight/cancel registry, and
 * fire native notifications on completion regardless of where the action was triggered.
 */
import type { OnEvent } from "@pg-worktrees/core/pg-ports";
import type { ActionRequest } from "../shared/domain";
import { type RunActionDeps, runAction } from "./actions";
import { getBranchForPath, getMainWorktreeRoot } from "./git";
import { buildMigrationAdapter } from "./migration-factory";
import { notifyOpResult } from "./notifications";
import { connectionStringForDb, createConnector } from "./pg-client";
import { createPgToolRunner } from "./pg-tools";
import { getConfigStore } from "./store";

/** Per-run AbortControllers so an action can be cancelled from either surface. */
const runControllers = new Map<string, AbortController>();

/** True while any action is running — the tray disables destructive items while busy. */
export function isBusy(): boolean {
  return runControllers.size > 0;
}

export function cancel(runId: string): void {
  runControllers.get(runId)?.abort();
}

export interface RunProjectActionArgs {
  /** Progress sink: the renderer's per-run channel, or a tray listener. */
  onEvent: OnEvent;
  projectId: string;
  request: ActionRequest;
  runId: string;
}

export async function runProjectAction({ projectId, runId, request, onEvent }: RunProjectActionArgs): Promise<0 | 1> {
  const project = getConfigStore().get(projectId);
  if (!project) {
    onEvent({ type: "error", data: `project not found: ${projectId}` });
    onEvent({ type: "exit", data: "1" });
    return 1;
  }

  const connectionString = project.baseConnectionString;
  const controller = new AbortController();
  runControllers.set(runId, controller);

  const deps: RunActionDeps = {
    naming: project.naming,
    injection: project.injection,
    connector: createConnector(connectionString),
    tools: createPgToolRunner(connectionString, controller.signal),
    adapter: buildMigrationAdapter(project.migration),
    getBranchForPath,
    getMainWorktreeRoot: () => getMainWorktreeRoot(project.repoDir),
    connectionStringForDb: (database) => connectionStringForDb(connectionString, database),
  };

  try {
    await runAction(deps, request, onEvent, controller.signal);
    notifyOpResult(request.kind, 0);
    return 0;
  } catch (error) {
    onEvent({ type: "error", data: error instanceof Error ? error.message : "action failed" });
    onEvent({ type: "exit", data: "1" });
    notifyOpResult(request.kind, 1);
    return 1;
  } finally {
    runControllers.delete(runId);
  }
}
