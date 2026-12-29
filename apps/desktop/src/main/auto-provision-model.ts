/**
 * Pure planning for the auto-provision backstop (tray-model pattern: pure model,
 * thin service wiring in auto-provision-service.ts).
 *
 * Given a freshly-pushed topology graph and the project's provisioning settings,
 * decide which worktrees to `ensure` (DB-less ones the hooks missed) and which
 * orphaned databases to drop. Retry discipline lives here: the service only wakes
 * on change-gated topology pushes, and this model additionally caps attempts and
 * enforces a cooldown so unrelated graph churn (connection counts, sizes) can't
 * hot-loop a failing action. After MAX_ATTEMPTS a subject is parked until the app
 * restarts or the situation resolves — the failure notifications have already
 * said why.
 */

import type { ActionResult, InjectionSettings, ProvisioningSettings, TopologyGraph } from "../shared/domain";
import type { NotificationSpec } from "./notifications";

interface AttemptRecord {
  attempts: number;
  lastAt: number;
}

/** Keyed `ensure:<worktreePath>` / `drop:<dbName>`. */
export type AttemptState = Record<string, AttemptRecord>;

interface AutoProvisionPlan {
  /** Orphan database names to drop (provenance-gated, pins respected). */
  drops: string[];
  /** Worktree paths to ensure. */
  ensures: string[];
  nextState: AttemptState;
}

export const MAX_ATTEMPTS = 3;
export const COOLDOWN_MS = 5 * 60_000;
/** Drops are one-shot: a failed drop parks until the orphan disappears (or restart). */
const MAX_DROP_ATTEMPTS = 1;

function ensureKey(worktreePath: string): string {
  return `ensure:${worktreePath}`;
}

function dropKey(dbName: string): string {
  return `drop:${dbName}`;
}

function eligible(state: AttemptState, key: string, maxAttempts: number, nowMs: number): boolean {
  const record = state[key];

  if (!record) {
    return true;
  }

  return record.attempts < maxAttempts && nowMs - record.lastAt >= COOLDOWN_MS;
}

/** The worktrees that need a database. */
function pathsToEnsure({ snapshot, worktrees }: TopologyGraph, { autoEnsure }: ProvisioningSettings): string[] {
  if (!autoEnsure || !snapshot?.exists) {
    return [];
  }

  // Never auto-write over a slug collision: two live branches share this DB
  // name, and which one "owns" it is a human decision.
  return worktrees.filter((wt) => !wt.dbExists && wt.branch && wt.slugCollisionBranches.length === 0).map((wt) => wt.path);
}

/** The orphaned databases that may go. */
function namesToDrop({ orphans }: TopologyGraph, { autoDrop }: ProvisioningSettings): string[] {
  if (!autoDrop) {
    return [];
  }

  // Provenance-gated: only databases this tool cloned (meta.clonedAt), never
  // pinned ones, nor ones with rows that a merge left only there.
  const droppable = orphans.filter(({ meta }) => !meta.protectedAt && meta.clonedAt && meta.leftBehind === undefined);
  const names = new Set(droppable.map(({ name }) => name));

  // dropWorktreeDb drops a parent's shadow alongside it, so a shadow whose
  // parent is also being dropped is excluded to avoid a doomed second drop
  // against an already-gone database.
  return droppable.filter(({ meta }) => meta.shadowOf === undefined || !names.has(meta.shadowOf)).map(({ name }) => name);
}

export function planAutoProvision(
  graph: TopologyGraph,
  settings: ProvisioningSettings,
  state: AttemptState,
  nowMs: number
): AutoProvisionPlan {
  // An unreachable graph says nothing about what still needs doing — plan nothing
  // and keep the attempt history intact.
  if (!graph.reachable) {
    return { ensures: [], drops: [], nextState: state };
  }

  const nextState: AttemptState = {};

  /** Whether to try `key` now. Records are only kept for what is still unresolved. */
  const isDue = (key: string, maxAttempts: number): boolean => {
    const isEligible = eligible(state, key, maxAttempts, nowMs);

    if (isEligible) {
      nextState[key] = { attempts: (state[key]?.attempts ?? 0) + 1, lastAt: nowMs };
    } else {
      nextState[key] = state[key];
    }

    return isEligible;
  };

  const ensures = pathsToEnsure(graph, settings).filter((path) => isDue(ensureKey(path), MAX_ATTEMPTS));
  const drops = namesToDrop(graph, settings).filter((name) => isDue(dropKey(name), MAX_DROP_ATTEMPTS));

  return { ensures, drops, nextState };
}

// ---------------------------------------------------------------------------
// Notification copy for auto runs (pure, so it is tested with the planner)
// ---------------------------------------------------------------------------

/**
 * Success copy is deliberately outcome-neutral ("ready", not "cloned") — an
 * ensure may have been a no-op env repair of an existing database. Failures
 * always notify: an invisible broken backstop is worse than none.
 */
export function ensureNotification(
  settings: ProvisioningSettings,
  injection: InjectionSettings,
  branchLabel: string
): (result: ActionResult) => NotificationSpec | null {
  const target = injection.mode === "file" && injection.targetFile ? injection.targetFile : null;

  return (result) => {
    if (result.code === 0) {
      return settings.notifyOnSuccess ? { title: "Database ready", body: `${branchLabel}${target ? ` — ${target} updated` : ""}.` } : null;
    }

    return { title: "Auto-provision failed", body: `${branchLabel}: ${result.error ?? "unknown error"}` };
  };
}

/** Auto-drop notifies on BOTH outcomes — a deletion must never be silent. */
export function dropNotification(dbName: string): (result: ActionResult) => NotificationSpec | null {
  return (result) =>
    result.code === 0
      ? { title: "Database dropped", body: `${dbName} — its worktree was removed.` }
      : { title: "Auto-drop failed", body: `${dbName}: ${result.error ?? "unknown error"}` };
}
