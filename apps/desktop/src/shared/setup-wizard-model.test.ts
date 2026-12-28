import { describe, expect, it } from "vitest";

import type { CliInstallStatus, IntegrationState, IntegrationStatus, IntegrationsStatus, IntegrationTool } from "./api";
import { planWizardSteps } from "./setup-wizard-model";

function cli(state: CliInstallStatus["state"]): CliInstallStatus {
  return { installed: state === "installed", onPath: state === "installed", state, target: "~/.local/bin/branchkit-desktop" };
}

function tool(toolName: IntegrationTool, state: IntegrationState, detected = false): IntegrationStatus {
  return {
    tool: toolName,
    label: toolName,
    description: "",
    docsUrl: "",
    relativePath: `.${toolName}/config.json`,
    detected,
    state,
  };
}

function status(cliState: CliInstallStatus["state"], tools: IntegrationStatus[]): IntegrationsStatus {
  return { cli: cli(cliState), tools };
}

const CLAUDE_UNSET = tool("claude", "not-configured");
const CURSOR_UNSET = tool("cursor", "not-configured");
const CLAUDE_OK = tool("claude", "configured");
const CURSOR_OK = tool("cursor", "configured");

describe("planWizardSteps", () => {
  it("fresh machine → project, cli, hooks, done", () => {
    const plan = planWizardSteps(status("not-installed", [CLAUDE_UNSET, CURSOR_UNSET]));

    expect(plan.steps).toEqual(["project", "cli", "hooks", "done"]);
  });

  it("everything configured → all steps still shown (cli confirms, hooks shows Configured + remove)", () => {
    const plan = planWizardSteps(status("installed", [CLAUDE_OK, CURSOR_OK]));

    expect(plan.steps).toEqual(["project", "cli", "hooks", "done"]);
  });

  it("orders detected tools first, stably", () => {
    const plan = planWizardSteps(status("installed", [tool("claude", "not-configured", false), tool("cursor", "not-configured", true)]));

    expect(plan.tools).toEqual(["cursor", "claude"]);
  });

  it("keeps original order when detection does not distinguish tools", () => {
    const bothDetected = planWizardSteps(
      status("installed", [tool("claude", "not-configured", true), tool("cursor", "not-configured", true)])
    );

    expect(bothDetected.tools).toEqual(["claude", "cursor"]);

    const noneDetected = planWizardSteps(status("installed", [CLAUDE_UNSET, CURSOR_UNSET]));

    expect(noneDetected.tools).toEqual(["claude", "cursor"]);
  });
});
