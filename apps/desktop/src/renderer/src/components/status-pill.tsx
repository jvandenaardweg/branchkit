import {
  blockingMigrationCount,
  migrationPillLabel,
  promoteSafety,
  type PromoteSafety,
  snapshotDriftStatus,
  type SnapshotDriftStatus,
  type StatusTone,
} from "@pg-worktrees/core/promote-presentation";
import type { MigrationStatus } from "@shared/domain";
import { Badge } from "./ui/badge";

// The promote/drift/migration presentation logic is framework-agnostic and lives in
// core so every UI derives the same verdict from the same data. Re-exported here so
// renderer components keep a single local import surface for status presentation.
export { blockingMigrationCount, promoteSafety, snapshotDriftStatus };
export type { PromoteSafety, SnapshotDriftStatus, StatusTone };

export function MigrationPill({ migrations }: { migrations: MigrationStatus }) {
  const { text, tone } = migrationPillLabel(migrations);
  return <Badge tone={tone}>{text}</Badge>;
}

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
 * migrations, colored by severity. Renders nothing when nothing is blocking.
 */
export function PromoteCount({ dbExists, migrations }: { dbExists: boolean; migrations: MigrationStatus }) {
  const safety = promoteSafety(migrations, dbExists);
  const count = blockingMigrationCount(migrations);
  if (safety.safe || count === 0) {
    return null;
  }
  return (
    <Badge className="size-4 justify-center p-0 text-[10px] leading-none" title={safety.title} tone={safety.tone}>
      {count}
    </Badge>
  );
}
