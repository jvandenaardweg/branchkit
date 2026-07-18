/**
 * Resolve the `pg_dump`/`pg_restore` the e2e suites hand the CLI via
 * `$BRANCHKIT_PG_DIR`, and pick a container image the tools can dump.
 *
 * Preference order:
 *  1. the app-bundled binaries under `resources/pg/<arch>` (macOS dev machines),
 *  2. a `<major>/bin` layout synthesized from the system `pg_dump`/`pg_restore` on
 *     PATH (ubuntu CI's client tools) — no `lib/` dir, so the runner leaves
 *     DYLD_LIBRARY_PATH alone and system binaries resolve their own libs,
 *  3. `null` → the suite skips with a clear message.
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { availablePgMajorsAt, pgPlatformArchDir } from "@branchkit/node/pg-tool-runner";

export interface PgTools {
  rootDir: string;
  /** All tool majors present under rootDir, ascending. */
  majors: number[];
  source: "bundled" | "system";
}

/** `resources/pg/<platform>-<arch>` relative to this file (apps/desktop/src/cli/e2e → apps/desktop). */
function bundledPgRoot(): string {
  return resolve(import.meta.dirname, "..", "..", "..", "resources", "pg", pgPlatformArchDir());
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
    return { rootDir: bundledRoot, majors: bundledMajors, source: "bundled" };
  }

  const pgDump = whichTool("pg_dump");
  const pgRestore = whichTool("pg_restore");
  const major = pgDump ? systemMajor(pgDump) : null;
  if (!pgDump || !pgRestore || major === null) {
    return null;
  }
  // Synthesize the `<root>/<major>/bin/{pg_dump,pg_restore}` layout the runner expects.
  const rootDir = mkdtempSync(join(tmpdir(), "branchkit-e2e-tools-"));
  const binDir = join(rootDir, String(major), "bin");
  mkdirSync(binDir, { recursive: true });
  symlinkSync(pgDump, join(binDir, "pg_dump"));
  symlinkSync(pgRestore, join(binDir, "pg_restore"));
  return { rootDir, majors: [major], source: "system" };
}

/**
 * Align the container image with the tools by picking a major the tools ACTUALLY
 * have — the smallest available one. `createPgToolRunnerAt`/`pickPgMajor` then selects
 * that exact major for the (equal) server version, so the pair is always version-matched:
 * pg_dump never dumps a newer server, and pg_restore never emits a preamble GUC the
 * server rejects (the `SET transaction_timeout` that pg_restore >= 17 sends to a server
 * < 17 — verified to exit 1). Bundled 16/18 → `postgres:16`; a system-only pg 18 →
 * `postgres:18` (not 16, which would then run pg_restore 18 against a v16 server).
 */
export function containerMajorFor(tools: PgTools): number {
  return Math.min(...tools.majors);
}
