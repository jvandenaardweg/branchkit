/**
 * FS/electron wiring for the CLI shim install (pure logic in cli-install-model.ts).
 */
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { app } from "electron";
import type { CliInstallStatus } from "../shared/api";
import { describeInstallState, isDirOnPath, shimScript, shimTargetPath } from "./cli-install-model";

/** The bundled CLI entry (packaged: Resources/cli; dev: resources/cli after `pnpm build:cli`). */
export function bundledCliPath(): string | null {
  const path = app.isPackaged
    ? join(process.resourcesPath, "cli", "pg-worktrees.cjs")
    : join(app.getAppPath(), "resources", "cli", "pg-worktrees.cjs");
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
  const status = getCliInstallStatus();
  const bundled = bundledCliPath();
  if (!bundled) {
    return { ...status, error: "No CLI bundle found — this is a development build without `pnpm build:cli`." };
  }
  try {
    mkdirSync(dirname(status.target), { recursive: true });
    writeFileSync(status.target, shimScript(bundled));
    chmodSync(status.target, 0o755);
  } catch (error) {
    const code = error && typeof error === "object" && "code" in error ? String((error as { code?: unknown }).code) : "";
    const manual = `ln: try manually — mkdir -p ${dirname(status.target)} && printf '%s' '<shim>' > ${status.target} && chmod +x ${status.target}`;
    return {
      ...status,
      error:
        code === "EACCES" || code === "EPERM"
          ? `No permission to write ${status.target}. ${manual}`
          : `Could not write ${status.target}: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
  return getCliInstallStatus();
}
