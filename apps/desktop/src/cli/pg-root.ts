/**
 * Locate the bundled pg tool root for the CLI process.
 *
 * Packaged layout: the esbuild bundle lives at `<Resources>/cli/branchkit.cjs`
 * and the binaries at `<Resources>/pg/<platform>-<arch>/<major>/bin` — a sibling of
 * the cli directory. Dev (tsx from apps/desktop) falls back to
 * `resources/pg/<platform>-<arch>`. `BRANCHKIT_PG_DIR` overrides both (tests,
 * unusual installs).
 */
import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";

import { pgPlatformArchDir } from "@branchkit/node/pg-tool-runner";

export function pgRootDirForCli(selfPath: string = process.argv[1] ?? ""): string {
  const override = process.env.BRANCHKIT_PG_DIR;

  if (override) {
    return override;
  }

  const selfDir = dirname(resolve(selfPath));
  const packaged = resolve(selfDir, "..", "pg", pgPlatformArchDir());

  if (existsSync(packaged)) {
    return packaged;
  }

  // Dev: src/cli/index.ts → apps/desktop/resources/pg/<platform>-<arch>.
  return resolve(selfDir, "..", "..", "resources", "pg", pgPlatformArchDir());
}
