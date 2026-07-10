/**
 * Resolve the `pg_dump`/`pg_restore` the e2e suites hand the CLI via
 * `$PG_WORKTREES_PG_DIR`, and pick a container image the tools can dump.
 *
 * Preference order:
 *  1. the app-bundled binaries under `resources/pg/<arch>` (macOS dev machines),
 *  2. a `<major>/bin` layout synthesized from the system `pg_dump`/`pg_restore` on
 *     PATH (ubuntu CI's client tools) — no `lib/` dir, so the runner leaves
 *     DYLD_LIBRARY_PATH alone and system binaries resolve their own libs,
 *  3. `null` → the suite skips with a clear message.
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { availablePgMajorsAt, pgArchDir } from "../../main/pg-tool-runner";

export interface PgTools {
  rootDir: string;
  /** Representative tools major (the newest bundled, or the system major). */
  major: number;
  source: "bundled" | "system";
}

/** `resources/pg/<arch>` relative to this file (apps/desktop/src/cli/e2e → apps/desktop). */
function bundledPgRoot(): string {
  return resolve(import.meta.dirname, "..", "..", "..", "resources", "pg", pgArchDir());
}

/** Absolute path of a tool on PATH, or null when absent. */
function whichTool(tool: string): string | null {
  try {
    return execFileSync("bash", ["-c", `command -v ${tool}`], { encoding: "utf8" }).trim() || null;
  } catch {
    return null;
  }
}

/** Major from `pg_dump --version` output (e.g. "pg_dump (PostgreSQL) 16.14" → 16). */
function systemMajor(pgDump: string): number | null {
  try {
    const out = execFileSync(pgDump, ["--version"], { encoding: "utf8" });
    const match = out.match(/(\d+)(?:\.\d+)?\s*(?:\(|$|\s)/) ?? out.match(/(\d+)\.\d+/);
    return match ? Number(match[1]) : null;
  } catch {
    return null;
  }
}

export function resolvePgTools(): PgTools | null {
  const bundledRoot = bundledPgRoot();
  const bundledMajors = availablePgMajorsAt(bundledRoot);
  if (bundledMajors.length > 0) {
    return { rootDir: bundledRoot, major: Math.max(...bundledMajors), source: "bundled" };
  }

  const pgDump = whichTool("pg_dump");
  const pgRestore = whichTool("pg_restore");
  const major = pgDump ? systemMajor(pgDump) : null;
  if (!pgDump || !pgRestore || major === null) {
    return null;
  }
  // Synthesize the `<root>/<major>/bin/{pg_dump,pg_restore}` layout the runner expects.
  const rootDir = mkdtempSync(join(tmpdir(), "pgwt-e2e-tools-"));
  const binDir = join(rootDir, String(major), "bin");
  mkdirSync(binDir, { recursive: true });
  symlinkSync(pgDump, join(binDir, "pg_dump"));
  symlinkSync(pgRestore, join(binDir, "pg_restore"));
  return { rootDir, major, source: "system" };
}

/**
 * Align the container image with the tools: pg_dump refuses servers newer than
 * itself, while {@link ../../main/pg-major.pickPgMajor} handles newer tools fine — so
 * pick 16 when any tools major is ≥ 16 (the common case: bundled 16/18, or system
 * ≥ 16), else the tools major. Keeps suites green on arm64 dev (`postgres:16`) and
 * ubuntu CI alike.
 */
export function containerMajorFor(tools: PgTools): number {
  return tools.major >= 16 ? 16 : tools.major;
}

/** Whether the bundled binaries actually exist (used only for a clearer skip message). */
export function bundledPgAvailable(): boolean {
  return existsSync(bundledPgRoot()) && availablePgMajorsAt(bundledPgRoot()).length > 0;
}
