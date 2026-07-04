import { createFileRoute, Navigate, useNavigate } from "@tanstack/react-router";
import { ProjectForm } from "../../../../components/project-form";
import { useProjectFromParams, useProjectsContext } from "../../../../hooks/projects-context";

export const Route = createFileRoute("/_shell/projects/$projectId/edit")({
  component: EditProject,
});

function EditProject() {
  const { projectId } = Route.useParams();
  const navigate = useNavigate();
  const { remove, update } = useProjectsContext();
  const project = useProjectFromParams(projectId);

  if (!project) {
    return <Navigate replace to="/" />;
  }

  return (
    <ProjectForm
      initial={project}
      onCancel={() => navigate({ to: "/" })}
      onDelete={async (id) => {
        await remove(id);
        await navigate({ to: "/" });
      }}
      onOpenIntegrations={() => navigate({ to: "/projects/$projectId/integrations", params: { projectId } })}
      onSubmit={async (input) => {
        await update(project.id, input);
        await navigate({ to: "/" });
      }}
    />
  );
}
