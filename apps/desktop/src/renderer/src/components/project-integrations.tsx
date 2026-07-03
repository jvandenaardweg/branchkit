import type { IntegrationPreview, IntegrationStatus, IntegrationsStatus } from "@shared/api";
import type { ProjectSummary } from "@shared/domain";
import { useCallback, useEffect, useState } from "react";
import { ProjectTabs } from "./project-tabs";
import { ProvisioningExplainer } from "./provisioning-explainer";
import { Badge, type Tone } from "./ui/badge";
import { Button } from "./ui/button";
import { Card } from "./ui/card";
import { Notice } from "./ui/notice";
import { Page } from "./ui/page";
import { SectionHeader } from "./ui/section-header";

interface ProjectIntegrationsProps {
  onClose: () => void;
  onOpenGeneral: () => void;
  project: ProjectSummary;
}

/**
 * Per-project Integrations screen: one card per supported tool (Claude Code,
 * Cursor) with live detection of the repo's hook config, a merge preview, and a
 * one-click write. The disk is the source of truth — status reloads on mount and
 * window focus, and `apply` re-merges main-side at write time.
 */
export function ProjectIntegrations({ project, onOpenGeneral, onClose }: ProjectIntegrationsProps) {
  const [status, setStatus] = useState<IntegrationsStatus | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setStatus(await window.api.integrations.status(project.id));
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "failed to read integration status");
    }
  }, [project.id]);

  useEffect(() => {
    load();
    window.addEventListener("focus", load);
    return () => window.removeEventListener("focus", load);
  }, [load]);

  const cliMissing = status !== null && status.cli.state !== "installed";

  return (
    <Page>
      <SectionHeader
        actions={<ProjectTabs active="integrations" onSelect={onOpenGeneral} />}
        description={`Let coding tools provision a database branch for every worktree they create in ${project.name}.`}
        title="Edit project"
      />

      <ProvisioningExplainer />

      {cliMissing ? <CliBanner onInstalled={load} status={status} /> : null}

      {status?.tools.map((tool) => (
        <IntegrationCard disabled={cliMissing} key={tool.tool} onApplied={setStatus} projectId={project.id} status={tool} />
      ))}

      {error ? <Notice tone="red">{error}</Notice> : null}

      <div className="flex items-center justify-end">
        <Button onClick={onClose} variant="ghost">
          Close
        </Button>
      </div>
    </Page>
  );
}

function CliBanner({ status, onInstalled }: { onInstalled: () => void; status: IntegrationsStatus }) {
  const [busy, setBusy] = useState(false);
  const unavailable = status.cli.state === "unavailable";
  const install = async () => {
    setBusy(true);
    try {
      await window.api.cli.install();
      onInstalled();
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
      </span>
      {unavailable ? null : (
        <Button disabled={busy} onClick={install} size="sm" variant="outline">
          {busy ? "installing…" : "Install command-line tool"}
        </Button>
      )}
    </Notice>
  );
}

const STATE_BADGE: Record<IntegrationStatus["state"], { label: string; tone: Tone }> = {
  configured: { label: "configured", tone: "green" },
  "not-configured": { label: "not configured", tone: "muted" },
  stale: { label: "needs update", tone: "amber" },
  manual: { label: "manual setup", tone: "amber" },
};

function IntegrationCard({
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
  const [preview, setPreview] = useState<IntegrationPreview | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [written, setWritten] = useState(false);
  const badge = STATE_BADGE[status.state];

  const openPreview = async () => {
    setError(null);
    setWritten(false);
    try {
      setPreview(await window.api.integrations.preview(projectId, status.tool));
    } catch (err) {
      setError(err instanceof Error ? err.message : "failed to build the preview");
    }
  };

  const apply = async () => {
    setBusy(true);
    setError(null);
    try {
      onApplied(await window.api.integrations.apply(projectId, status.tool));
      setPreview(null);
      setWritten(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : "failed to write the file");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card>
      <div className="flex items-start justify-between gap-3">
        <span className="flex flex-col gap-1">
          <span className="flex items-center gap-2">
            <span className="font-medium text-sm text-text">{status.label}</span>
            <Badge tone={badge.tone}>{badge.label}</Badge>
          </span>
          <span className="text-muted text-xs">{status.description}</span>
          <span className="font-mono text-faint text-xs">
            {status.relativePath}
            {" · "}
            <a className="underline hover:text-text" href={status.docsUrl} rel="noreferrer" target="_blank">
              docs ↗
            </a>
          </span>
          {status.tool === "cursor" ? (
            <span className="text-faint text-xs">
              Cursor has no removal hook — databases of deleted worktrees are swept from here (or enable auto-drop in General).
            </span>
          ) : null}
        </span>
        {status.state === "manual" ? null : preview === null ? (
          <Button disabled={disabled} onClick={openPreview} size="sm" variant="outline">
            {status.state === "configured" ? "Review" : status.state === "stale" ? "Update…" : "Configure…"}
          </Button>
        ) : null}
      </div>

      {status.state === "manual" ? (
        <Notice tone="amber">
          This file can't be merged automatically (hand-managed or unparseable). Run{" "}
          <span className="font-mono">pg-worktrees hook {status.tool}</span> in a terminal for a snippet to add yourself.
        </Notice>
      ) : null}

      {preview ? (
        <div className="flex flex-col gap-2">
          <p className="text-muted text-xs">
            {preview.changed
              ? `This ${preview.exists ? "merges into" : "creates"} ${preview.relativePath} — existing settings and hooks are kept:`
              : `${preview.relativePath} already contains exactly this — nothing to write:`}
          </p>
          <Card padding="none" variant="inset">
            <pre className="max-h-64 overflow-auto p-3 font-mono text-text text-xs">{preview.after}</pre>
          </Card>
          <div className="flex items-center gap-2">
            {preview.changed ? (
              <Button disabled={busy} onClick={apply} size="sm" variant="default">
                {busy ? "writing…" : "Write file"}
              </Button>
            ) : null}
            <Button onClick={() => setPreview(null)} size="sm" variant="ghost">
              {preview.changed ? "Cancel" : "Close"}
            </Button>
          </div>
        </div>
      ) : null}

      {written ? (
        <Notice tone="green">
          Wrote {status.relativePath}. The commands reference <span className="font-mono">$HOME/.local/bin/pg-worktrees</span>, so the file
          is portable — but before committing it, make sure teammates install the CLI too
          {status.tool === "claude" ? " (a missing command would block Claude Code's worktree creation)" : ""}.
        </Notice>
      ) : null}
      {error ? <Notice tone="red">{error}</Notice> : null}
    </Card>
  );
}
