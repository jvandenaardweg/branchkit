/**
 * Migration SQL inspection: split a migration's `.sql` into statements, classify each
 * by how risky its DDL is, and assemble a per-worktree diff from an
 * {@link MigrationAssessment}'s ahead/pending/behind name sets.
 *
 * PURE and dependency-free (only a type-only import of the assessment shape, which is
 * erased) so it is safe to import from both the Node CLI/main process and the browser
 * renderer. All SQL parsing is a single-pass, quote/comment-aware tokenizer — no regex
 * over the raw text — so a `;` or keyword inside a string, identifier, dollar-quoted
 * body, or comment is never mistaken for structure.
 *
 * The severity model is ORM-agnostic: it keys off standard SQL DDL keywords, so it
 * works for any adapter whose migrations are `;`-terminated SQL (Prisma, Drizzle, …).
 */
import type { MigrationAssessment } from "./worktree-migrations";

export type SqlSeverity = "destructive" | "info" | "warn";

export type SqlStatementKind =
  | "add_column_not_null"
  | "alter_column_type"
  | "drop_column"
  | "drop_constraint"
  | "drop_index"
  | "drop_table"
  | "drop_type"
  | "other"
  | "set_not_null";

export interface SqlStatement {
  kind: SqlStatementKind;
  severity: SqlSeverity;
  /** The statement's source SQL, comments stripped, trimmed (no trailing `;`). */
  sql: string;
}

export interface MigrationDiffCounts {
  destructive: number;
  /** Total statements (info is `total - destructive - warn`). */
  total: number;
  warn: number;
}

/** Which of the assessment's name sets a migration belongs to. */
export type MigrationRelation = "ahead" | "behind" | "behind_origin" | "pending";

/** The classified statements of one migration plus their rolled-up counts. */
export interface MigrationSqlScan {
  counts: MigrationDiffCounts;
  statements: SqlStatement[];
  /** True when the migration.sql could not be read; counts are zero, statements empty. */
  unreadable?: boolean;
}

/** A {@link MigrationSqlScan} tagged with which migration + set it came from. */
export type MigrationSqlSummary = MigrationSqlScan & {
  migration: string;
  relation: MigrationRelation;
};

export interface MigrationDiff {
  counts: MigrationDiffCounts;
  migrations: MigrationSqlSummary[];
}

const SEVERITY_RANK: Record<SqlSeverity, number> = { info: 0, warn: 1, destructive: 2 };

/** Empty counts — the identity for {@link sumCounts} and the value for zero statements. */
function emptyCounts(): MigrationDiffCounts {
  return { destructive: 0, total: 0, warn: 0 };
}

/**
 * Traversal defense shared by every {@link MigrationAdapter}, independent of an ORM's
 * own naming rules: reject an empty name or anything that could escape the migrations
 * directory. Adapters layer their own naming pattern (e.g. Prisma's timestamp folder)
 * on top of this.
 */
export function isSafeMigrationName(name: string): boolean {
  return name.length > 0 && !name.includes("/") && !name.includes("\\") && !name.includes("..");
}

/**
 * If `sql[i]` opens a dollar-quoted string (`$$` or `$tag$`), return the full opening
 * tag; otherwise null (a bare `$` that is part of an operator/identifier). The tag
 * body follows unquoted-identifier rules (letters, digits, underscore).
 */
function matchDollarTag(sql: string, i: number): string | null {
  let j = i + 1;
  while (j < sql.length && /[A-Za-z0-9_]/.test(sql[j])) {
    j += 1;
  }
  return sql[j] === "$" ? sql.slice(i, j + 1) : null;
}

function isWhitespace(c: string): boolean {
  return c === " " || c === "\t" || c === "\n" || c === "\r" || c === "\f" || c === "\v";
}

/**
 * Split a migration's SQL into statements on top-level `;`. Single-pass state machine:
 * `--` line comments and **nested** `/* *\/` block comments are stripped; `'…'`
 * strings (with `''` escapes), `"…"` identifiers (with `""` escapes), and `$$`/`$tag$`
 * dollar-quoted bodies are consumed whole so a `;` inside them never splits. Fragments
 * that are only comments/whitespace are dropped; a trailing unterminated statement is
 * kept. Emitted statements are comment-free and trimmed.
 *
 * Exported for direct testing — it is the riskiest part of the classifier.
 */
export function splitSqlStatements(sql: string): string[] {
  const statements: string[] = [];
  let buf = "";
  let sawContent = false;
  const flush = () => {
    const trimmed = buf.trim();
    if (trimmed && sawContent) {
      statements.push(trimmed);
    }
    buf = "";
    sawContent = false;
  };

  let i = 0;
  const n = sql.length;
  while (i < n) {
    const c = sql[i];
    const next = sql[i + 1];

    // Line comment: skip to end of line (the newline itself is kept as a separator).
    if (c === "-" && next === "-") {
      i += 2;
      while (i < n && sql[i] !== "\n") {
        i += 1;
      }
      continue;
    }

    // Block comment, nested. Replaced by a single space so tokens can't fuse.
    if (c === "/" && next === "*") {
      i += 2;
      let depth = 1;
      while (i < n && depth > 0) {
        if (sql[i] === "/" && sql[i + 1] === "*") {
          depth += 1;
          i += 2;
        } else if (sql[i] === "*" && sql[i + 1] === "/") {
          depth -= 1;
          i += 2;
        } else {
          i += 1;
        }
      }
      buf += " ";
      continue;
    }

    // Single-quoted string or double-quoted identifier (doubled quote = escape).
    if (c === "'" || c === '"') {
      const start = i;
      i += 1;
      while (i < n) {
        if (sql[i] === c && sql[i + 1] === c) {
          i += 2;
          continue;
        }
        if (sql[i] === c) {
          i += 1;
          break;
        }
        i += 1;
      }
      buf += sql.slice(start, i);
      sawContent = true;
      continue;
    }

    // Dollar-quoted string body.
    if (c === "$") {
      const tag = matchDollarTag(sql, i);
      if (tag) {
        const start = i;
        i += tag.length;
        const close = sql.indexOf(tag, i);
        i = close === -1 ? n : close + tag.length;
        buf += sql.slice(start, i);
        sawContent = true;
        continue;
      }
    }

    if (c === ";") {
      flush();
      i += 1;
      continue;
    }

    buf += c;
    if (!isWhitespace(c)) {
      sawContent = true;
    }
    i += 1;
  }
  flush();
  return statements;
}

/**
 * Replace the *contents* of string/identifier/dollar-quoted regions with spaces so
 * keyword matching can never see data or object names — only the SQL keywords that
 * sit outside quotes. Length-preserving (positions stay aligned).
 */
function maskLiterals(sql: string): string {
  let out = "";
  let i = 0;
  const n = sql.length;
  while (i < n) {
    const c = sql[i];
    if (c === "'" || c === '"') {
      const start = i;
      i += 1;
      while (i < n) {
        if (sql[i] === c && sql[i + 1] === c) {
          i += 2;
          continue;
        }
        if (sql[i] === c) {
          i += 1;
          break;
        }
        i += 1;
      }
      out += " ".repeat(i - start);
      continue;
    }
    if (c === "$") {
      const tag = matchDollarTag(sql, i);
      if (tag) {
        const start = i;
        const close = sql.indexOf(tag, i + tag.length);
        i = close === -1 ? n : close + tag.length;
        out += " ".repeat(i - start);
        continue;
      }
    }
    out += c;
    i += 1;
  }
  return out;
}

/** Split a (masked) statement on top-level commas — outside any parentheses. */
function splitClauses(masked: string): string[] {
  const clauses: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < masked.length; i += 1) {
    const c = masked[i];
    if (c === "(") {
      depth += 1;
    } else if (c === ")") {
      depth = Math.max(0, depth - 1);
    } else if (c === "," && depth === 0) {
      clauses.push(masked.slice(start, i));
      start = i + 1;
    }
  }
  clauses.push(masked.slice(start));
  return clauses;
}

/** Classify one comma-separated action clause (already masked + uppercased). */
function classifyClause(s: string): { kind: SqlStatementKind; severity: SqlSeverity } {
  // Destructive rules first (data loss), then warn (potentially locking / lossy).
  if (/\bDROP\s+TABLE\b/.test(s)) {
    return { kind: "drop_table", severity: "destructive" };
  }
  if (/\bDROP\s+COLUMN\b/.test(s)) {
    return { kind: "drop_column", severity: "destructive" };
  }
  // A new NOT NULL column with no DEFAULT rejects existing rows; WITH a default it is safe.
  if (/\bADD\s+COLUMN\b/.test(s) && /\bNOT\s+NULL\b/.test(s) && !/\bDEFAULT\b/.test(s)) {
    return { kind: "add_column_not_null", severity: "destructive" };
  }
  if (/\bALTER\s+COLUMN\b[\s\S]*?\bSET\s+NOT\s+NULL\b/.test(s)) {
    return { kind: "set_not_null", severity: "destructive" };
  }
  if (/\bALTER\s+COLUMN\b[\s\S]*?\b(?:SET\s+DATA\s+)?TYPE\b/.test(s)) {
    return { kind: "alter_column_type", severity: "warn" };
  }
  if (/\bDROP\s+INDEX\b/.test(s)) {
    return { kind: "drop_index", severity: "warn" };
  }
  if (/\bDROP\s+CONSTRAINT\b/.test(s)) {
    return { kind: "drop_constraint", severity: "warn" };
  }
  if (/\bDROP\s+TYPE\b/.test(s)) {
    return { kind: "drop_type", severity: "warn" };
  }
  return { kind: "other", severity: "info" };
}

/**
 * Classify one statement by its most severe comma-separated action clause. Evaluating
 * per clause keeps DEFAULT detection scoped: `ADD COLUMN a int DEFAULT 0, ADD COLUMN b
 * int NOT NULL` stays destructive (the first clause's DEFAULT can't mask the second).
 */
function classifyStatement(sql: string): SqlStatement {
  const clauses = splitClauses(maskLiterals(sql).toUpperCase());
  let best: { kind: SqlStatementKind; severity: SqlSeverity } = { kind: "other", severity: "info" };
  for (const clause of clauses) {
    const candidate = classifyClause(clause);
    if (SEVERITY_RANK[candidate.severity] > SEVERITY_RANK[best.severity]) {
      best = candidate;
    }
  }
  return { kind: best.kind, severity: best.severity, sql };
}

function countStatements(statements: SqlStatement[]): MigrationDiffCounts {
  const counts = emptyCounts();
  counts.total = statements.length;
  for (const statement of statements) {
    if (statement.severity === "destructive") {
      counts.destructive += 1;
    } else if (statement.severity === "warn") {
      counts.warn += 1;
    }
  }
  return counts;
}

/** Split + classify a migration's SQL into a {@link MigrationSqlScan}. */
export function scanMigrationSql(sql: string): MigrationSqlScan {
  const statements = splitSqlStatements(sql).map(classifyStatement);
  return { counts: countStatements(statements), statements };
}

/** {@link scanMigrationSql}, or an `unreadable` zero-count scan when the SQL is null. */
export function scanMigration(sql: string | null): MigrationSqlScan {
  if (sql === null) {
    return { counts: emptyCounts(), statements: [], unreadable: true };
  }
  return scanMigrationSql(sql);
}

/** Sum counts across scans; empty input → zeros. */
export function sumCounts(counts: MigrationDiffCounts[]): MigrationDiffCounts {
  return counts.reduce<MigrationDiffCounts>(
    (acc, c) => ({ destructive: acc.destructive + c.destructive, total: acc.total + c.total, warn: acc.warn + c.warn }),
    emptyCounts()
  );
}

/**
 * Assemble the full diff from an assessment's name sets. Ahead + pending read from the
 * worktree's own migrations dir; behind reads from the **main checkout** (that is where
 * those migrations live — the worktree branched before them). A null `mainDir` marks
 * behind entries `unreadable` without invoking the reader. Behind-origin migrations
 * exist only on origin's default branch, never on local disk, so they are always
 * `unreadable` (pull main to see their SQL). Order: ahead → pending → behind →
 * behind_origin. `readMigrationSql` is injected so this stays filesystem-free.
 */
export async function buildMigrationDiff({
  assessment,
  mainDir,
  readMigrationSql,
  worktreeDir,
}: {
  assessment: Pick<MigrationAssessment, "ahead" | "behind" | "pending"> & Partial<Pick<MigrationAssessment, "behindOrigin">>;
  mainDir: string | null;
  readMigrationSql: (dir: string, name: string) => Promise<string | null>;
  worktreeDir: string;
}): Promise<MigrationDiff> {
  const summarize = async (name: string, relation: MigrationRelation, dir: string | null): Promise<MigrationSqlSummary> => {
    const sql = dir === null ? null : await readMigrationSql(dir, name);
    return { ...scanMigration(sql), migration: name, relation };
  };

  const migrations: MigrationSqlSummary[] = await Promise.all([
    ...assessment.ahead.map((name) => summarize(name, "ahead", worktreeDir)),
    ...assessment.pending.map((name) => summarize(name, "pending", worktreeDir)),
    ...assessment.behind.map((name) => summarize(name, "behind", mainDir)),
    ...(assessment.behindOrigin ?? []).map((name) => summarize(name, "behind_origin", null)),
  ]);
  return { counts: sumCounts(migrations.map((m) => m.counts)), migrations };
}
