/**
 * Single entry point for running a project action, shared by the window (via the
 * action:run IPC handler) and the tray. Extracted from the old inline ipc.ts handler so
 * both surfaces build identical `RunActionDeps`, share ONE in-flight/cancel registry, and
 * fire native notifications on completion regardless of where the action was triggered.
 */
import type { OnEvent } from "@pg-worktrees/core/pg-ports";
import type { ActionRequest, ActionResult } from "../shared/domain";
import { type RunActionDeps, runAction } from "./actions";
import { getBranchForPath, getMainWorktreeRoot } from "./git";
import { buildMigrationAdapter } from "./migration-factory";
import { notifyOpResult } from "./notifications";
import { connectionStringForDb, createConnector, serverMajorVersion } from "./pg-client";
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

export async function runProjectAction({ projectId, runId, request, onEvent }: RunProjectActionArgs): Promise<ActionResult> {
  const project = getConfigStore().get(projectId);
  if (!project) {
    const error = `project not found: ${projectId}`;
    onEvent({ type: "error", data: error });
    onEvent({ type: "exit", data: "1" });
    return { code: 1, error };
  }

  const connectionString = project.baseConnectionString;
  const controller = new AbortController();
  runControllers.set(runId, controller);

  const connector = createConnector(connectionString);
  // Match the bundled pg_dump/pg_restore to the server's major (version-skewed
  // tools break restores, e.g. pg_restore 18's SET transaction_timeout on a v16 server).
  const serverMajor = await serverMajorVersion(connector);

  try {
    // Built inside the try: createPgToolRunner throws when no pg tools are bundled,
    // and that must surface as an action error, not an unhandled IPC rejection.
    const deps: RunActionDeps = {
      naming: project.naming,
      injection: project.injection,
      connector,
      tools: createPgToolRunner(connectionString, controller.signal, serverMajor),
      adapter: buildMigrationAdapter(project.migration),
      getBranchForPath,
      getMainWorktreeRoot: () => getMainWorktreeRoot(project.repoDir),
      connectionStringForDb: (database) => connectionStringForDb(connectionString, database),
    };
    await runAction(deps, request, onEvent, controller.signal);
    notifyOpResult(request.kind, 0);
    return { code: 0 };
  } catch (error) {
    const message = error instanceof Error ? error.message : "action failed";
    onEvent({ type: "error", data: message });
    onEvent({ type: "exit", data: "1" });
    notifyOpResult(request.kind, 1);
    return { code: 1, error: message };
  } finally {
    runControllers.delete(runId);
  }
}
