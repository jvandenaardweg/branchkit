/**
 * Step 3 of the onboarding wizard: connect the agent(s). One compact row per tool (in
 * the plan's detected-first order) inside a single list card — the action slot doubles
 * as the status (green "Configured" check, or a one-click "Set up" that writes the hook
 * config). Tool descriptions live in the Integrations tab, not here. Unlike that tab's
 * preview-gated card, Set up applies directly, because the wizard is the fast path;
 * Preview and Remove live in each row's ellipsis overflow menu. When the CLI shim is missing the rows are disabled behind
 * a CliBanner whose install re-enables them.
 */

import { Badge } from "@pg-worktrees/ui/components/badge";
import { Button } from "@pg-worktrees/ui/components/button";
import { Card } from "@pg-worktrees/ui/components/card";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@pg-worktrees/ui/components/dropdown-menu";
import { Notice } from "@pg-worktrees/ui/components/notice";
import type { IntegrationPreview, IntegrationStatus, IntegrationsStatus } from "@shared/api";
import { useState } from "react";

import { CheckIcon, EllipsisIcon, RefreshIcon } from "./icons";
import { BrandChip, CliBanner, IntegrationPreviewPane, ManualSetupNotice, STATE_BADGE } from "./integration-card-parts";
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
          When your agent creates a worktree, the hook clones it a database branch and writes its env file — zero clicks.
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

/** Exported for the dev gallery; only the wizard composes it for real. */
export function HookToolRow({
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

  const remove = async () => {
    setBusy(true);
    setError(null);
    try {
      onApplied(await window.api.integrations.remove(projectId, status.tool));
      setPreview(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "failed to remove the hooks");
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
    <div>
      <div className="flex items-center gap-3 p-3">
        <BrandChip tool={status.tool} />
        <span className="font-medium text-foreground text-sm">{status.label}</span>
        {status.detected ? <span className="text-faint text-xs">detected</span> : null}
        <div className="ml-auto flex items-center gap-2">
          {isManual ? <Badge tone={STATE_BADGE.manual.tone}>{STATE_BADGE.manual.label}</Badge> : null}
          {isConfigured ? (
            <span className="flex items-center gap-1.5 text-green text-xs">
              <CheckIcon className="size-3.5 shrink-0" />
              Configured
            </span>
          ) : null}
          {isManual ? null : (
            <DropdownMenu>
              <DropdownMenuTrigger
                render={
                  <Button aria-label={`${status.label} actions`} disabled={busy} size="sm" square variant="ghost">
                    <EllipsisIcon />
                  </Button>
                }
              />
              <DropdownMenuContent align="end" className="w-auto min-w-32">
                <DropdownMenuItem onClick={togglePreview}>{preview ? "Hide preview" : "Preview"}</DropdownMenuItem>
                <DropdownMenuItem disabled={!isConfigured && status.state !== "stale"} onClick={remove} variant="destructive">
                  Remove
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          )}
          {isConfigured || isManual ? null : (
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
      </div>
      {isManual ? (
        <div className="px-3 pb-3">
          <ManualSetupNotice tool={status.tool} />
        </div>
      ) : null}
      {preview ? (
        <div className="px-3 pb-3">
          <IntegrationPreviewPane after={preview.after} />
        </div>
      ) : null}
      {error ? (
        <div className="px-3 pb-3">
          <Notice tone="red">{error}</Notice>
        </div>
      ) : null}
    </div>
  );
}
