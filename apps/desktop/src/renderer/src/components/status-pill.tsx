import {
  blockingMigrationCount,
  collationStatus,
  migrationPillLabel,
  migrationSqlSummary,
  migrationSummaryLine,
  type PromoteSafety,
  promoteSafety,
  type SnapshotDriftStatus,
  type StatusTone,
  severityTone,
  snapshotDriftStatus,
  unmergedMigrationsWarning,
  type WorktreeVerdict,
  worktreeVerdict,
} from "@pg-worktrees/core/promote-presentation";
import type { MigrationStatus } from "@shared/domain";
import { InfoIcon } from "./icons";
import { Badge, DOT_TONES, type Tone } from "./ui/badge";
import { Tooltip } from "./ui/tooltip";

export type { PromoteSafety, SnapshotDriftStatus, StatusTone, WorktreeVerdict };
// The promote/drift/migration presentation logic is framework-agnostic and lives in
// core so every UI derives the same verdict from the same data. Re-exported here so
// renderer components keep a single local import surface for status presentation.
export {
  blockingMigrationCount,
  collationStatus,
  migrationPillLabel,
  migrationSqlSummary,
  migrationSummaryLine,
  promoteSafety,
  severityTone,
  snapshotDriftStatus,
  unmergedMigrationsWarning,
  worktreeVerdict,
};

export function MigrationPill({ migrations }: { migrations: MigrationStatus }) {
  const { text, tone } = migrationPillLabel(migrations);
  return <Badge tone={tone}>{text}</Badge>;
}

export function StatusDot({ title, tone }: { title: string; tone: StatusTone }) {
  return (
    <Tooltip content={title}>
      <span className={`inline-block size-2 rounded-full ${DOT_TONES[tone]}`} />
    </Tooltip>
  );
}

/**
 * A database-role identity pill (base / snapshot / branch). The info glyph lives inside the
 * pill and the whole badge is the tooltip trigger, so hovering anywhere on it explains the role.
 */
export function RoleBadge({ info, label, tone }: { info: string; label: string; tone: Tone }) {
  return (
    <Tooltip content={info}>
      <Badge className="self-start" tone={tone}>
        {label}
        <InfoIcon className="size-3 opacity-70" />
      </Badge>
    </Tooltip>
  );
}

/** Worktree liveness: muted when there's no DB yet, green when the DB exists. */
export function worktreeStatus({ dbExists }: { dbExists: boolean }): {
  status: string;
  tone: StatusTone;
} {
  if (!dbExists) {
    return { status: "no database", tone: "muted" };
  }
  return { status: "up", tone: "green" };
}

export function WorktreeStatusDot({ dbExists }: { dbExists: boolean }) {
  const { status, tone } = worktreeStatus({ dbExists });
  return <StatusDot title={status} tone={tone} />;
}

/** Human label for the active connection count, e.g. "12 connections active". */
export function connectionsActiveLabel(count: number): string {
  return `${count} connection${count === 1 ? "" : "s"} active`;
}

export function PromotePill({ dbExists, migrations }: { dbExists: boolean; migrations: MigrationStatus }) {
  const safety = promoteSafety(migrations, dbExists);
  return (
    <Tooltip content={safety.title}>
      <Badge tone={safety.tone}>
        {safety.icon} {safety.label}
      </Badge>
    </Tooltip>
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
    <Tooltip content={safety.title}>
      <Badge size="count" tone={safety.tone}>
        {count}
      </Badge>
    </Tooltip>
  );
}
