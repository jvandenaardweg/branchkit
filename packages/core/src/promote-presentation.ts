/**
 * Framework-agnostic presentation logic for migration/promote/drift status.
 *
 * These are pure functions mapping a {@link MigrationAssessment} or snapshot drift
 * into a label + tone + safety verdict. They live in core (not a renderer) so every
 * UI derives the *same* promote-safety story from the same data — a renderer must
 * never re-derive whether a promote is safe. No React, no Node imports.
 */
import type { MigrationAssessment } from "./worktree-migrations";

export type StatusTone = "amber" | "green" | "muted" | "red";

/** A migration assessment plus whether a promote guard is active for the project. */
export type MigrationStatus = MigrationAssessment & {
  /** False when the project has no migration adapter (promote guard disabled). */
  guarded: boolean;
};

export interface SnapshotDrift {
  ahead: number;
  behind: number;
}

/** Label + tone for the migration-state pill. */
export interface MigrationPillLabel {
  text: string;
  tone: StatusTone;
}

export function migrationPillLabel(migrations: MigrationStatus): MigrationPillLabel {
  switch (migrations.state) {
    case "in_sync":
      return { text: "✓ in sync", tone: "green" };
    case "pending":
      return { text: `⚠ ${migrations.pending.length} pending`, tone: "amber" };
    case "behind":
      return { text: `▼ ${migrations.behind.length} missing`, tone: "red" };
    case "ahead":
      return { text: `▲ ${migrations.ahead.length} not on main`, tone: "red" };
    default:
      return { text: migrations.guarded ? "no database" : "no adapter", tone: "muted" };
  }
}

export interface SnapshotDriftStatus {
  inSync: boolean;
  known: boolean;
  short: string;
  summary: string;
  tone: StatusTone;
}

export function snapshotDriftStatus(drift: SnapshotDrift | null): SnapshotDriftStatus {
  if (!drift) {
    return { inSync: false, known: false, short: "drift unknown", summary: "drift vs base unknown", tone: "muted" };
  }
  const { ahead, behind } = drift;
  if (ahead === 0 && behind === 0) {
    return { inSync: true, known: true, short: "in sync", summary: "in sync with base", tone: "green" };
  }
  if (ahead > 0 && behind > 0) {
    return {
      inSync: false,
      known: true,
      short: "diverged",
      summary: `diverged from base (${behind} behind, ${ahead} ahead)`,
      tone: "amber",
    };
  }
  if (behind > 0) {
    return {
      inSync: false,
      known: true,
      short: `${behind} behind base`,
      summary: `${behind} migration(s) behind base`,
      tone: "amber",
    };
  }
  return {
    inSync: false,
    known: true,
    short: `${ahead} ahead · stale`,
    summary: `${ahead} migration(s) ahead of base (stale snapshot)`,
    tone: "amber",
  };
}

export interface PromoteSafety {
  icon: string;
  label: string;
  safe: boolean;
  title: string;
  tone: StatusTone;
}

/** Promote-safety derived from migration state: ready / pending / ahead / behind / no database. */
export function promoteSafety(migrations: MigrationStatus, dbExists: boolean): PromoteSafety {
  if (!dbExists) {
    return { icon: "–", label: "no database", safe: false, title: "No database yet — nothing to promote.", tone: "muted" };
  }
  // No migration adapter: schema safety can't be verified, but promote is allowed.
  if (!migrations.guarded) {
    return {
      icon: "!",
      label: "unverified",
      safe: true,
      title: "No migration adapter — promote allowed but schema safety is unverified.",
      tone: "amber",
    };
  }
  if (migrations.state === "unknown") {
    return { icon: "–", label: "unknown", safe: false, title: "Migration status unknown — cannot promote safely.", tone: "muted" };
  }
  if (migrations.ahead.length > 0) {
    return {
      icon: "⛔",
      label: `${migrations.ahead.length} ahead`,
      safe: false,
      title: `${migrations.ahead.length} migration(s) applied here but not on main — merge first.`,
      tone: "red",
    };
  }
  if (migrations.behind.length > 0) {
    return {
      icon: "⛔",
      label: `${migrations.behind.length} missing`,
      safe: false,
      title: `${migrations.behind.length} migration(s) on main missing from this worktree — promoting would regress the schema. Merge/rebase from main first.`,
      tone: "red",
    };
  }
  if (migrations.pending.length > 0) {
    return {
      icon: "▲",
      label: `${migrations.pending.length} pending`,
      safe: false,
      title: `${migrations.pending.length} migration(s) on disk not applied — apply migrations first.`,
      tone: "amber",
    };
  }
  return { icon: "✓", label: "ready", safe: true, title: "In sync with main — safe to promote.", tone: "green" };
}

/** A base-like DB's recorded collation version vs what the server's library actually provides (PG 15+). */
export interface CollationMismatch {
  actual: string;
  recorded: string;
}

/**
 * Decide whether a base-like DB's recorded collation version differs from what the
 * server's collation library actually provides. A mismatch requires BOTH versions to
 * be known and differ — PG < 15 reports null (no datcollversion), which must read as
 * "no mismatch", never amber.
 */
export function detectCollationMismatch(recorded: string | null, actual: string | null): CollationMismatch | null {
  if (recorded && actual && recorded !== actual) {
    return { actual, recorded };
  }
  return null;
}

/**
 * Tone + label for a collation-version mismatch. Always amber — the mismatch is
 * repairable and advisory, so it must never read as an alert. Null in, null out
 * (no mismatch → no UI).
 */
export function collationStatus(mismatch: CollationMismatch | null): { label: string; tone: StatusTone } | null {
  if (!mismatch) {
    return null;
  }
  return { label: `${mismatch.recorded} → ${mismatch.actual}`, tone: "amber" };
}

/** The count of blocking migrations for a promote (ahead → behind → pending), or 0 if none. */
export function blockingMigrationCount(migrations: MigrationStatus): number {
  if (migrations.ahead.length > 0) {
    return migrations.ahead.length;
  }
  if (migrations.behind.length > 0) {
    return migrations.behind.length;
  }
  return migrations.pending.length;
}
