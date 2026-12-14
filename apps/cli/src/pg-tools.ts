/**
 * Locate pg_dump/pg_restore for the standalone CLI. There is no app bundle to lean
 * on, so it uses the tools already on the machine: `$BRANCHKIT_PG_DIR` (a directory
 * of `<major>/bin` bundles) wins, else the pg_dump/pg_restore on PATH — which any
 * local Postgres install provides.
 *
 * The shared runner (in the node package) addresses tools as `<root>/<major>/bin/<tool>`, so PATH
 * tools are bridged with symlinks in a per-user cache directory (never a shared
 * tmp dir: the links are executed).
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, rmSync, symlinkSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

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

export function pgToolsRoot(env: Record<string, string | undefined> = process.env): string {
  if (env.BRANCHKIT_PG_DIR) {
    return env.BRANCHKIT_PG_DIR;
  }
  const pgDump = onPath("pg_dump");
  const pgRestore = onPath("pg_restore");
  const major = pgDump ? parsePgMajor(execFileSync(pgDump, ["--version"], { encoding: "utf8" })) : null;
  if (!pgDump || !pgRestore || major === null) {
    throw new RefusalError("pg_dump/pg_restore not found on PATH — install the Postgres client tools or set BRANCHKIT_PG_DIR");
  }
  const root = join(env.XDG_CACHE_HOME || join(homedir(), ".cache"), "branchkit", "pg-tools");
  const binDir = join(root, String(major), "bin");
  mkdirSync(binDir, { recursive: true });
  for (const [name, target] of [
    ["pg_dump", pgDump],
    ["pg_restore", pgRestore],
  ]) {
    // Re-link every run so an upgraded or relocated install is picked up.
    rmSync(join(binDir, name), { force: true });
    symlinkSync(target, join(binDir, name));
  }
  return root;
}
