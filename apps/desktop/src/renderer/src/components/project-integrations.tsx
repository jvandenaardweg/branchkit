import { Card } from "@pg-worktrees/ui/components/card";
import { Notice } from "@pg-worktrees/ui/components/notice";
import type { IntegrationsStatus } from "@shared/api";
import type { ProjectSummary } from "@shared/domain";
import { Link } from "@tanstack/react-router";
import { useCallback, useEffect, useState } from "react";

import { CliBanner, HookToolRow } from "./integration-card-parts";
import { ProvisioningExplainer } from "./provisioning-explainer";

/**
 * The AI Harnesses section of project settings: the same `HookToolRow` list card as
 * the wizard's agent step (one row per tool, one-click Set up, Preview/Remove in the
 * ellipsis menu). The disk is the source of truth — status reloads on mount and window
 * focus, and apply/remove re-run main-side against the file as it exists at write time.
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

      {status ? (
        <Card padding="none">
          <div className="divide-y divide-border">
            {status.tools.map((tool) => (
              <HookToolRow disabled={cliMissing} key={tool.tool} onApplied={setStatus} projectId={project.id} status={tool} />
            ))}
          </div>
        </Card>
      ) : null}

      <p className="text-faint text-xs">
        Cursor has no removal hook — databases of deleted worktrees are swept from here (or enable{" "}
        <Link
          className="underline hover:text-foreground"
          params={{ projectId: project.id }}
          search={{ section: "provisioning" }}
          to="/projects/$projectId/edit"
        >
          auto-drop
        </Link>{" "}
        in Provisioning).
      </p>

      {error ? <Notice tone="red">{error}</Notice> : null}
    </div>
  );
}
