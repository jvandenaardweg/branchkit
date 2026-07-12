/**
 * Presentation shared by the two integration surfaces: the AI Harnesses section of
 * project settings (`project-integrations.tsx`) and the onboarding wizard's agent step
 * (`setup-hooks-step.tsx`). Both render the same `HookToolRow` — one compact row per
 * tool whose action slot doubles as the status (green "Configured" check, or a
 * one-click "Set up") with Preview/Remove in an ellipsis menu — so the two surfaces
 * can never drift.
 */

import { Badge, type Tone } from "@branchkit/ui/components/badge";
import { Button } from "@branchkit/ui/components/button";
import { Card } from "@branchkit/ui/components/card";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@branchkit/ui/components/dropdown-menu";
import { Notice } from "@branchkit/ui/components/notice";
import type { IntegrationPreview, IntegrationStatus, IntegrationsStatus } from "@shared/api";
import { type ReactNode, useState } from "react";

import { copyText } from "../lib/copy-text";
import { ClaudeBrandIcon, CodexBrandIcon, CursorBrandIcon } from "./brand-icons";
import { CheckIcon, EllipsisIcon, RefreshIcon } from "./icons";

export const STATE_BADGE: Record<IntegrationStatus["state"], { label: string; tone: Tone }> = {
  configured: { label: "configured", tone: "green" },
  "not-configured": { label: "not configured", tone: "muted" },
  stale: { label: "needs update", tone: "amber" },
  manual: { label: "manual setup", tone: "amber" },
};

const BRAND_ICONS: Record<IntegrationStatus["tool"], ReactNode> = {
  claude: <ClaudeBrandIcon className="size-5 text-claude" />,
  codex: <CodexBrandIcon className="size-5 text-foreground" />,
  cursor: <CursorBrandIcon className="size-5 text-foreground" />,
};

/** Rounded tile holding the tool's brand mark — Claude's spark in orange, Codex/Cursor mono. */
export function BrandChip({ tool }: { tool: IntegrationStatus["tool"] }) {
  return <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-surface-2">{BRAND_ICONS[tool]}</span>;
}

/**
 * Amber banner shown when the CLI shim is missing/stale (hooks can't run without it) or
 * unavailable (dev build). Its Install button writes the shim and re-fetches status via
 * `onInstalled`, which re-enables the gated integration cards.
 */
export function CliBanner({ status, onInstalled }: { onInstalled: () => void; status: IntegrationsStatus }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const unavailable = status.cli.state === "unavailable";
  const install = async () => {
    setBusy(true);
    setError(null);
    try {
      // install() reports failure by RETURNING a status (not throwing), and a re-fetched
      // status can't carry that attempt's error — so read the result here and surface it,
      // rather than call onInstalled() and re-render the same banner with no feedback.
      const result = await window.api.cli.install();
      if (result.state === "installed") {
        onInstalled();
      } else {
        setError(result.error ?? "The command-line tool could not be installed.");
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "The command-line tool could not be installed.");
    } finally {
      setBusy(false);
    }
  };
  return (
    <Notice className="flex items-start justify-between gap-3" size="lg" tone="amber">
      <span className="text-xs">
        {unavailable
          ? "The command-line tool isn't available in this build, so hooks can't run. (Development build without `pnpm build:cli`.)"
          : `Hooks run the command-line tool at ${status.cli.target} — install it first so the config you write actually works.`}
        {status.cli.state === "stale" ? " The installed shim points at an old app location; reinstalling fixes it." : null}
        {status.cli.error ? ` ${status.cli.error}` : null}
        {error ? ` ${error}` : null}
      </span>
      {unavailable ? null : (
        <Button disabled={busy} onClick={install} size="sm" variant="outline">
          {busy ? "installing…" : "Install command-line tool"}
        </Button>
      )}
    </Notice>
  );
}

/** The merge-preview inset pane (scrollable mono block of the file we'd write). */
export function IntegrationPreviewPane({ after }: { after: string }) {
  return (
    <Card padding="none" variant="inset">
      <pre className="max-h-64 overflow-auto p-3 font-mono text-foreground text-xs">{after}</pre>
    </Card>
  );
}

/**
 * One tool's row in the integrations list card (wizard agent step + settings' AI
 * Harnesses): chip, name, faint "detected" hint, then the status/action slot — green
 * "Configured" check or a one-click Set up/Update — with Preview/Remove in an ellipsis
 * menu. Apply/remove re-run main-side against the file as it exists at write time.
 */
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

/**
 * manual state: the config file can't be merged safely (hand-managed/unparseable, or
 * Cursor's script-path form). Points the user at the terminal snippet with a copy button.
 */
export function ManualSetupNotice({ tool }: { tool: IntegrationStatus["tool"] }) {
  const snippet = `branchkit hook ${tool}`;
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    if (await copyText(snippet)) {
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    }
  };
  return (
    <Notice tone="amber">
      This file can't be merged automatically (hand-managed or unparseable). Run <span className="font-mono">{snippet}</span> in a terminal
      for a snippet to add yourself.{" "}
      <Button aria-live="polite" className="h-auto p-0" onClick={copy} size="sm" variant="link">
        {copied ? "copied" : "copy"}
      </Button>
    </Notice>
  );
}
