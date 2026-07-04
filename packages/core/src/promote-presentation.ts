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

/** Everything the worktree detail pane's single verdict slot needs to decide its story. */
export interface WorktreeVerdictInput {
  /** Base's collation mismatch (if any) — blocks a promote until repaired. */
  baseCollationMismatch: CollationMismatch | null;
  dbExists: boolean;
  migrations: MigrationStatus;
  /** False when the last poll couldn't reach Postgres — DB state is then unknown. */
  reachable: boolean;
  /** Other branches whose name slugifies to this same database. */
  slugCollisionBranches: string[];
}

/** The computed health verdict rendered in the worktree pane's single slot. */
export interface WorktreeVerdict {
  /** One or two sentences including the fix; null for the healthy state (no callout). */
  explanation: string | null;
  headline: string;
  /** Blocking/pending migration names to list under the headline; [] when none. */
  migrations: string[];
  /** False ⇒ the promote button is disabled. */
  promoteAllowed: boolean;
  tone: StatusTone;
}

/**
 * The single, pane-only health verdict for a selected worktree. Composes
 * {@link promoteSafety} for the promote decision (never re-derives it) and layers the
 * pane-only concerns — reachability, slug collisions, base collation — on top. Single
 * slot, first match wins; see the verdict table in the pane redesign. Copy is lifted
 * from the pane's prior notices so no wording is invented.
 */
export function worktreeVerdict(input: WorktreeVerdictInput): WorktreeVerdict {
  const { baseCollationMismatch, dbExists, migrations, reachable, slugCollisionBranches } = input;
  // Rows 3–6 fall out of promoteSafety itself; reachability, existence and the base's
  // collation are the pane-only gates layered on top.
  const promoteAllowed = promoteSafety(migrations, dbExists).safe && reachable && dbExists && baseCollationMismatch === null;
  const count = blockingMigrationCount(migrations);
  const plural = count === 1 ? "" : "s";

  // 1 — Postgres unreachable: DB state is unknown, so no verdict can be trusted.
  if (!reachable) {
    return {
      explanation: "DB state unknown; actions are disabled until the connection is back.",
      headline: "Postgres unreachable",
      migrations: [],
      promoteAllowed,
      tone: "muted",
    };
  }
  // 2 — No database yet: create from snapshot is the primary action.
  if (!dbExists) {
    return {
      explanation: "Create from snapshot to start working — the clone already includes the current schema.",
      headline: "No database",
      migrations: [],
      promoteAllowed,
      tone: "muted",
    };
  }
  // 3 — Migrations applied here but missing from main.
  if (migrations.guarded && migrations.ahead.length > 0) {
    return {
      explanation: "Applied here but missing from the main checkout — merge into main first, then promote.",
      headline: `${count} migration${plural} ahead of main`,
      migrations: migrations.ahead,
      promoteAllowed,
      tone: "red",
    };
  }
  // 4 — Main has migrations missing here: promoting would regress the schema.
  if (migrations.guarded && migrations.behind.length > 0) {
    return {
      explanation: "Main has migrations missing here — promoting would regress the schema. Merge or rebase from main first.",
      headline: `${count} migration${plural} behind main`,
      migrations: migrations.behind,
      promoteAllowed,
      tone: "red",
    };
  }
  // 5 — On disk but not applied in this worktree (only reachable when guarded).
  if (migrations.pending.length > 0) {
    return {
      explanation: "On disk but not applied — apply migrations in this worktree before promoting.",
      headline: `${count} pending migration${plural}`,
      migrations: migrations.pending,
      promoteAllowed,
      tone: "amber",
    };
  }
  // 6 — Guarded but the applied set couldn't be read.
  if (migrations.guarded && migrations.state === "unknown") {
    return {
      explanation: "Cannot verify promote safety.",
      headline: "Migration status unknown",
      migrations: [],
      promoteAllowed,
      tone: "muted",
    };
  }
  // 7 — Two or more branches map to this same database name.
  if (slugCollisionBranches.length > 0) {
    const branches = slugCollisionBranches.map((branch) => `"${branch}"`).join(", ");
    return {
      explanation: `Branches ${branches} map to the same database — creating or re-cloning here overwrites their data.`,
      headline: "Slug collision",
      migrations: [],
      promoteAllowed,
      tone: "amber",
    };
  }
  // 8 — Base's collation repair must run before a promote's backup can succeed.
  if (baseCollationMismatch) {
    return {
      explanation: "Repair it from the base panel first, then promote.",
      headline: "Base needs collation repair",
      migrations: [],
      promoteAllowed,
      tone: "amber",
    };
  }
  // 9 — No migration adapter: promote is allowed but schema safety is unverified.
  if (!migrations.guarded) {
    return {
      explanation: "No migration adapter — schema safety can't be verified, but promote is allowed.",
      headline: "Migrations not tracked",
      migrations: [],
      promoteAllowed,
      tone: "muted",
    };
  }
  // 10 — Healthy: in sync with base, safe to promote.
  return {
    explanation: null,
    headline: "In sync with base",
    migrations: [],
    promoteAllowed,
    tone: "green",
  };
}
