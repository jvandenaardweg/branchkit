/**
 * Electron-side entry to the bundled pg tools: resolves the per-platform root
 * (packaged vs dev) via the `app` API and delegates to the electron-free
 * pg-tool-runner module (shared with the standalone CLI).
 */
import { join } from "node:path";

import { availablePgMajorsAt, pgBinDirAt, pgPlatformArchDir } from "@branchkit/node/pg-tool-runner";
import { app } from "electron";

/** Root of the bundled pg tool bundles for the current platform+arch (packaged vs dev). */
export function pgRootDir(): string {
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
