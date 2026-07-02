/**
 * Pure bundled-pg-tools version selection — electron-free so it is unit-testable.
 *
 * Why matching matters: pg_dump can only dump servers up to its own major (it
 * refuses newer ones), and pg_restore >= 17 emits `SET transaction_timeout` in its
 * preamble, which servers < 17 reject — the restore succeeds but exits 1. The
 * safest bundled pair is therefore the smallest major >= the server's.
 */

/** Postgres major from `server_version_num` (e.g. 160014 -> 16). */
export function majorFromVersionNum(versionNum: number): number {
  return Math.floor(versionNum / 10_000);
}

/**
 * Warning when the server is newer than every bundled tools major — pg_dump
 * refuses servers newer than itself, so snapshot/backup/clone would all fail.
 * Undefined when compatible or when nothing is bundled (can't judge).
 */
export function toolsCompatibilityWarning(serverVersion: string, serverMajor: number, available: number[]): string | undefined {
  const newest = available.length > 0 ? Math.max(...available) : null;
  if (newest === null || !(serverMajor > newest)) {
    return undefined;
  }
  return `Postgres ${serverVersion} is newer than this app's bundled tools (v${newest}) — snapshot, backup, and clone operations will fail. Update the app or use a Postgres ${newest} (or older) server.`;
}

/**
 * Pick the bundled tools major for a server: exact match, else the smallest
 * bundled major >= the server's, else the newest bundled (pg_dump will then fail
 * with its own clear "server version mismatch" message). Null server major
 * (version unknown) picks the newest. Null when nothing is bundled.
 */
export function pickPgMajor(available: number[], serverMajor: number | null): number | null {
  const sorted = [...available].sort((a, b) => a - b);
  if (sorted.length === 0) {
    return null;
  }
  if (serverMajor === null) {
    return sorted[sorted.length - 1];
  }
  return sorted.find((major) => major >= serverMajor) ?? sorted[sorted.length - 1];
}
