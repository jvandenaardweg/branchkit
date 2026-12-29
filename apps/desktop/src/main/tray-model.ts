/**
 * Pure, framework-agnostic model for the macOS tray menu. No Electron, no Node, no
 * React — just a `TopologyGraph` (+ the active project) mapped into the labels, tones,
 * and red-only attention state the tray renders. Every promote-safety / migration /
 * drift verdict comes from `@branchkit/core/promote-presentation`, so the menu bar
 * can never disagree with the app window (the repo's cardinal rule). Unit-tested in
 * `tray-model.test.ts`.
 */
import {
  fetchAgeLabel,
  mainCheckoutDriftStatus,
  migrationPillLabel,
  type PromoteSafety,
  promoteSafety,
  type StatusTone,
  snapshotDriftStatus,
} from "@branchkit/core/promote-presentation";

import type { ProjectSummary, SnapshotRebuildKind, TopologyGraph } from "../shared/domain";

/** Failed-rebuild label per kind, so a failed restore/promote never reads as "refresh". */
const FAILED_SNAPSHOT_LABEL: Record<SnapshotRebuildKind, string> = {
  promote: "promote failed",
  refresh: "refresh failed",
  restoreBackup: "restore failed",
};

export interface TrayWorktreeRow {
  branch: string;
  dbExists: boolean;
  dbName: string;
  /** Absolute worktree path — the address for reveal / create / drop / promote. */
  path: string;
  /** e.g. "✓ in sync", "⛔ 3 ahead" — straight from migrationPillLabel. */
  pill: string;
  /** Full promote verdict; drives Promote enablement + the confirm copy. */
  promote: PromoteSafety;
}

export interface TrayModel {
  /** Red-only: alert (icon turns red) for hard blockers only; count = # red worktrees. */
  attention: { alert: boolean; count: number };
  /** Base DB migration status — null when no adapter guards promote. */
  base: { canMigrate: boolean; defaultBranchWorktreePath: string | null; pending: number } | null;
  /** Epoch ms of the graph build; the tray formats "updated Ns ago" at render time. */
  builtAt: number | null;
  headerLabel: string;
  /** "Pull main" line when the main checkout is behind origin; null otherwise. */
  mainCheckout: { label: string; tone: StatusTone } | null;
  /** Informational only — orphans never affect overallTone or attention. */
  orphans: { count: number; sweepable: number };
  /** Worst tone across the project — drives the colour of the tray icon's status dot. */
  overallTone: StatusTone;
  reachable: boolean;
  snapshot: { label: string; tone: StatusTone } | null;
  worktrees: TrayWorktreeRow[];
}

/** Worst-of tone for the status dot: red beats amber beats green; muted when nothing to rate. */
function worstTone(worktrees: TrayWorktreeRow[], snapshotTone: StatusTone | null, basePending: number, pullNeeded = false): StatusTone {
  if (worktrees.some((w) => w.promote.tone === "red")) {
    return "red";
  }

  if (worktrees.some((w) => w.promote.tone === "amber") || snapshotTone === "amber" || basePending > 0 || pullNeeded) {
    return "amber";
  }

  if (worktrees.some((w) => w.promote.tone === "green")) {
    return "green";
  }

  return "muted";
}

export function buildTrayModel(graph: TopologyGraph | null, project: ProjectSummary | null, builtAt: number | null): TrayModel {
  if (!project) {
    return {
      reachable: false,
      headerLabel: "No project configured",
      attention: { alert: false, count: 0 },
      base: null,
      mainCheckout: null,
      orphans: { count: 0, sweepable: 0 },
      overallTone: "muted",
      worktrees: [],
      snapshot: null,
      builtAt: null,
    };
  }

  if (!graph) {
    return {
      reachable: false,
      headerLabel: `${project.name}: loading…`,
      attention: { alert: false, count: 0 },
      base: null,
      mainCheckout: null,
      orphans: { count: 0, sweepable: 0 },
      overallTone: "muted",
      worktrees: [],
      snapshot: null,
      builtAt: null,
    };
  }

  if (!graph.reachable) {
    return {
      reachable: false,
      headerLabel: "Postgres unreachable — is the database running?",
      attention: { alert: true, count: 0 },
      base: null,
      mainCheckout: null,
      orphans: { count: 0, sweepable: 0 },
      overallTone: "red",
      worktrees: [],
      snapshot: null,
      builtAt,
    };
  }

  // Order matches the app's dashboard table: most-recently-committed worktree first.
  const worktrees: TrayWorktreeRow[] = [...graph.worktrees]
    .sort((a, b) => (b.lastCommitAt ?? 0) - (a.lastCommitAt ?? 0))
    .map((w) => {
      // Native menu text: recompose the glyph the renderer now draws as an icon.
      const label = migrationPillLabel(w.migrations);

      return {
        branch: w.branch ?? "(detached)",
        path: w.path,
        dbName: w.dbName,
        dbExists: w.dbExists,
        pill: label.glyph ? `${label.glyph} ${label.text}` : label.text,
        promote: promoteSafety(w.migrations, w.dbExists),
      };
    });

  // Red-only attention: only a `red` promote tone (migrations ahead / missing) counts —
  // amber (pending / stale / unverified) and muted (no database) do NOT light the icon.
  const redCount = worktrees.filter((w) => w.promote.tone === "red").length;

  // A live rebuild (refresh or promote) outranks catalog truth: mid-promote the snapshot
  // DB is briefly dropped, and "refreshing…" is the honest story either way. Muted so an
  // in-progress rebuild never tints the icon; a failure is red.
  const snapshot: TrayModel["snapshot"] =
    graph.snapshotState?.status === "rebuilding"
      ? { label: "refreshing…", tone: "muted" }
      : graph.snapshotState?.status === "failed"
        ? { label: FAILED_SNAPSHOT_LABEL[graph.snapshotState.kind], tone: "red" }
        : graph.snapshot
          ? (() => {
              const drift = snapshotDriftStatus(graph.snapshot.drift, graph.snapshot.dataFreshness);

              return { label: drift.short, tone: drift.tone };
            })()
          : null;

  const baseMigration = graph.baseMigrationStatus;

  const base: TrayModel["base"] = baseMigration
    ? {
        canMigrate: baseMigration.canMigrate,
        defaultBranchWorktreePath: baseMigration.defaultBranchWorktreePath,
        pending: baseMigration.pending.length,
      }
    : null;

  // Only the actionable "pull main" state earns a tray line; in-sync/local-only stay quiet.
  const checkoutStatus = graph.mainCheckoutStatus ? mainCheckoutDriftStatus(graph.mainCheckoutStatus.drift) : null;
  const fetchAge = graph.mainCheckoutStatus ? fetchAgeLabel(graph.mainCheckoutStatus.lastFetchedAt, builtAt ?? 0) : null;

  const mainCheckout: TrayModel["mainCheckout"] =
    checkoutStatus?.pullNeeded === true
      ? { label: fetchAge ? `${checkoutStatus.label} (${fetchAge})` : checkoutStatus.label, tone: checkoutStatus.tone }
      : null;

  return {
    reachable: true,
    headerLabel: "Connected",
    attention: { alert: redCount > 0, count: redCount },
    base,
    mainCheckout,
    orphans: {
      count: graph.orphans.length,
      sweepable: graph.orphans.filter((orphan) => !orphan.meta.protectedAt).length,
    },
    overallTone: worstTone(worktrees, snapshot?.tone ?? null, base?.pending ?? 0, mainCheckout !== null),
    worktrees,
    snapshot,
    builtAt,
  };
}

/** "Ns/m/h ago" for the tray's freshness footer. `nowMs` is injectable so it's testable. */
export function relativeTime(builtAtMs: number | null, nowMs: number = Date.now()): string {
  if (builtAtMs === null) {
    return "never";
  }

  const seconds = Math.max(0, Math.round((nowMs - builtAtMs) / 1000));

  if (seconds < 60) {
    return `${seconds}s ago`;
  }

  const minutes = Math.round(seconds / 60);

  if (minutes < 60) {
    return `${minutes}m ago`;
  }

  return `${Math.round(minutes / 60)}h ago`;
}
