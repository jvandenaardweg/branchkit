/**
 * Typed guard-refusal contract. A {@link RefusalError} means a guard declined to run
 * the operation (pinned DB, promote-safety, missing confirmation) — the caller's to
 * fix — as opposed to an operation that ran and failed. The CLI maps refusals to
 * exit 2 and everything else to exit 1; matching is by type/marker, never by
 * message text. Dependency-free and renderer-safe.
 */

/**
 * What went wrong, for a program: the `code` next to an error in the CLI's `--json`. A script goes by these, so one never gets
 * another name or meaning. docs/json-output.md says what each means, and a test holds the two together.
 */
export const ERROR_CODES = [
  "ALREADY_EXISTS",
  "BAD_BASE",
  "BAD_CONNECTION_STRING",
  "BAD_ENV_FILE",
  "BAD_NAME",
  "BAD_PROJECT_FILE",
  "BAD_SETUP",
  "BREAKS_RULE",
  "CANT_UPDATE",
  "CHANGED_MEANWHILE",
  "CHANGED_SINCE_MERGE",
  "COPY_FAILED",
  "DETACHED_HEAD",
  "FAILED",
  "GIT_CONFIG",
  "GIT_HOOK",
  "HAS_OWN_DATABASE",
  "HAS_SUBSCRIPTION",
  "IN_USE",
  "MAIN_BEHIND_ORIGIN",
  "MERGE_FAILED",
  "MERGE_NOT_NOTED",
  "MIGRATIONS_AHEAD",
  "MIGRATIONS_BEHIND",
  "MIGRATIONS_DIFFER",
  "MIGRATIONS_FAILED",
  "MIGRATIONS_PENDING",
  "MIGRATIONS_UNCHECKED",
  "MIGRATIONS_UNREADABLE",
  "MISSING_RIGHTS",
  "NAME_TAKEN",
  "NEEDS_YES",
  "NO_BASE",
  "NO_CHECKPOINT",
  "NO_CONNECTION_STRING",
  "NO_DATABASE",
  "NO_MAIN_BRANCH",
  "NO_MERGE_START",
  "NO_PG_TOOLS",
  "NO_PRIMARY_KEY",
  "NO_PROGRAM",
  "NO_REPOSITORY",
  "NO_SETUP",
  "NOT_A_BRANCH_DATABASE",
  "NOT_CHECKED_OUT",
  "NOT_FOUND",
  "NOTHING_TO_SHARE",
  "NOTHING_TO_UNDO",
  "OLD_COLLATION",
  "PG_TOOLS_FAILED",
  "PLAN_CHANGED",
  "POSTGRES_ERROR",
  "PRIMARY_CHECKOUT",
  "PROTECTED",
  "REMOTE_SERVER",
  "SECRET_IN_TEXT",
  "SET_BY_PROJECT",
  "SNAPSHOT_FAILED",
  "TABLE_NOT_MERGEABLE",
  "TABLES_DIFFER",
  "TESTS_REPLACE_ROWS",
  "UNDECIDED",
  "UNDO_LOST",
  "UNREACHABLE_SERVER",
  "UPDATE_FAILED",
  "USAGE",
  "WRONG_CHECKOUT",
] as const;

export type ErrorCode = (typeof ERROR_CODES)[number];

/** An error that says what it is by its `code`, as its text can change. */
export class CodedError extends Error {
  override readonly name: string = "CodedError";
  readonly code: ErrorCode;

  constructor(message: string, { code, ...options }: ErrorOptions & { code: ErrorCode }) {
    super(message, options);
    this.code = code;
  }
}

export class RefusalError extends CodedError {
  override readonly name: string = "RefusalError";
  /** Marker so the check survives duplicate module instances across bundles. */
  readonly isRefusal = true;
}

/** What an error says, for a line that goes on after it. One that stands for several, as when Node tried every address of a host, says nothing itself. */
export function messageOf(error: unknown): string {
  if (error instanceof AggregateError && error.message === "") {
    return [...new Set(error.errors.map(messageOf))].join("; ");
  }

  return error instanceof Error ? error.message : String(error);
}

export function isRefusalError(error: unknown): boolean {
  return error instanceof Error && (error as { isRefusal?: unknown }).isRefusal === true;
}

/** The code of any error: `POSTGRES_ERROR` for what the server says, and `FAILED` for what nobody here gave a code. */
export function codeOf(error: unknown): ErrorCode {
  const { code, severity } = (error ?? {}) as { code?: unknown; severity?: unknown };

  // Node and Postgres have a `code` of their own on their errors.
  return ERROR_CODES.find((known) => known === code) ?? (severity === undefined ? "FAILED" : "POSTGRES_ERROR");
}
