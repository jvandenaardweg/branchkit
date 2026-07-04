import { createFileRoute, Navigate, useNavigate } from "@tanstack/react-router";
import { ProjectIntegrations } from "../../../../components/project-integrations";
import { useProjectFromParams } from "../../../../hooks/projects-context";

export const Route = createFileRoute("/_shell/projects/$projectId/integrations")({
  component: Integrations,
});

function Integrations() {
  const { projectId } = Route.useParams();
  const navigate = useNavigate();
  const project = useProjectFromParams(projectId);

  if (!project) {
    return <Navigate replace to="/" />;
  }

  return (
    <ProjectIntegrations
      onClose={() => navigate({ to: "/" })}
      onOpenGeneral={() => navigate({ to: "/projects/$projectId/edit", params: { projectId } })}
      project={project}
    />
  );
}
