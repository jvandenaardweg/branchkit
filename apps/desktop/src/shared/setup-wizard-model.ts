/**
 * The onboarding wizard's step plan — computed once, right after step 1 creates the
 * project (integration status requires the project to exist). Lives in `src/shared/`
 * (not the renderer) so vitest can cover it: the renderer is outside the test include.
 *
 * The wizard is dynamic — the same component serves `/setup` and `/add`. "project", "cli",
 * and "done" always appear: the CLI step confirms "already set up" when the shim is present
 * rather than being dropped, so the user always sees where provisioning comes from. Only the
 * "hooks" step is conditional — dropped when the CLI is installed AND every tool is already
 * configured:
 *   fresh machine    → project · cli · hooks · done
 *   CLI already ok   → project · cli (already set up) · hooks · done
 *   everything done  → project · cli (already set up) · done
 * "project" is always first and "done" always last.
 */
import type { IntegrationsStatus, IntegrationTool } from "./api";

export type WizardStep = "project" | "cli" | "hooks" | "done";

export interface WizardPlan {
  steps: WizardStep[];
  /**
   * Integration tools in display order — detected first, otherwise the original stable order.
   * Names only: this is the ordering contract, not a state snapshot. Consumers read live state
   * from the current IntegrationsStatus, so a plan can't carry stale per-tool state.
   */
  tools: IntegrationTool[];
}

export function planWizardSteps(status: IntegrationsStatus): WizardPlan {
  // The hooks step is skippable education, omitted only when there is genuinely nothing
  // left to offer: the CLI is installed AND every tool is already configured. A "manual"
  // tool is not configured, so it keeps the step (the card shows the copyable snippet).
  const everyToolConfigured = status.tools.every((tool) => tool.state === "configured");
  const showHooks = !(status.cli.state === "installed" && everyToolConfigured);

  // "cli" is always shown — its content adapts to the shim's state (install / update /
  // already set up / unavailable), so the user always sees the provisioning tool.
  const steps: WizardStep[] = ["project", "cli"];
  if (showHooks) {
    steps.push("hooks");
  }
  steps.push("done");

  // Detected integrations (the repo already has a .claude/.cursor dir) lead, so the
  // user's active agent is offered first. Stable: same-detected tools keep input order.
  const tools = status.tools
    .map((tool, index) => ({ tool, index }))
    .sort((a, b) => Number(b.tool.detected) - Number(a.tool.detected) || a.index - b.index)
    .map((entry) => entry.tool.tool);

  return { steps, tools };
}
