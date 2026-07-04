import { createFileRoute, Navigate, Outlet, useNavigate } from "@tanstack/react-router";
import { useEffect } from "react";
import { TopologyView } from "../../../../components/topology-view";
import { useProjectFromParams } from "../../../../hooks/projects-context";

// Exported so child routes (index/diff) can name the inherited search type in their own
// generated Route types (TS4023 otherwise).
export interface TopologySearch {
  /** One-shot handoff from setup/add: kick the first snapshot refresh, then strip. */
  fresh?: boolean;
}

export const Route = createFileRoute("/_shell/projects/$projectId/_topology")({
  validateSearch: (search: Record<string, unknown>): TopologySearch => ({
    fresh: search.fresh === true || search.fresh === "true" ? true : undefined,
  }),
  component: TopologyLayout,
});

/**
 * The pathless topology layout: resolves the project, tells main it is active, and keeps
 * `TopologyView` mounted (keyed by project) around the child route (`<Outlet/>` → the split
 * panes or the schema-diff screen) so selection + the activity log survive that round-trip.
 */
function TopologyLayout() {
  const { projectId } = Route.useParams();
  const { fresh } = Route.useSearch();
  const navigate = useNavigate();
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
    <TopologyView
      autoStartRefresh={fresh === true}
      key={project.id}
      onAutoRefreshStarted={() => navigate({ to: "/projects/$projectId", params: { projectId: project.id }, replace: true, search: {} })}
      project={project}
    >
      <Outlet />
    </TopologyView>
  );
}
