import { describe, expect, it } from "vitest";

import type { CliInstallStatus, IntegrationState, IntegrationStatus, IntegrationsStatus, IntegrationTool } from "./api";
import { planWizardSteps } from "./setup-wizard-model";

function cli(state: CliInstallStatus["state"]): CliInstallStatus {
  return { installed: state === "installed", onPath: state === "installed", state, target: "~/.local/bin/pg-worktrees" };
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

  it("stale CLI → CLI step still present", () => {
    const plan = planWizardSteps(status("stale", [CLAUDE_UNSET, CURSOR_UNSET]));
    expect(plan.steps).toEqual(["project", "cli", "hooks", "done"]);
  });

  it("CLI installed but tools unconfigured → CLI step still shown (confirms already set up), hooks stays", () => {
    const plan = planWizardSteps(status("installed", [CLAUDE_UNSET, CURSOR_UNSET]));
    expect(plan.steps).toEqual(["project", "cli", "hooks", "done"]);
  });

  it("everything configured → project, cli (already set up), done — only hooks is dropped", () => {
    const plan = planWizardSteps(status("installed", [CLAUDE_OK, CURSOR_OK]));
    expect(plan.steps).toEqual(["project", "cli", "done"]);
  });

  it("a manual tool keeps the hooks step even when CLI is installed", () => {
    const plan = planWizardSteps(status("installed", [CLAUDE_OK, tool("cursor", "manual")]));
    expect(plan.steps).toEqual(["project", "cli", "hooks", "done"]);
  });

  it("unavailable CLI still shows the CLI step (its content explains the dev build)", () => {
    const plan = planWizardSteps(status("unavailable", [CLAUDE_UNSET, CURSOR_UNSET]));
    expect(plan.steps).toEqual(["project", "cli", "hooks", "done"]);
  });

  it("unavailable CLI keeps hooks even when every tool is configured (only 'installed' drops hooks)", () => {
    const plan = planWizardSteps(status("unavailable", [CLAUDE_OK, CURSOR_OK]));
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

  it("always starts at project, includes cli, ends at done (never shorter than three steps)", () => {
    const cases: IntegrationsStatus[] = [
      status("not-installed", [CLAUDE_UNSET, CURSOR_UNSET]),
      status("stale", [CLAUDE_OK, CURSOR_OK]),
      status("installed", [CLAUDE_OK, CURSOR_OK]),
      status("unavailable", [tool("claude", "manual"), CURSOR_OK]),
    ];
    for (const s of cases) {
      const { steps } = planWizardSteps(s);
      expect(steps[0]).toBe("project");
      expect(steps.at(-1)).toBe("done");
      expect(steps).toContain("cli");
      expect(steps.length).toBeGreaterThanOrEqual(3);
    }
  });
});
