/**
 * The onboarding wizard's step plan — computed once, right after step 1 creates the
 * project (integration status requires the project to exist). Lives in `src/shared/`
 * (not the renderer) so vitest can cover it: the renderer is outside the test include.
 *
 * The wizard is dynamic in content, fixed in shape — the same component serves `/setup`
 * and `/add`, and every step always appears: project · cli · hooks · done. Steps adapt
 * to state instead of being dropped: the CLI step confirms "already set up" when the
 * shim is present, and the hooks step shows each tool's live state (green Configured
 * with a remove affordance) even when everything is wired, so the user always sees and
 * can revise what's configured.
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
  // Every step always appears; "cli" and "hooks" adapt to the shim's / tools' state
  // (install vs already-set-up, Set up vs Configured + remove) instead of being dropped.
  const steps: WizardStep[] = ["project", "cli", "hooks", "done"];

  // Detected integrations (the repo already has a .claude/.cursor dir) lead, so the
  // user's active agent is offered first. Stable: same-detected tools keep input order.
  const tools = status.tools
    .map((tool, index) => ({ tool, index }))
    .sort((a, b) => Number(b.tool.detected) - Number(a.tool.detected) || a.index - b.index)
    .map((entry) => entry.tool.tool);

  return { steps, tools };
}
