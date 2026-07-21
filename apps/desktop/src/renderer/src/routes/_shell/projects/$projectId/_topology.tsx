import { createFileRoute, Navigate, Outlet, useNavigate } from "@tanstack/react-router";
import { useCallback, useEffect } from "react";

import { TopologyView } from "../../../../components/topology-view";
import { useProjectFromParams } from "../../../../hooks/projects-context";
import {
  type DetailTab,
  parseSelectionParam,
  parseTabParam,
  type ProjectSearch,
  resolveTab,
  searchForSelection,
  searchForTab,
  type SelectionId,
} from "../../../../lib/selection";

export const Route = createFileRoute("/_shell/projects/$projectId/_topology")({
  // Selection + tab live in the URL so the sidebar, canvas, and detail pane share one
  // source of truth, project switches clear it for free (they navigate without search),
  // and a worktree is deep-linkable. Values are untrusted — shape-validated here.
  validateSearch: (search: Record<string, unknown>): ProjectSearch => ({
    sel: parseSelectionParam(search.sel),
    tab: parseTabParam(search.tab),
  }),
  component: TopologyLayout,
});

/**
 * The pathless topology layout: resolves the project, tells main it is active, and keeps
 * `TopologyView` mounted (keyed by project) around the child route (`<Outlet/>` → the split
 * panes or the schema-diff screen) so the activity log survives that round-trip.
 */
function TopologyLayout() {
  const { projectId } = Route.useParams();
  const { sel, tab } = Route.useSearch();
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

  // Every write replaces: selection changes are view state, not history entries.
  // searchForSelection resets the tab atomically when the selection changes worktree.
  const setSelectedId = useCallback(
    (id: SelectionId) => {
      navigate({
        to: "/projects/$projectId",
        params: { projectId },
        replace: true,
        search: (prev) => searchForSelection(prev, id),
      });
    },
    [navigate, projectId]
  );
  const setTab = useCallback(
    (next: DetailTab) => {
      navigate({
        to: "/projects/$projectId",
        params: { projectId },
        replace: true,
        search: (prev) => searchForTab(prev, next),
      });
    },
    [navigate, projectId]
  );

  if (!project) {
    return <Navigate replace to="/" />;
  }

  return (
    <TopologyView
      key={project.id}
      project={project}
      selectedId={sel ?? null}
      setSelectedId={setSelectedId}
      setTab={setTab}
      tab={resolveTab(sel ?? null, tab)}
    >
      <Outlet />
    </TopologyView>
  );
}
