import { Button } from "@branchkit/ui/components/button";
import { EmptyState } from "@branchkit/ui/components/empty-state";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useEffect } from "react";

import { PROJECT_SECTIONS, ProjectForm, type ProjectSection } from "../../../../components/project-form";
import { useProjectFromParams, useProjectsContext } from "../../../../hooks/projects-context";

// Exported so the generated route tree can name this route's search type (TS4023 otherwise).
export interface EditSearch {
  section: ProjectSection;
}

export const Route = createFileRoute("/_shell/projects/$projectId/edit")({
  validateSearch: (search: Record<string, unknown>): EditSearch => ({
    section: PROJECT_SECTIONS.includes(search.section as ProjectSection) ? (search.section as ProjectSection) : "project",
  }),
  component: EditProject,
});

function EditProject() {
  const { projectId } = Route.useParams();
  const { section } = Route.useSearch();
  const navigate = useNavigate();
  const { remove, update } = useProjectsContext();
  const project = useProjectFromParams(projectId);

  if (!project) {
    return <ProjectNotFound />;
  }

  return (
    <ProjectForm
      initial={project}
      // Remount on project change: RHF seeds defaultValues once, so without a per-project key
      // navigating between two projects' edit pages would keep the first project's form values.
      key={project.id}
      onDelete={async (id) => {
        await remove(id);
        await navigate({ to: "/" });
      }}
      onClose={() => navigate({ to: "/projects/$projectId", params: { projectId } })}
      onSectionChange={(next) =>
        navigate({ to: "/projects/$projectId/edit", params: { projectId }, replace: true, search: { section: next } })
      }
      onSubmit={async (input) => {
        await update(project.id, input);
      }}
      section={section}
    />
  );
}

/**
 * Landing here with a stale deep link (project id no longer exists) would otherwise
 * redirect with no explanation — so acknowledge the miss briefly, then return home.
 */
function ProjectNotFound() {
  const navigate = useNavigate();

  useEffect(() => {
    const timer = setTimeout(() => void navigate({ replace: true, to: "/" }), 3000);

    return () => clearTimeout(timer);
  }, [navigate]);

  return (
    <div className="flex h-full flex-col items-center justify-center gap-3">
      <EmptyState description="It may have been removed. Taking you back…" title="Project not found" tone="red" />
      <Button onClick={() => navigate({ replace: true, to: "/" })} size="sm" variant="outline">
        Go back now
      </Button>
    </div>
  );
}
