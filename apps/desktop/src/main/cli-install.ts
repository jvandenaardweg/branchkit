/**
 * FS/electron wiring for the CLI shim install (pure logic in cli-install-model.ts).
 */
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

import { app } from "electron";

import type { CliInstallStatus } from "../shared/api";
import { describeInstallState, isDirOnPath, parseShimCliPath, shimScript, shimTargetPath } from "./cli-install-model";

/** The bundled CLI entry (packaged: Resources/cli; dev: resources/cli after `pnpm build:cli`). */
export function bundledCliPath(): string | null {
  const path = app.isPackaged
    ? join(process.resourcesPath, "cli", "branchkit.cjs")
    : join(app.getAppPath(), "resources", "cli", "branchkit.cjs");

  return existsSync(path) ? path : null;
}

function readShim(target: string): string | null {
  try {
    return readFileSync(target, "utf8");
  } catch {
    return null;
  }
}

export function getCliInstallStatus(): CliInstallStatus {
  const target = shimTargetPath(homedir());
  const bundled = bundledCliPath();
  const state = describeInstallState({ bundledCliPath: bundled, shimContent: readShim(target) });

  return {
    state,
    installed: state === "installed",
    target,
    onPath: isDirOnPath(dirname(target), process.env.PATH),
  };
}

export function installCliShim(): CliInstallStatus {
  const bundled = bundledCliPath();

  if (!bundled) {
    return { ...getCliInstallStatus(), error: "No CLI bundle found — this is a development build without `pnpm build:cli`." };
  }

  const target = shimTargetPath(homedir());

  try {
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, shimScript(bundled));
    chmodSync(target, 0o755);
  } catch (error) {
    const code = error && typeof error === "object" && "code" in error ? String((error as { code?: unknown }).code) : "";

    return {
      ...getCliInstallStatus(),
      error:
        code === "EACCES" || code === "EPERM"
          ? `No permission to write ${target} — check the ownership of ${dirname(target)}, then reinstall.`
          : `Could not write ${target}: ${error instanceof Error ? error.message : String(error)}`,
    };
  }

  return getCliInstallStatus();
}

export function uninstallCliShim(): CliInstallStatus {
  const target = shimTargetPath(homedir());
  const content = readShim(target);

  // Nothing at the target — already uninstalled.
  if (content === null) {
    return getCliInstallStatus();
  }

  // Refuse to delete a file we didn't write (no baked bundle path). Install may
  // overwrite a foreign file, but uninstall must not silently remove one.
  if (parseShimCliPath(content) === null) {
    return {
      ...getCliInstallStatus(),
      error: `Left ${target} in place — it isn't a branchkit-desktop shim. Remove it manually if you meant to.`,
    };
  }

  try {
    rmSync(target);
  } catch (error) {
    const code = error && typeof error === "object" && "code" in error ? String((error as { code?: unknown }).code) : "";

    return {
      ...getCliInstallStatus(),
      error:
        code === "EACCES" || code === "EPERM"
          ? `No permission to remove ${target} — check the ownership of ${dirname(target)}, then try again.`
          : `Could not remove ${target}: ${error instanceof Error ? error.message : String(error)}`,
    };
  }

  return getCliInstallStatus();
}
