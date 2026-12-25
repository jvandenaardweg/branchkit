/**
 * Typed guard-refusal contract. A {@link RefusalError} means a guard declined to run
 * the operation (pinned DB, promote-safety, missing confirmation) — the caller's to
 * fix — as opposed to an operation that ran and failed. The CLI maps refusals to
 * exit 2 and everything else to exit 1; matching is by type/marker, never by
 * message text. Dependency-free and renderer-safe.
 */

/**
 * What went wrong, for a program: the `code` next to an error in the CLI's `--json`. A script goes by these, so one never gets
 * another name or meaning. Its README says what each means, and a test holds the two together.
 */
export const ERROR_CODES = [
  "already-exists",
  "bad-base",
  "bad-connection-string",
  "bad-env-file",
  "bad-name",
  "bad-project-file",
  "bad-setup",
  "breaks-rule",
  "cant-update",
  "changed-meanwhile",
  "changed-since-merge",
  "copy-failed",
  "detached-head",
  "failed",
  "git-config",
  "git-hook",
  "has-own-database",
  "has-subscription",
  "in-use",
  "main-behind-origin",
  "merge-failed",
  "merge-not-noted",
  "migrations-ahead",
  "migrations-behind",
  "migrations-differ",
  "migrations-failed",
  "migrations-pending",
  "migrations-unchecked",
  "migrations-unreadable",
  "missing-rights",
  "name-taken",
  "needs-yes",
  "no-base",
  "no-checkpoint",
  "no-connection-string",
  "no-database",
  "no-main-branch",
  "no-merge-start",
  "no-pg-tools",
  "no-primary-key",
  "no-program",
  "no-repository",
  "no-setup",
  "not-a-branch-database",
  "not-found",
  "nothing-to-share",
  "nothing-to-undo",
  "old-collation",
  "pg-tools-failed",
  "plan-changed",
  "postgres-error",
  "primary-checkout",
  "protected",
  "remote-server",
  "secret-in-text",
  "set-by-project",
  "snapshot-failed",
  "table-not-mergeable",
  "tables-differ",
  "undecided",
  "undo-lost",
  "unreachable-server",
  "update-failed",
  "usage",
  "wrong-checkout",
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

/** The code of any error: `postgres-error` for what the server says, and `failed` for what nobody here gave a code. */
export function codeOf(error: unknown): ErrorCode {
  const { code, severity } = (error ?? {}) as { code?: unknown; severity?: unknown };
  // Node and Postgres have a `code` of their own on their errors.
  return ERROR_CODES.find((known) => known === code) ?? (severity === undefined ? "failed" : "postgres-error");
}
