/**
 * FS wiring for the Integrations UI (pure logic in integration-config.ts /
 * integration-templates.ts). Writing hook config into the managed repo's root is
 * a new capability, so the same posture as env injection applies: paths are
 * derived MAIN-SIDE from `repoDir` + fixed relative constants (never from the
 * renderer), containment-guarded, and `apply` re-runs the merge against the file
 * as it exists at write time — renderer-supplied content is never written.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, resolve, sep } from "node:path";
import type { IntegrationPreview, IntegrationStatus, IntegrationsStatus } from "../shared/api";
import { getCliInstallStatus } from "./cli-install";
import { shimTargetPath } from "./cli-install-model";
import { detectIntegration, mergeIntegration } from "./integration-config";
import { INTEGRATION_TOOLS, type IntegrationTool, templateFor } from "./integration-templates";

function configPathFor(repoDir: string, tool: IntegrationTool): string {
  const base = resolve(repoDir);
  const filePath = resolve(base, templateFor(tool).relativePath);
  // relativePath is a fixed constant, so this can only fire on programmer error —
  // but a path that writes outside the repo must be impossible, not just unlikely.
  if (!filePath.startsWith(base + sep)) {
    throw new Error(`integration config path escapes the repo: ${filePath}`);
  }
  return filePath;
}

function readIfExists(filePath: string): string | null {
  try {
    return readFileSync(filePath, "utf8");
  } catch {
    return null;
  }
}

function statusFor(repoDir: string, tool: IntegrationTool, shimPath: string): IntegrationStatus {
  const template = templateFor(tool);
  const filePath = configPathFor(repoDir, tool);
  return {
    tool,
    label: template.label,
    description: template.description,
    docsUrl: template.docsUrl,
    relativePath: template.relativePath,
    state: detectIntegration(tool, readIfExists(filePath), shimPath),
  };
}

export function getIntegrationsStatus(repoDir: string): IntegrationsStatus {
  const shimPath = shimTargetPath(homedir());
  return {
    cli: getCliInstallStatus(),
    tools: INTEGRATION_TOOLS.map((tool) => statusFor(repoDir, tool, shimPath)),
  };
}

export function previewIntegration(repoDir: string, tool: IntegrationTool): IntegrationPreview {
  const filePath = configPathFor(repoDir, tool);
  const existing = readIfExists(filePath);
  const after = mergeIntegration(tool, existing, shimTargetPath(homedir()));
  return {
    after,
    changed: existing !== after,
    exists: existing !== null,
    relativePath: templateFor(tool).relativePath,
  };
}

export function applyIntegration(repoDir: string, tool: IntegrationTool): IntegrationsStatus {
  const filePath = configPathFor(repoDir, tool);
  // Re-merge against the CURRENT file content — never trust a preview the
  // renderer held onto (TOCTOU: the file may have changed since).
  const after = mergeIntegration(tool, readIfExists(filePath), shimTargetPath(homedir()));
  mkdirSync(dirname(filePath), { recursive: true });
  writeFileSync(filePath, after);
  return getIntegrationsStatus(repoDir);
}

export function assertIntegrationTool(value: unknown): IntegrationTool {
  if (value === "claude" || value === "cursor") {
    return value;
  }
  throw new Error(`unknown integration tool: ${String(value)}`);
}
