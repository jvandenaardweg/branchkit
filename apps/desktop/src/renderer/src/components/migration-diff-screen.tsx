import { migrationSqlSummary, type StatusTone } from "@pg-worktrees/core/promote-presentation";
import { Button } from "@pg-worktrees/ui/components/button";
import { Collapsible } from "@pg-worktrees/ui/components/collapsible";
import { EmptyState } from "@pg-worktrees/ui/components/empty-state";
import { Notice } from "@pg-worktrees/ui/components/notice";
import { cn } from "@pg-worktrees/ui/lib/utils";
import type { MigrationDiff, MigrationRelation, MigrationSqlSummary, SqlSeverity, SqlStatement, WorktreeNode } from "@shared/domain";
import { Highlight, type PrismTheme } from "prism-react-renderer";
import { useEffect, useState } from "react";
import { RefreshIcon } from "./icons";

/**
 * Prism theme driven entirely by our design tokens (via raw `var(--*)` tokens), so the SQL
 * highlighting stays consistent with the rest of the app — keywords purple, strings and
 * quoted identifiers green, numbers amber, comments faint, punctuation/operators muted.
 * Using CSS variables (not hex) means it follows any future theme without a code change.
 */
const SQL_THEME: PrismTheme = {
  plain: { color: "var(--foreground)" },
  styles: [
    { types: ["keyword"], style: { color: "var(--purple)" } },
    { types: ["string", "char", "variable"], style: { color: "var(--green)" } },
    { types: ["number", "boolean"], style: { color: "var(--amber-bright)" } },
    { types: ["comment"], style: { color: "var(--faint)", fontStyle: "italic" } },
    { types: ["operator", "punctuation"], style: { color: "var(--muted-foreground)" } },
    { types: ["function"], style: { color: "var(--foreground)" } },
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

const TONE_TEXT: Record<StatusTone, string> = { amber: "text-amber", green: "text-green", muted: "text-muted-foreground", red: "text-red" };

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
      <div className="flex items-start justify-between gap-3 border-border border-b px-6 py-3">
        <div className="flex min-w-0 items-center gap-3">
          <Button onClick={onBack} size="sm" variant="ghost">
            ← Back
          </Button>
          <div className="min-w-0">
            <h2 className="truncate font-medium text-foreground text-sm" title={worktree.branch ?? worktree.dbName}>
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
      {/* Flat list: hairline dividers between migrations, no per-row boxes. */}
      <div className="divide-y divide-border border-border border-t border-b">
        {migrations.map((migration) => (
          <MigrationRow key={migration.migration} migration={migration} />
        ))}
      </div>
    </div>
  );
}

/** The worst severity across a migration's statements — drives the left rail color. */
function worstSeverity(counts: MigrationSqlSummary["counts"]): SqlSeverity {
  if (counts.destructive > 0) {
    return "destructive";
  }
  if (counts.warn > 0) {
    return "warn";
  }
  return "info";
}

/** Left rail per migration: colored only when the migration has destructive/warn DDL. */
const RAIL: Record<SqlSeverity, string> = {
  destructive: "border-red",
  warn: "border-amber",
  info: "border-transparent",
};

/**
 * One migration in the flat list: a left severity rail, a collapsible header (full folder
 * name + a compact statement count), and — when open — the line-numbered SQL. Starts open
 * when it contains destructive DDL.
 */
export function MigrationRow({ migration }: { migration: MigrationSqlSummary }) {
  const { counts, migration: name, statements, unreadable } = migration;
  const meta = unreadable
    ? "unreadable"
    : statements.length === 0
      ? "no changes"
      : `${statements.length} statement${plural(statements.length)}`;
  return (
    <div className={cn("border-l-2 py-1.5 pl-3", RAIL[worstSeverity(counts)])}>
      <Collapsible
        defaultOpen={counts.destructive > 0}
        label={
          <span className="flex min-w-0 flex-1 items-center gap-2 py-0.5">
            <span className="min-w-0 truncate font-mono text-foreground text-sm" title={name}>
              {name}
            </span>
            <span className={cn("shrink-0 text-xs", unreadable ? "text-amber" : "text-faint")}>{meta}</span>
          </span>
        }
      >
        {unreadable ? (
          <p className="text-faint text-xs">migration.sql could not be read.</p>
        ) : statements.length === 0 ? (
          <p className="text-faint text-xs">No statements.</p>
        ) : (
          <SqlBlock statements={statements} />
        )}
      </Collapsible>
    </div>
  );
}

/** Collapse Prisma's internal alignment padding (outside string/identifier literals) to
 * single spaces so columns read cleanly; leading indentation and quoted contents are kept. */
function collapseSpaces(text: string): string {
  let out = "";
  let quote: string | null = null;
  let prevSpace = false;
  for (const char of text) {
    if (quote) {
      out += char;
      if (char === quote) {
        quote = null;
      }
      continue;
    }
    if (char === "'" || char === '"') {
      quote = char;
      out += char;
      prevSpace = false;
      continue;
    }
    if (char === " " || char === "\t") {
      if (!prevSpace) {
        out += " ";
      }
      prevSpace = true;
      continue;
    }
    out += char;
    prevSpace = false;
  }
  return out;
}

function normalizeSqlLine(line: string): string {
  const body = line.trimStart();
  const indent = line.slice(0, line.length - body.length);
  return `${indent}${collapseSpaces(body)}`.trimEnd();
}

/**
 * Concatenate a migration's statements into one code block (each terminated with `;`),
 * carrying a parallel per-line severity so the line-number gutter can be tinted by the
 * statement each line belongs to. Line count and severities stay index-aligned.
 */
function buildBlock(statements: SqlStatement[]): { code: string; severities: SqlSeverity[] } {
  const severities: SqlSeverity[] = [];
  const chunks: string[] = [];
  for (const statement of statements) {
    const normalized = statement.sql.split("\n").map(normalizeSqlLine).join("\n");
    const withSemicolon = normalized.endsWith(";") ? normalized : `${normalized};`;
    for (let i = 0; i < withSemicolon.split("\n").length; i += 1) {
      severities.push(statement.severity);
    }
    chunks.push(withSemicolon);
  }
  return { code: chunks.join("\n"), severities };
}

/** Line-number gutter tint by severity: neutral for info, amber for warn, red for destructive. */
const GUTTER: Record<SqlSeverity, string> = {
  destructive: "bg-red-soft text-red",
  warn: "bg-amber-soft text-amber",
  info: "bg-surface-3 text-faint",
};

/** A migration's SQL as a Prism-highlighted code block with a severity-tinted line-number gutter. */
function SqlBlock({ statements }: { statements: SqlStatement[] }) {
  const { code, severities } = buildBlock(statements);
  return (
    <Highlight code={code} language="sql" theme={SQL_THEME}>
      {({ getLineProps, getTokenProps, tokens }) => (
        <div className="overflow-x-auto rounded-md bg-surface-2 py-1 font-mono text-xs leading-relaxed">
          {tokens.map((line, index) => (
            <div key={index} {...getLineProps({ line, className: "flex items-stretch" })}>
              <span className={cn("mr-3 shrink-0 select-none px-2 text-right tabular-nums", GUTTER[severities[index] ?? "info"])}>
                {index + 1}
              </span>
              <span className="whitespace-pre pr-3">
                {line.map((token, tokenIndex) => (
                  <span key={tokenIndex} {...getTokenProps({ token })} />
                ))}
              </span>
            </div>
          ))}
        </div>
      )}
    </Highlight>
  );
}
