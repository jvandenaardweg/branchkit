/**
 * The poll backstop: consume the same topology pushes the tray does and act on
 * what they reveal — a worktree without a database (opt-in autoEnsure; hooks are
 * the primary path, this catches the ones that never fired) and orphaned
 * databases (opt-in autoDrop). Planning/retry discipline is the pure model; this
 * module is only wiring.
 *
 * Inherent scope: the single poll watches the ACTIVE project only, so the
 * backstop does too (documented in the settings hint).
 */
import type { TopologyUpdate } from "../shared/api";
import type { ProjectConfig, WorktreeNode } from "../shared/domain";
import * as actionService from "./action-service";
import { type AttemptState, planAutoProvision } from "./auto-provision-model";
import type { NotificationSpec } from "./notifications";
import { getConfigStore } from "./store";
import * as topologyService from "./topology-service";

let attemptState: AttemptState = {};
let running = false;
let runCounter = 0;

function envTargetLabel(project: ProjectConfig): string | null {
  return project.injection.mode === "file" && project.injection.targetFile ? project.injection.targetFile : null;
}

function ensureNotification(project: ProjectConfig, wt: WorktreeNode | undefined, worktreePath: string) {
  const branch = wt?.branch ?? worktreePath;
  return (result: { code: 0 | 1; error?: string }): NotificationSpec | null => {
    if (result.code === 0) {
      if (!project.provisioning.notifyOnSuccess) {
        return null;
      }
      const target = envTargetLabel(project);
      return { title: "Database ready", body: `${branch} — cloned from the snapshot${target ? `; ${target} updated` : ""}.` };
    }
    // Failures always notify — an invisible broken backstop is worse than none.
    return { title: "Auto-provision failed", body: `${branch}: ${result.error ?? "unknown error"}` };
  };
}

function dropNotification(dbName: string) {
  return (result: { code: 0 | 1; error?: string }): NotificationSpec | null =>
    result.code === 0
      ? { title: "Database dropped", body: `${dbName} — its worktree was removed.` }
      : { title: "Auto-drop failed", body: `${dbName}: ${result.error ?? "unknown error"}` };
}

async function handleUpdate(update: TopologyUpdate): Promise<void> {
  const project = getConfigStore().get(update.projectId);
  if (!project || (!project.provisioning.autoEnsure && !project.provisioning.autoDrop)) {
    return;
  }
  // One auto-run at a time, and never while a user-initiated action is in flight;
  // the post-run refresh (and every future push) re-plans whatever was skipped.
  if (running || actionService.isBusy()) {
    return;
  }

  const plan = planAutoProvision(update.graph, project.provisioning, attemptState, Date.now());
  attemptState = plan.nextState;
  if (plan.ensures.length === 0 && plan.drops.length === 0) {
    return;
  }

  running = true;
  try {
    for (const worktreePath of plan.ensures) {
      runCounter += 1;
      await actionService.runProjectAction({
        projectId: update.projectId,
        runId: `auto_${runCounter}`,
        request: { kind: "ensure", worktreePath },
        onEvent: () => {},
        notify: ensureNotification(
          project,
          update.graph.worktrees.find((wt) => wt.path === worktreePath),
          worktreePath
        ),
      });
    }
    for (const dbName of plan.drops) {
      runCounter += 1;
      await actionService.runProjectAction({
        projectId: update.projectId,
        runId: `auto_${runCounter}`,
        request: { kind: "dropOrphan", dbName },
        onEvent: () => {},
        notify: dropNotification(dbName),
      });
    }
  } finally {
    running = false;
    // Land the new reality (dbExists flips, orphans gone) through the normal push.
    topologyService.refreshNow();
  }
}

/** Wire the backstop to topology pushes. Returns an unsubscribe (tests / shutdown). */
export function startAutoProvisionService(): () => void {
  return topologyService.subscribe((update) => {
    void handleUpdate(update);
  });
}
