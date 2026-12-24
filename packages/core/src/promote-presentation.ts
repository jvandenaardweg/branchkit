/**
 * Framework-agnostic presentation logic for migration/promote/drift status.
 *
 * These are pure functions mapping a {@link MigrationAssessment} or snapshot drift
 * into a label + tone + safety verdict. They live in core (not a renderer) so every
 * UI derives the *same* promote-safety story from the same data — a renderer must
 * never re-derive whether a promote is safe. No React, no Node imports.
 */
import type { DataDiff, DataDiffTableRef, TableDataDiff } from "./data-diff";
import type { MigrationDiff, MigrationDiffCounts, SqlSeverity } from "./migration-sql";
import type { SnapshotDataFreshness } from "./snapshot-freshness";
import { firstPromoteBlocker, type MainCheckoutDrift, type MigrationAssessment } from "./worktree-migrations";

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

/**
 * Label + tone for the migration-state pill. `glyph` is the tone symbol kept *separate*
 * from `text` so React surfaces can render a Lucide icon while native contexts (the macOS
 * tray menu) compose `glyph + text`. Empty for the default (no database / no adapter) state.
 */
export interface MigrationPillLabel {
  glyph: string;
  text: string;
  tone: StatusTone;
}

/** True when every ahead migration is already committed on origin — the remedy is a pull, not a merge. */
export function aheadIsFullyMergedUpstream(migrations: MigrationStatus): boolean {
  return migrations.ahead.length > 0 && migrations.aheadMergedUpstream.length === migrations.ahead.length;
}

export function migrationPillLabel(migrations: MigrationStatus): MigrationPillLabel {
  switch (migrations.state) {
    case "in_sync":
      return { glyph: "✓", text: "in sync", tone: "green" };
    case "pending":
      return { glyph: "⚠", text: `${migrations.pending.length} pending`, tone: "amber" };
    case "behind":
      return { glyph: "▼", text: `${migrations.behind.length} missing`, tone: "red" };
    case "behind_origin":
      return { glyph: "▼", text: `${migrations.behindOrigin.length} behind origin`, tone: "red" };
    case "ahead":
      return aheadIsFullyMergedUpstream(migrations)
        ? { glyph: "▲", text: `${migrations.ahead.length} merged upstream`, tone: "red" }
        : { glyph: "▲", text: `${migrations.ahead.length} not on main`, tone: "red" };
    default:
      return { glyph: "", text: migrations.guarded ? "no database" : "no adapter", tone: "muted" };
  }
}

function plural(n: number): string {
  return n === 1 ? "" : "s";
}

/** Tone for a single statement's severity: destructive→red, warn→amber, info→muted. */
export function severityTone(severity: SqlSeverity): StatusTone {
  return severity === "destructive" ? "red" : severity === "warn" ? "amber" : "muted";
}

export interface DataDiffSummaryLine {
  text: string;
  /** Red when a promote loses data of the base, or may lose rows that were not counted. */
  tone: "green" | "amber" | "red";
}

/** A table as the user knows it: with its schema only when that isn't `public`. */
export function dataDiffTableName({ schema, table }: DataDiffTableRef): string {
  return schema === "public" ? table : `${schema}.${table}`;
}

/** Both databases have the table, but which of its rows differ is not known. */
function hasUncountedRows(table: TableDataDiff): boolean {
  return table.status === "differs" && table.counts === null;
}

/**
 * The one-line story of a data diff that every surface (promote dialog, detail
 * panel, Data view, CLI) renders verbatim. Lives here — not in ./data-diff —
 * because this module is the renderer-safe home for presentation helpers; the
 * type-only DataDiff import keeps the engine out of the renderer bundle.
 */
export function dataDiffSummaryLine(diff: DataDiff): DataDiffSummaryLine {
  const differing = diff.totals.tablesDiffering;
  const { baseRowsLost: lost, changedRows: changed } = diff.totals;
  const columns = diff.tables.flatMap(({ columnsOnlyInBase, ref }) =>
    columnsOnlyInBase.map((column) => `${dataDiffTableName(ref)}.${column}`)
  );
  const uncounted = diff.tables.filter(hasUncountedRows).map(({ ref }) => dataDiffTableName(ref));
  const losses = [
    ...(lost > 0 ? [`${lost.toLocaleString("en-US")} base row${plural(lost)} will be lost`] : []),
    ...(columns.length > 0 ? [`base columns lost: ${columns.join(", ")}`] : []),
    ...(uncounted.length > 0 ? [`not counted: rows of ${uncounted.join(", ")}`] : []),
  ];
  // Rows are compared by the columns both have, so equal rows alone don't make the data identical.
  const same = columns.length > 0 ? "rows match in the columns both have" : "identical to base";
  const tables = differing === 0 ? same : `${differing} table${plural(differing)} differ${differing === 1 ? "s" : ""}`;
  const tone = losses.length > 0 ? "red" : differing === 0 ? "green" : "amber";
  // Whose values are newer is not known, and most often they are the branch's: counted, but no loss for sure.
  const overwritten = changed > 0 ? [`${changed.toLocaleString("en-US")} base row${plural(changed)} will be overwritten`] : [];
  return { text: [`Data: ${tables}`, ...overwritten, ...losses].join(" · "), tone };
}

/**
 * Roll a schema-diff (or its bare counts) into a label + tone: muted for
 * unknown/no-changes, green for info-only, amber for ≥1 warn, red for ≥1 destructive.
 * `known` is false only when the counts are null (state couldn't be assessed).
 */
export function migrationSqlSummary(input: MigrationDiff | MigrationDiffCounts | null): {
  known: boolean;
  short: string;
  summary: string;
  tone: StatusTone;
} {
  const counts = input === null ? null : "counts" in input ? input.counts : input;
  if (!counts) {
    return { known: false, short: "changes unknown", summary: "schema changes unknown", tone: "muted" };
  }
  const { destructive, total, warn } = counts;
  if (total === 0) {
    return { known: true, short: "no changes", summary: "no schema changes", tone: "muted" };
  }
  if (destructive > 0) {
    return {
      known: true,
      short: `${destructive} destructive`,
      summary: `${destructive} destructive statement${plural(destructive)}`,
      tone: "red",
    };
  }
  if (warn > 0) {
    return { known: true, short: `${warn} warning${plural(warn)}`, summary: `${warn} warning${plural(warn)}`, tone: "amber" };
  }
  return { known: true, short: `${total} statement${plural(total)}`, summary: `${total} statement${plural(total)}`, tone: "green" };
}

/**
 * The worktree detail pane's one-line migration summary — the compact replacement for
 * the old ahead/behind/pending name lists. Joins the nonzero sets (the words "not on
 * main"/"missing"/"pending" already disambiguate, so no glyphs); red when a promote is
 * blocked by ahead/behind, amber for pending only, green in sync, muted when untracked/unknown.
 */
export function migrationSummaryLine(migrations: MigrationStatus): { text: string; tone: StatusTone } {
  if (!migrations.guarded) {
    return { text: "migrations not tracked", tone: "muted" };
  }
  if (migrations.state === "unknown") {
    return { text: "migration status unknown", tone: "muted" };
  }
  const parts: string[] = [];
  if (migrations.ahead.length > 0) {
    parts.push(
      aheadIsFullyMergedUpstream(migrations) ? `${migrations.ahead.length} merged upstream` : `${migrations.ahead.length} not on main`
    );
  }
  if (migrations.behind.length > 0) {
    parts.push(`${migrations.behind.length} missing`);
  }
  if (migrations.behindOrigin.length > 0) {
    parts.push(`${migrations.behindOrigin.length} behind origin`);
  }
  if (migrations.pending.length > 0) {
    parts.push(`${migrations.pending.length} pending`);
  }
  if (parts.length === 0) {
    return { text: "in sync", tone: "green" };
  }
  const blocked = migrations.ahead.length > 0 || migrations.behind.length > 0 || migrations.behindOrigin.length > 0;
  return { text: parts.join(" · "), tone: blocked ? "red" : "amber" };
}

export interface SnapshotDriftStatus {
  inSync: boolean;
  known: boolean;
  short: string;
  summary: string;
  tone: StatusTone;
}

/**
 * The snapshot's verdict against base. Schema drift (`drift`) wins: it is repaired
 * automatically before the next clone. Otherwise, when base has rows written since the
 * snapshot was taken (`data`, from snapshot-freshness), new clones will lack them until
 * the snapshot is refreshed — reported even when schema drift is unknown (no adapter).
 */
export function snapshotDriftStatus(drift: SnapshotDrift | null, data: SnapshotDataFreshness | null = null): SnapshotDriftStatus {
  const schema = schemaDriftStatus(drift);
  if (data?.state === "stale" && (schema.inSync || !schema.known)) {
    const rows = data.changedRows === 1 ? "~1 row" : `~${data.changedRows} rows`;
    return {
      inSync: false,
      known: true,
      short: "base has newer data",
      summary: `base has newer data (${rows} written since the snapshot)`,
      tone: "amber",
    };
  }
  return schema;
}

function schemaDriftStatus(drift: SnapshotDrift | null): SnapshotDriftStatus {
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

export interface MainCheckoutDriftStatus {
  /** False when origin state couldn't be resolved (no origin/HEAD, no adapter, git failure). */
  known: boolean;
  label: string;
  /** True when origin has migrations the main checkout lacks — the actionable "pull" state. */
  pullNeeded: boolean;
  tone: StatusTone;
}

/**
 * The repo-level "local main checkout vs origin" story rendered by the banner, the
 * base detail pane, and the tray. Origin state means the remote-tracking ref as of the
 * last fetch — pair the label with {@link fetchAgeLabel} so staleness is visible.
 */
export function mainCheckoutDriftStatus(drift: MainCheckoutDrift | null): MainCheckoutDriftStatus {
  if (!drift) {
    return { known: false, label: "origin state unknown", pullNeeded: false, tone: "muted" };
  }
  const stale = drift.originOnly.length;
  const local = drift.localOnly.length;
  if (stale > 0) {
    const suffix = local > 0 ? ` · ${local} not on origin` : "";
    return {
      known: true,
      label: `main checkout ${stale} migration${plural(stale)} behind origin — pull main${suffix}`,
      pullNeeded: true,
      tone: "amber",
    };
  }
  if (local > 0) {
    return { known: true, label: `${local} migration${plural(local)} on main not on origin`, pullNeeded: false, tone: "muted" };
  }
  return { known: true, label: "main checkout matches origin", pullNeeded: false, tone: "green" };
}

/** "last fetch 2h ago" for a FETCH_HEAD timestamp; null when the repo was never fetched. */
export function fetchAgeLabel(lastFetchedAt: number | null, now: number): string | null {
  if (lastFetchedAt === null) {
    return null;
  }
  const minutes = Math.floor(Math.max(0, now - lastFetchedAt) / 60_000);
  if (minutes < 1) {
    return "last fetch just now";
  }
  if (minutes < 60) {
    return `last fetch ${minutes}m ago`;
  }
  const hours = Math.floor(minutes / 60);
  if (hours < 24) {
    return `last fetch ${hours}h ago`;
  }
  return `last fetch ${Math.floor(hours / 24)}d ago`;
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
  const blocker = firstPromoteBlocker(migrations);
  if (blocker === null) {
    return { icon: "✓", label: "ready", safe: true, title: "In sync with main — safe to promote.", tone: "green" };
  }
  const count = blocker.migrations.length;
  switch (blocker.reason) {
    case "ahead":
      if (aheadIsFullyMergedUpstream(migrations)) {
        return {
          icon: "⛔",
          label: `${count} merged upstream`,
          safe: false,
          title: `${count} migration(s) applied here are already on origin — pull the main checkout, then promote.`,
          tone: "red",
        };
      }
      return {
        icon: "⛔",
        label: `${count} ahead`,
        safe: false,
        title: `${count} migration(s) applied here but not on main — merge first.`,
        tone: "red",
      };
    case "behind":
      return {
        icon: "⛔",
        label: `${count} missing`,
        safe: false,
        title: `${count} migration(s) on main missing from this worktree — promoting would regress the schema. Merge/rebase from main first.`,
        tone: "red",
      };
    case "behind_origin":
      return {
        icon: "⛔",
        label: `${count} behind origin`,
        safe: false,
        title: `${count} migration(s) committed on origin are missing from the main checkout — pull main first.`,
        tone: "red",
      };
    default: // "pending"
      return {
        icon: "▲",
        label: `${count} pending`,
        safe: false,
        title: `${count} migration(s) on disk not applied — apply migrations first.`,
        tone: "amber",
      };
  }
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

/** The count of blocking migrations for a promote (ahead → behind → behind-origin → pending), or 0 if none. */
export function blockingMigrationCount(migrations: MigrationStatus): number {
  return firstPromoteBlocker(migrations)?.migrations.length ?? 0;
}

/**
 * Heads-up for a destructive drop/re-clone: this worktree has migrations applied in its
 * database that aren't yet on the main checkout, so the action discards their applied
 * state. The migration files on disk survive (they were authored here) — only the DB
 * state and branch-local data go, so the copy stays off the "data" angle the dialog
 * description already covers. Null when nothing is ahead (untracked, unknown, in sync, or
 * only behind/pending) — the caller then renders no callout. Only "ahead" is this branch's
 * own work: "behind" is main's, and "pending" isn't applied, so neither is lost.
 */
export function unmergedMigrationsWarning(migrations: MigrationStatus): { count: number; text: string } | null {
  if (!migrations.guarded || migrations.ahead.length === 0) {
    return null;
  }
  const count = migrations.ahead.length;
  const one = count === 1;
  return {
    count,
    text: `${count} migration${one ? "" : "s"} applied here ${one ? "isn't" : "aren't"} on main yet — ${one ? "its" : "their"} applied state will be discarded, though the migration file${one ? "" : "s"} ${one ? "stays" : "stay"} on disk.`,
  };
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
  const s = count === 1 ? "" : "s";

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
  // 3 — Migrations applied here but missing from main. When origin already has them
  // all, the remedy is a pull of the main checkout, not a merge.
  if (migrations.guarded && migrations.ahead.length > 0) {
    if (aheadIsFullyMergedUpstream(migrations)) {
      return {
        explanation: "Already merged on origin — pull the main checkout, then promote.",
        headline: `${count} migration${s} merged upstream`,
        migrations: migrations.ahead,
        promoteAllowed,
        tone: "red",
      };
    }
    return {
      explanation: "Applied here but missing from the main checkout — merge into main first, then promote.",
      headline: `${count} migration${s} ahead of main`,
      migrations: migrations.ahead,
      promoteAllowed,
      tone: "red",
    };
  }
  // 4 — Main has migrations missing here: promoting would regress the schema.
  if (migrations.guarded && migrations.behind.length > 0) {
    return {
      explanation: "Main has migrations missing here — promoting would regress the schema. Merge or rebase from main first.",
      headline: `${count} migration${s} behind main`,
      migrations: migrations.behind,
      promoteAllowed,
      tone: "red",
    };
  }
  // 4b — Origin has migrations missing everywhere locally: the main checkout is stale.
  if (migrations.guarded && migrations.behindOrigin.length > 0) {
    return {
      explanation: "Committed on origin but missing from the main checkout — pull main first, then merge or rebase.",
      headline: `${count} migration${s} behind origin`,
      migrations: migrations.behindOrigin,
      promoteAllowed,
      tone: "red",
    };
  }
  // 5 — On disk but not applied in this worktree (only reachable when guarded).
  if (migrations.pending.length > 0) {
    return {
      explanation: "On disk but not applied — apply migrations in this worktree before promoting.",
      headline: `${count} pending migration${s}`,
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
