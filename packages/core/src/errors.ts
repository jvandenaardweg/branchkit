/**
 * Typed guard-refusal contract. A {@link RefusalError} means a guard declined to run
 * the operation (pinned DB, promote-safety, missing confirmation) — the caller's to
 * fix — as opposed to an operation that ran and failed. The CLI maps refusals to
 * exit 2 and everything else to exit 1; matching is by type/marker, never by
 * message text. Dependency-free and renderer-safe.
 */
export class RefusalError extends Error {
  override readonly name: string = "RefusalError";
  /** Marker so the check survives duplicate module instances across bundles. */
  readonly isRefusal = true;
}

/** What an error says, for a line that goes on after it. */
export const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

export function isRefusalError(error: unknown): boolean {
  return error instanceof Error && (error as { isRefusal?: unknown }).isRefusal === true;
}
