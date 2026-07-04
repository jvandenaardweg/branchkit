import { migrationSqlSummary, type StatusTone, severityTone } from "@pg-worktrees/core/promote-presentation";
import type { MigrationDiff, MigrationRelation, MigrationSqlSummary, SqlStatement, WorktreeNode } from "@shared/domain";
import { Highlight, type PrismTheme } from "prism-react-renderer";
import { useEffect, useState } from "react";
import { cn } from "../lib/cn";
import { RefreshIcon } from "./icons";
import { Badge } from "./ui/badge";
import { Button } from "./ui/button";
import { Card } from "./ui/card";
import { Collapsible } from "./ui/collapsible";
import { EmptyState } from "./ui/empty-state";
import { Notice } from "./ui/notice";

/**
 * Prism theme driven entirely by our design tokens (via `var(--color-*)`), so the SQL
 * highlighting stays consistent with the rest of the app — keywords purple, strings and
 * quoted identifiers green, numbers amber, comments faint, punctuation/operators muted.
 * Using CSS variables (not hex) means it follows any future theme without a code change.
 */
const SQL_THEME: PrismTheme = {
  plain: { color: "var(--color-text)" },
  styles: [
    { types: ["keyword"], style: { color: "var(--color-purple)" } },
    { types: ["string", "char", "variable"], style: { color: "var(--color-green)" } },
    { types: ["number", "boolean"], style: { color: "var(--color-amber-bright)" } },
    { types: ["comment"], style: { color: "var(--color-faint)", fontStyle: "italic" } },
    { types: ["operator", "punctuation"], style: { color: "var(--color-muted)" } },
    { types: ["function"], style: { color: "var(--color-text)" } },
  ],
};

/** One diff section's fixed heading copy + accent, keyed by relation. */
const SECTIONS: Array<{ description: string; glyph: string; relation: MigrationRelation; textClass: string; title: string }> = [
  { relation: "ahead", glyph: "▲", title: "AHEAD", description: "applied here, not on main", textClass: "text-red" },
  { relation: "pending", glyph: "⚠", title: "PENDING", description: "on disk, not applied", textClass: "text-amber" },
  { relation: "behind", glyph: "▼", title: "BEHIND", description: "on main, missing here", textClass: "text-red" },
];

function plural(n: number): string {
  return n === 1 ? "" : "s";
}

const TONE_TEXT: Record<StatusTone, string> = { amber: "text-amber", green: "text-green", muted: "text-muted", red: "text-red" };

/**
 * The dedicated schema-changes screen: a worktree's ahead/pending/behind migrations,
 * each migration's SQL split into statements and classified by severity. Rendered in
 * place of the topology split-panes (the project header + sidebar stay), so `← Back`
 * restores the prior selection and split untouched. Every label + tone comes from core
 * presentation — nothing is re-derived here.
 */
export function MigrationDiffScreen({ onBack, projectId, worktree }: { onBack: () => void; projectId: string; worktree: WorktreeNode }) {
  const [diff, setDiff] = useState<MigrationDiff | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  // Bump to refetch. Driving Refresh/Retry through the effect (not a direct call) means
  // each run's cleanup trips the previous run's cancelled flag, so an out-of-order
  // response can never clobber a fresher one.
  const [reloadKey, setReloadKey] = useState(0);
  const reload = () => setReloadKey((key) => key + 1);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    window.api.migrationDiff(projectId, worktree.path).then(
      (result) => {
        if (!cancelled) {
          setDiff(result);
          setLoading(false);
        }
      },
      (err: unknown) => {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : "Could not load schema changes.");
          setLoading(false);
        }
      }
    );
    return () => {
      cancelled = true;
    };
  }, [projectId, worktree.path, reloadKey]);

  const summary = migrationSqlSummary(diff);

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex items-start justify-between gap-3 border-line border-b px-6 py-3">
        <div className="flex min-w-0 items-center gap-3">
          <Button onClick={onBack} size="sm" variant="ghost">
            ← Back
          </Button>
          <div className="min-w-0">
            <h2 className="truncate font-medium text-sm text-text" title={worktree.branch ?? worktree.dbName}>
              Schema changes — {worktree.branch ?? worktree.dbName} vs base
            </h2>
            {diff && summary.known ? <p className={cn("text-xs", TONE_TEXT[summary.tone])}>{summary.summary}</p> : null}
          </div>
        </div>
        <Button aria-label="Refresh" disabled={loading} onClick={reload} square variant="outline">
          <RefreshIcon className={cn(loading && "animate-spin")} />
        </Button>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto p-6">
        <DiffBody diff={diff} error={error} loading={loading} onRetry={reload} />
      </div>
    </div>
  );
}

function DiffBody({
  diff,
  error,
  loading,
  onRetry,
}: {
  diff: MigrationDiff | null;
  error: string | null;
  loading: boolean;
  onRetry: () => void;
}) {
  if (loading) {
    return <EmptyState title="Loading schema changes…" />;
  }
  if (error) {
    return (
      <Notice className="flex flex-col items-start gap-2" tone="red">
        <span>{error}</span>
        <Button onClick={onRetry} size="sm" variant="outline">
          Retry
        </Button>
      </Notice>
    );
  }
  if (!diff || diff.migrations.length === 0) {
    return <EmptyState description="This worktree is in sync — nothing ahead, pending, or behind." title="No schema changes" />;
  }
  return (
    <div className="flex flex-col gap-6">
      {SECTIONS.map((section) => (
        <DiffSection
          description={section.description}
          glyph={section.glyph}
          key={section.relation}
          migrations={diff.migrations.filter((migration) => migration.relation === section.relation)}
          textClass={section.textClass}
          title={section.title}
        />
      ))}
    </div>
  );
}

function DiffSection({
  description,
  glyph,
  migrations,
  textClass,
  title,
}: {
  description: string;
  glyph: string;
  migrations: MigrationSqlSummary[];
  textClass: string;
  title: string;
}) {
  if (migrations.length === 0) {
    return null;
  }
  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-baseline gap-2 text-xs">
        <span className={cn("font-medium", textClass)}>
          {glyph} {title}
        </span>
        <span className="text-faint">— {description}</span>
      </div>
      {migrations.map((migration) => (
        <MigrationCard key={migration.migration} migration={migration} />
      ))}
    </div>
  );
}

/** One migration: a collapsible card that starts open when it contains destructive DDL. */
export function MigrationCard({ migration }: { migration: MigrationSqlSummary }) {
  const { counts, statements, unreadable } = migration;
  return (
    <Card variant="inset">
      <Collapsible defaultOpen={counts.destructive > 0} label={<CardLabel migration={migration} />}>
        {unreadable ? (
          <p className="text-faint text-xs">migration.sql could not be read.</p>
        ) : statements.length === 0 ? (
          <p className="text-faint text-xs">No statements.</p>
        ) : (
          <div className="flex flex-col gap-2">
            {statements.map((statement, index) => (
              <StatementRow key={`${index}:${statement.kind}`} statement={statement} />
            ))}
          </div>
        )}
      </Collapsible>
    </Card>
  );
}

function CardLabel({ migration }: { migration: MigrationSqlSummary }) {
  const { counts, migration: name, statements, unreadable } = migration;
  return (
    <span className="flex min-w-0 flex-1 items-center gap-2">
      <span className="min-w-0 truncate font-mono text-text" title={name}>
        {name}
      </span>
      {unreadable ? (
        <Badge className="shrink-0" tone="amber">
          unreadable
        </Badge>
      ) : (
        <>
          {counts.destructive > 0 ? (
            <Badge className="shrink-0" tone="red">
              {counts.destructive} destructive
            </Badge>
          ) : null}
          {counts.warn > 0 ? (
            <Badge className="shrink-0" tone="amber">
              {counts.warn} warning{plural(counts.warn)}
            </Badge>
          ) : null}
          <span className="shrink-0 text-faint">
            {statements.length} statement{plural(statements.length)}
          </span>
        </>
      )}
    </span>
  );
}

function StatementRow({ statement }: { statement: SqlStatement }) {
  return (
    <div className="flex items-start gap-2">
      <Badge className="mt-0.5 shrink-0" tone={severityTone(statement.severity)}>
        {statement.severity}
      </Badge>
      <SqlCode sql={statement.sql} />
    </div>
  );
}

/** Syntax-highlighted SQL via Prism, themed with our design tokens (see {@link SQL_THEME}). */
function SqlCode({ sql }: { sql: string }) {
  return (
    <Highlight code={sql} language="sql" theme={SQL_THEME}>
      {({ getLineProps, getTokenProps, tokens }) => (
        <pre className="min-w-0 flex-1 overflow-x-auto whitespace-pre-wrap break-words font-mono text-xs">
          {tokens.map((line, lineIndex) => (
            <div key={lineIndex} {...getLineProps({ line })}>
              {line.map((token, tokenIndex) => (
                <span key={tokenIndex} {...getTokenProps({ token })} />
              ))}
            </div>
          ))}
        </pre>
      )}
    </Highlight>
  );
}
