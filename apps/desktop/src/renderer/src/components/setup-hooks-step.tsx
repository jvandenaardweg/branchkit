/**
 * Step 3 of the onboarding wizard: connect the agent(s). Renders the shared
 * `HookToolRow` list (one compact row per tool, in the plan's detected-first order)
 * inside a single list card — the same element as project settings' AI Harnesses
 * section. When the CLI shim is missing the rows are disabled behind a CliBanner
 * whose install re-enables them.
 */

import { Card } from "@branchkit/ui/components/card";
import type { IntegrationStatus, IntegrationsStatus } from "@shared/api";

import { CliBanner, HookToolRow } from "./integration-card-parts";
import { SetupStepIcon } from "./setup-step-icon";

export function SetupHooksStep({
  integrations,
  tools,
  projectId,
  onApplied,
  onCliInstalled,
}: {
  /** Full status — the CliBanner reads `.cli`; passed whole so it can't disagree with the cards. */
  integrations: IntegrationsStatus;
  /** The tools in display order (detected first), with live state from the wizard. */
  tools: IntegrationStatus[];
  projectId: string;
  /** Fresh status after a successful apply, so the wizard flips the card + updates the recap. */
  onApplied: (status: IntegrationsStatus) => void;
  /** Re-fetch status after the banner installs the CLI, re-enabling the cards. */
  onCliInstalled: () => void;
}) {
  const cliMissing = integrations.cli.state !== "installed";

  return (
    <div>
      <SetupStepIcon step="hooks" />
      <div className="mt-4 text-center">
        <h2 className="font-semibold text-foreground text-xl">Connect your agent</h2>
        <p className="mt-1 text-muted-foreground text-sm">
          When your agent creates a worktree, the hook clones a database branch for it and writes its env file — zero clicks.
        </p>
      </div>
      <div className="mt-8 flex flex-col gap-3">
        {cliMissing ? <CliBanner onInstalled={onCliInstalled} status={integrations} /> : null}

        <Card padding="none">
          <div className="divide-y divide-border">
            {tools.map((tool) => (
              <HookToolRow disabled={cliMissing} key={tool.tool} onApplied={onApplied} projectId={projectId} status={tool} />
            ))}
          </div>
        </Card>

        <p className="text-faint text-xs">You can revisit this anytime in the project's Integrations tab.</p>
      </div>
    </div>
  );
}
