import { migrationSqlSummary, type StatusTone } from "@branchkit/core/promote-presentation";
import { Button } from "@branchkit/ui/components/button";
import { Collapsible } from "@branchkit/ui/components/collapsible";
import { EmptyState } from "@branchkit/ui/components/empty-state";
import { Notice } from "@branchkit/ui/components/notice";
import { SegmentedControl } from "@branchkit/ui/components/segmented-control";
import { Spinner } from "@branchkit/ui/components/spinner";
import { cn } from "@branchkit/ui/lib/utils";
import type { MigrationDiff, MigrationRelation, MigrationSqlSummary, SqlSeverity, SqlStatement, WorktreeNode } from "@shared/domain";
import { Highlight, type PrismTheme } from "prism-react-renderer";
import { memo, useEffect, useMemo, useState } from "react";

import { copyText } from "../lib/copy-text";
import { DataDiffView } from "./data-diff-view";
import { ArrowLeftIcon, CopyIcon, RefreshIcon } from "./icons";
import { StatusToneIcon } from "./status-pill";
import { useToast } from "./ui/toast";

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
    { types: ["comment"], style: { color: "var(--muted-foreground)", fontStyle: "italic" } },
    { types: ["operator", "punctuation"], style: { color: "var(--muted-foreground)" } },
    { types: ["function"], style: { color: "var(--foreground)" } },
  ],
};

/** One diff section's fixed heading copy + accent, keyed by relation. */
const SECTIONS: Array<{ description: string; relation: MigrationRelation; textClass: string; title: string; tone: StatusTone }> = [
  { relation: "ahead", title: "AHEAD", description: "applied here, not on main", textClass: "text-red", tone: "red" },
  { relation: "pending", title: "PENDING", description: "on disk, not applied", textClass: "text-amber", tone: "amber" },
  { relation: "behind", title: "BEHIND", description: "on main, missing here", textClass: "text-red", tone: "red" },
  { relation: "behind_origin", title: "BEHIND ORIGIN", description: "on origin, not pulled to main", textClass: "text-red", tone: "red" },
];

function plural(n: number): string {
  return n === 1 ? "" : "s";
}

const TONE_TEXT: Record<StatusTone, string> = { amber: "text-amber", green: "text-green", muted: "text-muted-foreground", red: "text-red" };

export type ReviewChangesView = "schema" | "data";

/**
 * The dedicated review-changes screen for one worktree, with two views behind a
 * segmented control: **Schema** (ahead/pending/behind migrations, each migration's
 * SQL split into statements and classified by severity) and **Data** (which tables'
 * content differs from the current base, with row-level drill-down). Rendered in
 * place of the topology split-panes (the project header + sidebar stay), so `← Back`
 * restores the prior selection and split untouched. Every label + tone comes from core
 * presentation — nothing is re-derived here.
 */
export function ReviewChangesScreen({
  onBack,
  onViewChange,
  projectId,
  view,
  worktree,
}: {
  onBack: () => void;
  /** The active view lives in the route's search params so deep links land on the right one. */
  onViewChange: (view: ReviewChangesView) => void;
  projectId: string;
  view: ReviewChangesView;
  worktree: WorktreeNode;
}) {
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex items-center justify-between gap-3 border-border border-b px-6 py-3">
        <div className="flex min-w-0 items-center gap-3">
          <Button onClick={onBack} size="sm" variant="ghost">
            <ArrowLeftIcon data-icon="inline-start" />
            Back
          </Button>
          <h2 className="min-w-0 truncate font-medium text-foreground text-sm" title={worktree.branch ?? worktree.dbName}>
            Review changes — {worktree.branch ?? worktree.dbName} vs base
          </h2>
        </div>
        <SegmentedControl
          onValueChange={onViewChange}
          options={[
            { label: "Schema", value: "schema" },
            { label: "Data", value: "data" },
          ]}
          value={view}
        />
      </div>
      {view === "schema" ? (
        <SchemaDiffView projectId={projectId} worktree={worktree} />
      ) : (
        <DataDiffView projectId={projectId} worktree={worktree} />
      )}
    </div>
  );
}

/** The Schema view: the worktree's classified migration SQL, refetched by Refresh. */
export function SchemaDiffView({ projectId, worktree }: { projectId: string; worktree: WorktreeNode }) {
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
      <div className="flex items-center justify-between gap-3 px-6 pt-3">
        {diff && summary.known ? <p className={cn("text-xs", TONE_TEXT[summary.tone])}>{summary.summary}</p> : <span />}
        <Button aria-label="Refresh" disabled={loading} onClick={reload} size="sm" square variant="outline">
          {loading ? <Spinner aria-hidden className="size-3.5" /> : <RefreshIcon />}
        </Button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto p-6 pt-3">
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
    return <DiffLoading />;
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
          key={section.relation}
          migrations={diff.migrations.filter((migration) => migration.relation === section.relation)}
          relation={section.relation}
          textClass={section.textClass}
          title={section.title}
          tone={section.tone}
        />
      ))}
    </div>
  );
}

/**
 * Section-list skeleton shown while the diff loads — shared by the screen and the deep-link
 * route so both render the same placeholder. A couple of tone-neutral pulsing sections stand
 * in for the ahead/pending/behind lists.
 */
export function DiffLoading() {
  return (
    <div aria-busy="true" className="flex animate-pulse flex-col gap-6 motion-reduce:animate-none" role="status">
      <span className="sr-only">Loading schema changes…</span>
      {[0, 1].map((section) => (
        <div className="flex flex-col gap-2" key={section}>
          <div className="h-3 w-40 rounded bg-surface-3" />
          <div className="divide-y divide-border border-border border-t border-b">
            {[0, 1, 2].map((row) => (
              <div className="flex items-center gap-2 py-2.5 pl-3" key={row}>
                <div className="h-3 w-64 rounded bg-surface-2" />
                <div className="h-3 w-16 rounded bg-surface-2" />
              </div>
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}

function DiffSection({
  description,
  migrations,
  relation,
  textClass,
  title,
  tone,
}: {
  description: string;
  migrations: MigrationSqlSummary[];
  relation: MigrationRelation;
  textClass: string;
  title: string;
  tone: StatusTone;
}) {
  if (migrations.length === 0) {
    return null;
  }
  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center gap-2 text-xs">
        <span className={cn("flex items-center gap-1.5 font-medium", textClass)}>
          <StatusToneIcon state={relation} tone={tone} />
          {title}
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
 * when it contains destructive DDL. Memoized: the screen re-renders on every topology
 * push, and rows' inputs only change when the diff itself is refetched.
 */
export const MigrationRow = memo(function MigrationRow({ migration }: { migration: MigrationSqlSummary }) {
  const { counts, migration: name, relation, statements, unreadable } = migration;
  // Behind-origin migrations exist only on origin's ref — no local file to read, so
  // "unreadable" would wrongly suggest a broken migration.
  const onOriginOnly = relation === "behind_origin";
  const meta = onOriginOnly
    ? "on origin only"
    : unreadable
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
            <span className={cn("shrink-0 text-xs", unreadable && !onOriginOnly ? "text-amber" : "text-faint")}>{meta}</span>
          </span>
        }
      >
        {onOriginOnly ? (
          <p className="text-faint text-xs">SQL not available locally — pull the main checkout to view it.</p>
        ) : unreadable ? (
          <p className="text-faint text-xs">migration.sql could not be read.</p>
        ) : statements.length === 0 ? (
          <p className="text-faint text-xs">No statements.</p>
        ) : (
          <SqlBlock statements={statements} />
        )}
      </Collapsible>
    </div>
  );
});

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
  destructive: "bg-red-soft text-red-bright",
  warn: "bg-amber-soft text-amber",
  info: "bg-surface-3 text-muted-foreground",
};

const SQL_SCROLL_CLASS = "overflow-x-auto rounded-md bg-surface-2 py-1 font-mono text-xs leading-relaxed";

/** A migration's SQL as a Prism-highlighted code block with a severity-tinted line-number gutter. */
function SqlBlock({ statements }: { statements: SqlStatement[] }) {
  // Statements are immutable per diff fetch; the char-by-char normalization
  // scan must not re-run on unrelated parent re-renders.
  const { code, severities } = useMemo(() => buildBlock(statements), [statements]);
  const toast = useToast();
  const copy = async () => {
    const ok = await copyText(code);
    toast(ok ? { title: "SQL copied" } : { description: "Could not copy the SQL to the clipboard.", title: "Copy failed", type: "error" });
  };
  return (
    <div className="relative">
      <Button aria-label="Copy SQL" className="absolute top-1 right-1 z-10" onClick={copy} size="icon-xs" variant="ghost">
        <CopyIcon aria-hidden />
      </Button>
      <Highlight code={code} language="sql" theme={SQL_THEME}>
        {({ getLineProps, getTokenProps, tokens }) => (
          // biome-ignore lint/a11y/noNoninteractiveTabindex: a scrollable code region is intentionally keyboard-focusable so long SQL can be scrolled without a mouse.
          <div aria-label="SQL statements" className={SQL_SCROLL_CLASS} role="group" tabIndex={0}>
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
    </div>
  );
}
