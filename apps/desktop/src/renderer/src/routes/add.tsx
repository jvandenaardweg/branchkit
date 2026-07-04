import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { SetupScreen } from "../components/setup-screen";
import { useProjectCreatedNavigation } from "../hooks/projects-context";

export const Route = createFileRoute("/add")({
  component: AddProject,
});

function AddProject() {
  const navigate = useNavigate();
  const onCreated = useProjectCreatedNavigation();
  // Cancel closes to `/`, which redirects back to the still-active project's topology.
  return <SetupScreen onCancel={() => navigate({ to: "/" })} onComplete={onCreated} title="Create project" />;
}
