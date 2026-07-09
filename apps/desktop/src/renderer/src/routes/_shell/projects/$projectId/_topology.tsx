import { createFileRoute, Navigate, Outlet } from "@tanstack/react-router";
import { useEffect } from "react";

import { TopologyView } from "../../../../components/topology-view";
import { useProjectFromParams } from "../../../../hooks/projects-context";

export const Route = createFileRoute("/_shell/projects/$projectId/_topology")({
  component: TopologyLayout,
});

/**
 * The pathless topology layout: resolves the project, tells main it is active, and keeps
 * `TopologyView` mounted (keyed by project) around the child route (`<Outlet/>` → the split
 * panes or the schema-diff screen) so selection + the activity log survive that round-trip.
 */
function TopologyLayout() {
  const { projectId } = Route.useParams();
  const project = useProjectFromParams(projectId);

  // Tell main which project the user is viewing so the tray + single topology poll mirror
  // the window (and it's restored across launches). Same-id echoes — the persisted id at
  // launch, a tray switch bouncing back — are absorbed by main's guard.
  useEffect(() => {
    if (project) {
      window.api.projects.setActive(project.id);
    }
  }, [project]);

  if (!project) {
    return <Navigate replace to="/" />;
  }

  return (
    <TopologyView key={project.id} project={project}>
      <Outlet />
    </TopologyView>
  );
}
