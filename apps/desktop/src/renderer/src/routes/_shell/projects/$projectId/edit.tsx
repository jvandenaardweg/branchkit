import { createFileRoute, Navigate, useNavigate } from "@tanstack/react-router";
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
    return <Navigate replace to="/" />;
  }

  return (
    <ProjectForm
      initial={project}
      onDelete={async (id) => {
        await remove(id);
        await navigate({ to: "/" });
      }}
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
