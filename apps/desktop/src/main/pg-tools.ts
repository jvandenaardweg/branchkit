/**
 * Electron-side entry to the bundled pg tools: resolves the per-platform root
 * (packaged vs dev) via the `app` API and delegates to the electron-free
 * pg-tool-runner module (shared with the standalone CLI).
 */
import { join } from "node:path";

import type { PgToolRunner } from "@branchkit/core/pg-ports";
import { availablePgMajorsAt, createPgToolRunnerAt, pgBinDirAt, pgPlatformArchDir } from "@branchkit/node/pg-tool-runner";
import { app } from "electron";

/** Root of the bundled pg tool bundles for the current platform+arch (packaged vs dev). */
function pgRootDir(): string {
  const rel = join("pg", pgPlatformArchDir());
  return app.isPackaged ? join(process.resourcesPath, rel) : join(app.getAppPath(), "resources", rel);
}

/** Bundled pg tool majors present on disk (resources/pg/<platform>-<arch>/<major>), ascending. */
export function availablePgMajors(): number[] {
  return availablePgMajorsAt(pgRootDir());
}

/** Directory holding the bundled pg binaries for one major. */
export function pgBinDir(major: number): string {
  return pgBinDirAt(pgRootDir(), major);
}

/**
 * A {@link PgToolRunner} that streams `pg_dump | pg_restore` between two databases
 * using the bundled per-platform binaries, matched to `serverMajor`.
 */
export function createPgToolRunner(connectionString: string, signal?: AbortSignal, serverMajor: number | null = null): PgToolRunner {
  return createPgToolRunnerAt(pgRootDir(), connectionString, signal, serverMajor);
}
