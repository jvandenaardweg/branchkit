/**
 * Presentation shared by the two integration surfaces: the Integrations tab's
 * preview-gated card (`project-integrations.tsx`) and the onboarding wizard's
 * one-click card (`setup-hooks-step.tsx`). Extracting these keeps the badge labels,
 * brand chips, merge-preview pane, and manual-setup guidance identical across both,
 * so they can never drift.
 */

import type { Tone } from "@pg-worktrees/ui/components/badge";
import { Button } from "@pg-worktrees/ui/components/button";
import { Card } from "@pg-worktrees/ui/components/card";
import { Notice } from "@pg-worktrees/ui/components/notice";
import type { IntegrationStatus, IntegrationsStatus } from "@shared/api";
import { useState } from "react";
import { copyText } from "../lib/copy-text";
import { ClaudeBrandIcon, CursorBrandIcon } from "./brand-icons";

export const STATE_BADGE: Record<IntegrationStatus["state"], { label: string; tone: Tone }> = {
  configured: { label: "configured", tone: "green" },
  "not-configured": { label: "not configured", tone: "muted" },
  stale: { label: "needs update", tone: "amber" },
  manual: { label: "manual setup", tone: "amber" },
};

/** Rounded tile holding the tool's brand mark — Claude's spark in orange, Cursor's cube mono. */
export function BrandChip({ tool }: { tool: IntegrationStatus["tool"] }) {
  return (
    <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-surface-2">
      {tool === "claude" ? <ClaudeBrandIcon className="size-5 text-claude" /> : <CursorBrandIcon className="size-5 text-foreground" />}
    </span>
  );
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
    <Notice className="flex items-start justify-between gap-3" size="md" tone="amber">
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
 * manual state: the config file can't be merged safely (hand-managed/unparseable, or
 * Cursor's script-path form). Points the user at the terminal snippet with a copy button.
 */
export function ManualSetupNotice({ tool }: { tool: IntegrationStatus["tool"] }) {
  const snippet = `pg-worktrees hook ${tool}`;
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
      <button className="font-medium underline hover:text-foreground" onClick={copy} type="button">
        {copied ? "copied" : "copy"}
      </button>
    </Notice>
  );
}
