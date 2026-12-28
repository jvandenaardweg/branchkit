import { Card } from "@branchkit/ui/components/card";
import { Notice } from "@branchkit/ui/components/notice";
import type { IntegrationsStatus } from "@shared/api";
import type { ProjectSummary } from "@shared/domain";
import { Link } from "@tanstack/react-router";
import { useState } from "react";

import { useCachedIpcValue } from "../hooks/use-cached-ipc-value";
import { CliBanner, HookToolRow } from "./integration-card-parts";
import { ProvisioningExplainer } from "./provisioning-explainer";

/**
 * The AI Harnesses section of project settings: the same `HookToolRow` list card as
 * the wizard's agent step (one row per tool, one-click Set up, Preview/Remove in the
 * ellipsis menu). The disk is the source of truth — status reloads on mount and window
 * focus, and apply/remove re-run main-side against the file as it exists at write time.
 */
export function ProjectIntegrationsSection({ project }: { project: ProjectSummary }) {
  const [error, setError] = useState<string | null>(null);

  const [status, setStatus, load] = useCachedIpcValue<IntegrationsStatus>(
    `integrations:${project.id}`,
    async () => {
      const next = await window.api.integrations.status(project.id);

      setError(null);

      return next;
    },
    (err) => setError(err instanceof Error ? err.message : "failed to read integration status")
  );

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
        Cursor and Codex have no removal hook — databases of deleted worktrees are swept from here (or enable{" "}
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
      <p className="text-faint text-xs">
        Codex: run <span className="font-mono">/hooks</span> inside Codex once to trust the hook. Worktrees the Codex app manages itself
        (they check out a detached HEAD) are skipped.
      </p>

      {error ? <Notice tone="red">{error}</Notice> : null}
    </div>
  );
}
