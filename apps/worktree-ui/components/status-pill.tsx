import { Badge } from "@/components/ui/badge";
import type { MigrationStatus, SnapshotDrift } from "@/lib/types";

export function MigrationPill({ migrations }: { migrations: MigrationStatus }) {
  switch (migrations.state) {
    case "in_sync":
      return <Badge tone="green">✓ in sync</Badge>;
    case "pending":
      return <Badge tone="amber">⚠ {migrations.pending.length} pending</Badge>;
    case "behind":
      return <Badge tone="red">▼ {migrations.behind.length} missing</Badge>;
    case "ahead":
      return <Badge tone="red">▲ {migrations.ahead.length} not on main</Badge>;
    default:
      return <Badge tone="muted">no database</Badge>;
  }
}

export type StatusTone = "amber" | "green" | "muted" | "red";

const DOT_TONE: Record<StatusTone, string> = {
  green: "bg-green",
  amber: "bg-amber",
  red: "bg-red",
  muted: "bg-faint",
};

export function StatusDot({ title, tone }: { title: string; tone: StatusTone }) {
  return <span className={`inline-block size-2 rounded-full ${DOT_TONE[tone]}`} title={title} />;
}

/** Worktree liveness: muted when there's no DB yet, green when the DB exists. */
export function worktreeStatus({ dbExists }: { connections: number; dbExists: boolean }): {
  status: string;
  tone: StatusTone;
} {
  if (!dbExists) {
    return { status: "no database", tone: "muted" };
  }
  return { status: "up", tone: "green" };
}

export function WorktreeStatusDot({ connections, dbExists }: { connections: number; dbExists: boolean }) {
  const { status, tone } = worktreeStatus({ connections, dbExists });
  return <StatusDot title={status} tone={tone} />;
}

/** Human label for the active connection count, e.g. "12 connections active". */
export function connectionsActiveLabel(count: number): string {
  return `${count} connection${count === 1 ? "" : "s"} active`;
}

export interface SnapshotDriftStatus {
  inSync: boolean;
  /** Drift was computed (both DBs reachable). */
  known: boolean;
  /** Compact label for node subtitles / button suffixes, e.g. "3 ahead · stale". */
  short: string;
  /** Full sentence for dot tooltips / detail badges. */
  summary: string;
  tone: StatusTone;
}

/**
 * Snapshot is healthy only when it matches base in BOTH directions. `behind` means
 * snapshot is missing migrations base has (outdated → refresh). `ahead` means snapshot
 * still carries migrations base no longer has (stale → also refresh). Either way the
 * fix is the same: refresh snapshot from base.
 */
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

/** Promote-safety derived from migration state: ready / pending / ahead / no database. */
export function promoteSafety(migrations: MigrationStatus, dbExists: boolean): PromoteSafety {
  if (!dbExists || migrations.state === "unknown") {
    return { icon: "–", label: "no database", safe: false, title: "No database yet — nothing to promote.", tone: "muted" };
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
      title: `${migrations.pending.length} migration(s) on disk not applied — run db:migrate:apply first.`,
      tone: "amber",
    };
  }
  return { icon: "✓", label: "ready", safe: true, title: "In sync with main — safe to promote.", tone: "green" };
}

export function PromotePill({ dbExists, migrations }: { dbExists: boolean; migrations: MigrationStatus }) {
  const safety = promoteSafety(migrations, dbExists);
  return (
    <Badge title={safety.title} tone={safety.tone}>
      {safety.icon} {safety.label}
    </Badge>
  );
}

/**
 * Number-only promote indicator for topology nodes: the count of blocking
 * migrations, colored by severity. Text/icon is intentionally omitted to keep
 * nodes compact — the full explanation lives in the tooltip. Renders nothing when
 * there's nothing blocking (ready / no database).
 */
export function PromoteCount({ dbExists, migrations }: { dbExists: boolean; migrations: MigrationStatus }) {
  const safety = promoteSafety(migrations, dbExists);
  const count =
    migrations.ahead.length > 0
      ? migrations.ahead.length
      : migrations.behind.length > 0
        ? migrations.behind.length
        : migrations.pending.length;
  if (safety.safe || count === 0) {
    return null;
  }
  return (
    <Badge className="size-4 justify-center p-0 text-[10px] leading-none" title={safety.title} tone={safety.tone}>
      {count}
    </Badge>
  );
}
