/**
 * Step 3 of the onboarding wizard: connect the agent(s). One card per tool (in the
 * plan's detected-first order) offering a single-click "Set up" that writes the hook
 * config and flips the card green. Unlike the Integrations tab's preview-gated card,
 * this one applies directly (with a quiet "preview" reveal), because the wizard is the
 * fast path. When the CLI shim is missing the cards are disabled behind a CliBanner
 * whose install re-enables them.
 */

import { Badge } from "@pg-worktrees/ui/components/badge";
import { Button } from "@pg-worktrees/ui/components/button";
import { Card } from "@pg-worktrees/ui/components/card";
import { Notice } from "@pg-worktrees/ui/components/notice";
import type { IntegrationPreview, IntegrationStatus, IntegrationsStatus } from "@shared/api";
import { useState } from "react";

import { RefreshIcon } from "./icons";
import { BrandChip, CliBanner, IntegrationPreviewPane, ManualSetupNotice, STATE_BADGE } from "./integration-card-parts";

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
    <div className="flex flex-col gap-3">
      <div>
        <h2 className="font-semibold text-base text-foreground">Connect your agent</h2>
        <p className="mt-1 text-muted-foreground text-sm">
          When your agent creates a worktree, the hook clones it a database branch and writes its env file — zero clicks.
        </p>
      </div>

      {cliMissing ? <CliBanner onInstalled={onCliInstalled} status={integrations} /> : null}

      {tools.map((tool) => (
        <HookToolCard disabled={cliMissing} key={tool.tool} onApplied={onApplied} projectId={projectId} status={tool} />
      ))}

      <p className="text-faint text-xs">You can revisit this anytime in the project's Integrations tab.</p>
    </div>
  );
}

function HookToolCard({
  disabled,
  onApplied,
  projectId,
  status,
}: {
  disabled: boolean;
  onApplied: (status: IntegrationsStatus) => void;
  projectId: string;
  status: IntegrationStatus;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [preview, setPreview] = useState<IntegrationPreview | null>(null);
  const badge = STATE_BADGE[status.state];
  const isManual = status.state === "manual";
  const isConfigured = status.state === "configured";

  const setUp = async () => {
    setBusy(true);
    setError(null);
    try {
      onApplied(await window.api.integrations.apply(projectId, status.tool));
      setPreview(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "failed to write the file");
    } finally {
      setBusy(false);
    }
  };

  const togglePreview = async () => {
    if (preview) {
      setPreview(null);
      return;
    }
    setError(null);
    try {
      setPreview(await window.api.integrations.preview(projectId, status.tool));
    } catch (err) {
      setError(err instanceof Error ? err.message : "failed to build the preview");
    }
  };

  return (
    <Card>
      <div className="flex items-start gap-3">
        <BrandChip tool={status.tool} />
        <div className="flex flex-1 flex-col gap-1">
          <div className="flex items-center gap-2">
            <span className="font-medium text-foreground text-sm">{status.label}</span>
            <Badge tone={badge.tone}>{badge.label}</Badge>
            {status.detected ? <Badge tone="purple">detected</Badge> : null}
          </div>
          <span className="text-muted-foreground text-xs">{status.description}</span>
        </div>
      </div>

      {isManual ? (
        <ManualSetupNotice tool={status.tool} />
      ) : (
        <div className="flex items-center justify-end gap-3">
          <button className="text-faint text-xs underline hover:text-foreground" onClick={togglePreview} type="button">
            {preview ? "hide preview" : "preview"}
          </button>
          {isConfigured ? null : (
            <Button disabled={disabled || busy} onClick={setUp} size="sm">
              {busy ? (
                <>
                  <RefreshIcon aria-hidden className="size-4 animate-spin motion-reduce:animate-none" data-icon="inline-start" />
                  Setting up…
                </>
              ) : status.state === "stale" ? (
                "Update"
              ) : (
                "Set up"
              )}
            </Button>
          )}
        </div>
      )}

      {preview ? <IntegrationPreviewPane after={preview.after} /> : null}
      {error ? <Notice tone="red">{error}</Notice> : null}
    </Card>
  );
}
