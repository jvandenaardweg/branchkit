/**
 * FS wiring for the Integrations UI (pure logic in integration-config.ts /
 * integration-templates.ts). Writing hook config into the managed repo's root is
 * a new capability, so the same posture as env injection applies: paths are
 * derived MAIN-SIDE from `repoDir` + fixed relative constants (never from the
 * renderer), containment-guarded, and `apply` re-runs the merge against the file
 * as it exists at write time — renderer-supplied content is never written.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve, sep } from "node:path";

import { leavesWorktree } from "@branchkit/core/env-injection";
import { detectIntegration, mergeIntegration, removeIntegration } from "@branchkit/node/integration-config";
import { INTEGRATION_TOOLS, type IntegrationTool, templateFor } from "@branchkit/node/integration-templates";

import type { IntegrationPreview, IntegrationStatus, IntegrationsStatus } from "../shared/api";
import { getCliInstallStatus } from "./cli-install";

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

/** That path, for a change to it. Refuses one that a link leads out of the repo, such as a `.claude` that is `~/.claude`: its hooks count for every repo. */
function writablePathFor(repoDir: string, tool: IntegrationTool): string {
  const { relativePath } = templateFor(tool);

  if (leavesWorktree(repoDir, relativePath)) {
    throw new Error(`refusing to change ${relativePath}: it is a link to a file outside this repo, which other projects may use`);
  }

  return configPathFor(repoDir, tool);
}

function readIfExists(filePath: string): string | null {
  try {
    return readFileSync(filePath, "utf8");
  } catch {
    return null;
  }
}

function statusFor(repoDir: string, tool: IntegrationTool): IntegrationStatus {
  const template = templateFor(tool);
  const filePath = configPathFor(repoDir, tool);

  return {
    tool,
    label: template.label,
    description: template.description,
    docsUrl: template.docsUrl,
    relativePath: template.relativePath,
    // "detected" = the repo already has this tool's config dir (.claude / .codex / .cursor), so
    // the wizard can badge it and offer it first. Derived from the containment-guarded
    // filePath (dirname of a fixed relativePath), never from renderer input.
    detected: existsSync(dirname(filePath)),
    state: detectIntegration(tool, readIfExists(filePath)),
  };
}

export function getIntegrationsStatus(repoDir: string): IntegrationsStatus {
  return {
    cli: getCliInstallStatus(),
    tools: INTEGRATION_TOOLS.map((tool) => statusFor(repoDir, tool)),
  };
}

export function previewIntegration(repoDir: string, tool: IntegrationTool): IntegrationPreview {
  const filePath = writablePathFor(repoDir, tool);
  const existing = readIfExists(filePath);
  const after = mergeIntegration(tool, existing);

  return {
    after,
    changed: existing !== after,
    exists: existing !== null,
    relativePath: templateFor(tool).relativePath,
  };
}

export function applyIntegration(repoDir: string, tool: IntegrationTool): IntegrationsStatus {
  const filePath = writablePathFor(repoDir, tool);
  // Re-merge against the CURRENT file content — never trust a preview the
  // renderer held onto (TOCTOU: the file may have changed since).
  const after = mergeIntegration(tool, readIfExists(filePath));

  mkdirSync(dirname(filePath), { recursive: true });
  writeFileSync(filePath, after);

  return getIntegrationsStatus(repoDir);
}

/** Strip our hook entries from the tool's config file (reverse of apply). */
export function removeIntegrationConfig(repoDir: string, tool: IntegrationTool): IntegrationsStatus {
  const filePath = writablePathFor(repoDir, tool);
  const existing = readIfExists(filePath);

  // No file → nothing of ours to remove; don't create one just to write "{}".
  if (existing !== null) {
    writeFileSync(filePath, removeIntegration(tool, existing));
  }

  return getIntegrationsStatus(repoDir);
}

export function assertIntegrationTool(value: unknown): IntegrationTool {
  if (typeof value === "string" && (INTEGRATION_TOOLS as readonly string[]).includes(value)) {
    return value as IntegrationTool;
  }

  throw new Error(`unknown integration tool: ${String(value)}`);
}
