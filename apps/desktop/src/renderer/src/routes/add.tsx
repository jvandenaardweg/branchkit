import { createFileRoute, useNavigate } from "@tanstack/react-router";

import { SetupWizard } from "../components/setup-wizard";
import { useOpenProjectNavigation } from "../hooks/projects-context";

export const Route = createFileRoute("/add")({
  component: AddProject,
});

function AddProject() {
  const navigate = useNavigate();
  const openProject = useOpenProjectNavigation();

  // Cancel closes to `/`, which redirects back to the still-active project's topology.
  return <SetupWizard onCancel={() => navigate({ to: "/" })} onDone={openProject} title="Create project" />;
}
