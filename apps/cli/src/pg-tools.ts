/**
 * Locate pg_dump/pg_restore for the standalone CLI. There is no app bundle to lean
 * on, so it uses the tools already on the machine: `$BRANCHKIT_PG_DIR` (a directory
 * of `<major>/bin` bundles) wins, else every client-tools install it can find — the
 * pg_dump/pg_restore on PATH plus versioned installs (Homebrew `postgresql@N`,
 * Postgres.app, Debian/RHEL layouts).
 *
 * Collecting every major matters: the shared runner picks the smallest tools major
 * >= the server's, because newer tools break restores into older servers (pg_restore
 * 17+ emits `SET transaction_timeout`, which a v16 server rejects, so the restore
 * exits 1). A Homebrew `postgresql@18` on PATH next to a keg-only `postgresql@16`
 * must therefore still restore into a v16 server with the v16 tools.
 *
 * The runner (in the node package) addresses tools as `<root>/<major>/bin/<tool>`, so the
 * found tools are bridged with symlinks in a per-user cache directory (never a shared
 * tmp dir: the links are executed).
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, rmSync, symlinkSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";

import { RefusalError } from "@branchkit/core/errors";

function onPath(tool: string): string | null {
  try {
    return execFileSync("sh", ["-c", `command -v ${tool}`], { encoding: "utf8" }).trim() || null;
  } catch {
    return null;
  }
}

/** Major from `pg_dump --version` (e.g. "pg_dump (PostgreSQL) 18.4 (Homebrew)" → 18). */
export function parsePgMajor(versionOutput: string): number | null {
  const match = versionOutput.match(/\)\s*(\d+)/);
  return match ? Number(match[1]) : null;
}

/** `<parent>/<entry><suffix>` for every entry of parent whose name matches, or none when parent is missing. */
function entriesOf(parent: string, pattern: RegExp, suffix: string): string[] {
  try {
    return readdirSync(parent)
      .filter((entry) => pattern.test(entry))
      .map((entry) => join(parent, entry, suffix));
  } catch {
    return [];
  }
}

/** Well-known directories that hold versioned client tools, besides PATH. */
export function versionedBinDirs(): string[] {
  return [
    ...["/opt/homebrew/opt", "/usr/local/opt"].flatMap((opt) => [...entriesOf(opt, /^postgresql@\d+$/, "bin"), join(opt, "libpq", "bin")]),
    ...entriesOf("/Applications/Postgres.app/Contents/Versions", /^\d+$/, "bin"),
    ...entriesOf("/usr/lib/postgresql", /^\d+$/, "bin"),
    ...entriesOf("/usr", /^pgsql-\d+$/, "bin"),
  ];
}

/** Bin directories holding both tools, keyed by major; earlier candidates win a major. */
export function toolDirsByMajor(candidates: string[], majorOf: (pgDump: string) => number | null): Map<number, string> {
  const byMajor = new Map<number, string>();
  for (const dir of candidates) {
    const pgDump = join(dir, "pg_dump");
    if (!(existsSync(pgDump) && existsSync(join(dir, "pg_restore")))) {
      continue;
    }
    const major = majorOf(pgDump);
    if (major !== null && !byMajor.has(major)) {
      byMajor.set(major, dir);
    }
  }
  return byMajor;
}

function majorOfTool(pgDump: string): number | null {
  try {
    return parsePgMajor(execFileSync(pgDump, ["--version"], { encoding: "utf8" }));
  } catch {
    return null;
  }
}

export function pgToolsRoot(env: Record<string, string | undefined> = process.env): string {
  if (env.BRANCHKIT_PG_DIR) {
    return env.BRANCHKIT_PG_DIR;
  }
  const pathDump = onPath("pg_dump");
  const byMajor = toolDirsByMajor([...(pathDump ? [dirname(pathDump)] : []), ...versionedBinDirs()], majorOfTool);
  if (byMajor.size === 0) {
    throw new RefusalError("pg_dump/pg_restore not found — install the Postgres client tools or set BRANCHKIT_PG_DIR");
  }
  const root = join(env.XDG_CACHE_HOME || join(homedir(), ".cache"), "branchkit", "pg-tools");
  // Re-link every run so an upgraded, removed or relocated install is picked up. Links
  // are replaced one by one (never the whole root) so another branchkit process that is
  // mid-restore keeps its tools.
  for (const stale of entriesOf(root, /^\d+$/, "").filter((dir) => !byMajor.has(Number(basename(dir))))) {
    rmSync(stale, { force: true, recursive: true });
  }
  for (const [major, dir] of byMajor) {
    const binDir = join(root, String(major), "bin");
    mkdirSync(binDir, { recursive: true });
    for (const name of ["pg_dump", "pg_restore"]) {
      rmSync(join(binDir, name), { force: true });
      symlinkSync(join(dir, name), join(binDir, name));
    }
  }
  return root;
}
