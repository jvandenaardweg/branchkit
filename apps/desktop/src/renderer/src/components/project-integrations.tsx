import { Badge } from "@pg-worktrees/ui/components/badge";
import { Button } from "@pg-worktrees/ui/components/button";
import { Card } from "@pg-worktrees/ui/components/card";
import { Notice } from "@pg-worktrees/ui/components/notice";
import type { IntegrationPreview, IntegrationStatus, IntegrationsStatus } from "@shared/api";
import type { ProjectSummary } from "@shared/domain";
import { Link } from "@tanstack/react-router";
import { useCallback, useEffect, useState } from "react";

import { ExternalLinkIcon, XIcon } from "./icons";
import { BrandChip, CliBanner, IntegrationPreviewPane, ManualSetupNotice, STATE_BADGE } from "./integration-card-parts";
import { ProvisioningExplainer } from "./provisioning-explainer";

/**
 * Per-project Integrations content: one card per supported tool (Claude Code,
 * Cursor) with live detection of the repo's hook config, a merge preview, and a
 * one-click write. The disk is the source of truth — status reloads on mount and
 * window focus, and `apply` re-merges main-side at write time. Deliberately keeps its
 * preview-gated Configure…/Update…/Review flow, distinct from the wizard's one-click
 * card, but shares the badge/chip/preview/manual presentation via integration-card-parts.
 *
 * Rendered as the Integrations section of the project-settings screen.
 */
export function ProjectIntegrationsSection({ project }: { project: ProjectSummary }) {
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
    <div className="flex flex-col gap-4">
      <ProvisioningExplainer />

      {cliMissing ? <CliBanner onInstalled={load} status={status} /> : null}

      {status?.tools.map((tool) => (
        <IntegrationCard disabled={cliMissing} key={tool.tool} onApplied={setStatus} projectId={project.id} status={tool} />
      ))}

      {error ? <Notice tone="red">{error}</Notice> : null}
    </div>
  );
}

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
        <span className="flex items-start gap-3">
          <BrandChip tool={status.tool} />
          <span className="flex flex-col gap-1">
            <span className="flex items-center gap-2">
              <span className="font-medium text-foreground text-sm">{status.label}</span>
              <Badge tone={badge.tone}>{badge.label}</Badge>
              {status.detected ? <Badge tone="purple">detected</Badge> : null}
            </span>
            <span className="text-muted-foreground text-xs">{status.description}</span>
            <span className="font-mono text-faint text-xs">
              {status.relativePath}
              {" · "}
              <a
                className="inline-flex items-center gap-0.5 underline hover:text-foreground"
                href={status.docsUrl}
                rel="noreferrer"
                target="_blank"
              >
                docs
                <ExternalLinkIcon aria-hidden className="size-3" />
              </a>
            </span>
            {status.tool === "cursor" ? (
              <span className="text-faint text-xs">
                Cursor has no removal hook — databases of deleted worktrees are swept from here (or enable{" "}
                <Link
                  className="underline hover:text-foreground"
                  params={{ projectId }}
                  search={{ section: "provisioning" }}
                  to="/projects/$projectId/edit"
                >
                  auto-drop
                </Link>{" "}
                in Provisioning).
              </span>
            ) : null}
          </span>
        </span>
        {status.state === "manual" ? null : preview === null ? (
          <Button disabled={disabled} onClick={openPreview} size="sm" variant={status.state === "configured" ? "outline" : "default"}>
            {status.state === "configured" ? "Review" : status.state === "stale" ? "Update…" : "Configure…"}
          </Button>
        ) : null}
      </div>

      {status.state === "manual" ? <ManualSetupNotice tool={status.tool} /> : null}

      {preview ? (
        <div className="flex flex-col gap-2">
          <p className="text-muted-foreground text-xs">
            {preview.changed
              ? `This ${preview.exists ? "merges into" : "creates"} ${preview.relativePath} — existing settings and hooks are kept:`
              : `${preview.relativePath} already contains exactly this — nothing to write:`}
          </p>
          <IntegrationPreviewPane after={preview.after} />
          <div className="flex items-center gap-2">
            {preview.changed ? (
              <Button disabled={busy} onClick={apply} size="sm">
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
        <Notice aria-live="polite" className="flex items-start justify-between gap-3" tone="green">
          <span>
            Wrote {status.relativePath}. The commands reference <span className="font-mono">$HOME/.local/bin/pg-worktrees</span>, so the
            file is portable — but before committing it, make sure teammates install the CLI too
            {status.tool === "claude" ? " (a missing command would block Claude Code's worktree creation)" : ""}.
          </span>
          <Button aria-label="Dismiss" onClick={() => setWritten(false)} size="sm" square variant="ghost">
            <XIcon aria-hidden />
          </Button>
        </Notice>
      ) : null}
      {error ? <Notice tone="red">{error}</Notice> : null}
    </Card>
  );
}
