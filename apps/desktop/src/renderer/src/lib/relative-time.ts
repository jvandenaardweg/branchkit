/**
 * Relative "… ago" labels, computed from an injected `nowMs` (pair with `useNow()`)
 * so labels keep ticking even when no topology pushes arrive. Three entry points so
 * callers can't mix up seconds vs milliseconds vs ISO strings.
 */

export function relativeTime(thenMs: number, nowMs: number): string {
  const mins = Math.round((nowMs - thenMs) / 60_000);

  if (mins < 1) {
    return "just now";
  }

  if (mins < 60) {
    return `${mins}m ago`;
  }

  const hours = Math.round(mins / 60);

  if (hours < 24) {
    return `${hours}h ago`;
  }

  const days = Math.round(hours / 24);

  if (days < 7) {
    return `${days}d ago`;
  }

  if (days < 31) {
    return `${Math.round(days / 7)}w ago`;
  }

  const months = Math.round(days / 30);

  if (months < 12) {
    return `${months}mo ago`;
  }

  return `${Math.round(days / 365)}y ago`;
}

export function relativeTimeFromIso(iso: string, nowMs: number): string {
  return relativeTime(new Date(iso).getTime(), nowMs);
}

/** For git timestamps (`%ct`), which are epoch SECONDS. */
export function relativeTimeFromEpochSeconds(seconds: number, nowMs: number): string {
  return relativeTime(seconds * 1000, nowMs);
}
