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
import { Badge, DOT_TONES, type Tone } from "@pg-worktrees/ui/components/badge";
import { Tooltip } from "@pg-worktrees/ui/components/tooltip";
import { cn } from "@pg-worktrees/ui/lib/utils";
import type { MigrationStatus } from "@shared/domain";
import type { ComponentType, ReactNode, SVGProps } from "react";

import { ArrowDownIcon, ArrowUpIcon, BlockedIcon, CheckIcon, InfoIcon, MinusIcon, WarningIcon } from "./icons";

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
  const { glyph, text, tone } = migrationPillLabel(migrations);
  return (
    <Badge tone={tone}>
      {/* `glyph` is empty only for the default (no database / no adapter) state, which stays icon-free. */}
      {glyph ? <StatusToneIcon className="size-3" state={migrations.state} tone={tone} /> : null}
      {text}
    </Badge>
  );
}

export function StatusDot({ title, tone }: { title: string; tone: StatusTone }) {
  return (
    <Tooltip content={title}>
      <span className={`inline-block size-2 rounded-full ${DOT_TONES[tone]}`} />
    </Tooltip>
  );
}

const STATUS_GLYPH_TONES: Record<StatusTone, string> = {
  amber: "text-amber",
  green: "text-green",
  muted: "text-muted-foreground",
  red: "text-red",
};

/** Base tone → Lucide icon (the SVG replacements for the old ✓ ⚠ – ⛔ glyph vocabulary). */
const STATUS_TONE_ICONS: Record<StatusTone, ComponentType<SVGProps<SVGSVGElement>>> = {
  amber: WarningIcon,
  green: CheckIcon,
  muted: MinusIcon,
  red: BlockedIcon,
};

/** More specific icons for the migration states that carry a direction (▲ ahead / ▼ behind). */
const MIGRATION_STATE_ICONS: Record<string, ComponentType<SVGProps<SVGSVGElement>>> = {
  ahead: ArrowUpIcon,
  behind: ArrowDownIcon,
  in_sync: CheckIcon,
  pending: WarningIcon,
};

/**
 * The single mapping of a {@link StatusTone} (and, when it disambiguates, a migration
 * `state`) to a Lucide icon, tinted by the same tone classes the old glyphs used. Always
 * decorative (`aria-hidden`) — the adjacent text carries the meaning for screen readers.
 * Replaces the ✓ ⛔ ▲ ▼ ⚠ ◐ – Unicode glyphs across the renderer.
 */
export function StatusToneIcon({ className, state, tone }: { className?: string; state?: string; tone: StatusTone }) {
  const Icon = (state && MIGRATION_STATE_ICONS[state]) || STATUS_TONE_ICONS[tone];
  return <Icon aria-hidden className={cn("size-3.5 shrink-0", STATUS_GLYPH_TONES[tone], className)} />;
}

/**
 * A calm, pill-less status line: a tone-tinted icon + muted text. The resting, healthy
 * state ("in sync with base") should recede — it never earns a filled Badge or Notice,
 * only drift does — so the branch and snapshot panes render it identically through this.
 */
export function InlineStatus({ children, tone }: { children: ReactNode; tone: StatusTone }) {
  return (
    <div className="flex items-center gap-2 text-muted-foreground text-sm">
      <StatusToneIcon tone={tone} />
      <span>{children}</span>
    </div>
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

/**
 * The shared meta row under a node's role badge: a green liveness dot, running/idle, the DB
 * size, and the active-connection count — then a slot for node-specific facts (a "cloned 1d
 * ago" / "snapshot taken 8h ago" timestamp, a collation warning). Every detail pane renders
 * the same shape so base, snapshot and branch nodes read identically.
 */
export function NodeMetaLine({ children, connections, sizeLabel }: { children?: ReactNode; connections: number; sizeLabel: string }) {
  const status = connections > 0 ? "running" : "idle";
  return (
    <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-muted-foreground text-xs tabular-nums">
      <StatusDot title={status} tone="green" />
      <span>{status}</span>
      <span>{sizeLabel}</span>
      {connections > 0 ? <span>{connectionsActiveLabel(connections)}</span> : null}
      {children}
    </div>
  );
}

export function PromotePill({ dbExists, migrations }: { dbExists: boolean; migrations: MigrationStatus }) {
  const safety = promoteSafety(migrations, dbExists);
  return (
    <Tooltip content={safety.title}>
      {/* The "N ahead" status drops its icon — it reads as noise beside the count; the red tone already carries the severity. */}
      <Badge tone={safety.tone}>
        {migrations.ahead.length > 0 ? null : <StatusToneIcon className="size-3" state={migrations.state} tone={safety.tone} />}
        {safety.label}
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
