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
import { shadowDbNameFor } from "@branchkit/core/worktree-naming";

import type { ActionResult, InjectionSettings, ProvisioningSettings, TopologyGraph } from "../shared/domain";
import type { NotificationSpec } from "./notifications";

export interface AttemptRecord {
  attempts: number;
  lastAt: number;
}

/** Keyed `ensure:<worktreePath>` / `drop:<dbName>`. */
export type AttemptState = Record<string, AttemptRecord>;

export interface AutoProvisionPlan {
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

  const ensures: string[] = [];
  const drops: string[] = [];
  const nextState: AttemptState = {};

  // Carry forward only records whose subject is still unresolved; success (DB now
  // exists / orphan gone) prunes automatically.
  const stillPending = new Set<string>();

  if (settings.autoEnsure && graph.snapshot?.exists) {
    for (const wt of graph.worktrees) {
      // Never auto-write over a slug collision: two live branches share this DB
      // name, and which one "owns" it is a human decision.
      if (wt.dbExists || !wt.branch || wt.slugCollisionBranches.length > 0) {
        continue;
      }
      const key = ensureKey(wt.path);
      stillPending.add(key);
      if (eligible(state, key, MAX_ATTEMPTS, nowMs)) {
        ensures.push(wt.path);
        nextState[key] = { attempts: (state[key]?.attempts ?? 0) + 1, lastAt: nowMs };
      }
    }
  }

  if (settings.autoDrop) {
    // Provenance-gated: only databases this tool cloned (meta.clonedAt), never
    // pinned ones, nor ones with rows that a merge left only there.
    // dropWorktreeDb drops a parent's shadow alongside it, so a shadow whose
    // parent is also being dropped is excluded to avoid a doomed second drop
    // against an already-gone database.
    const droppable = graph.orphans.filter(
      (orphan) => !orphan.meta.protectedAt && orphan.meta.clonedAt && orphan.meta.leftBehind === undefined
    );
    const droppableNames = new Set(droppable.map((o) => o.name));
    for (const orphan of droppable) {
      if (shadowParentOf(orphan.name, droppableNames) !== null) {
        continue;
      }
      const key = dropKey(orphan.name);
      stillPending.add(key);
      if (eligible(state, key, MAX_DROP_ATTEMPTS, nowMs)) {
        drops.push(orphan.name);
        nextState[key] = { attempts: (state[key]?.attempts ?? 0) + 1, lastAt: nowMs };
      }
    }
  }

  // Keep parked/cooling records for subjects still pending (not re-planned this round).
  for (const [key, record] of Object.entries(state)) {
    if (stillPending.has(key) && !(key in nextState)) {
      nextState[key] = record;
    }
  }

  return { ensures, drops, nextState };
}

/** The droppable parent whose shadow name equals `name`, if any. */
function shadowParentOf(name: string, candidates: Set<string>): string | null {
  for (const candidate of candidates) {
    if (candidate !== name && shadowDbNameFor(candidate) === name) {
      return candidate;
    }
  }
  return null;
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
