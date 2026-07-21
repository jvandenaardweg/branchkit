import { createFileRoute, Navigate, useNavigate } from "@tanstack/react-router";

import { DiffLoading, ReviewChangesScreen, type ReviewChangesView } from "../../../../components/review-changes-screen";
import { useTopologyView } from "../../../../components/topology-view-context";

// Exported so the generated route tree can name this route's search type (TS4023 otherwise).
export interface DiffSearch {
  /** Which view the screen opens on; the segmented control writes it back. */
  view?: ReviewChangesView;
  /** Absolute worktree path — the unique key (branch slugs collide, and detach nulls the branch). */
  wt?: string;
}

export const Route = createFileRoute("/_shell/projects/$projectId/_topology/diff")({
  validateSearch: (search: Record<string, unknown>): DiffSearch => ({
    view: search.view === "data" ? "data" : undefined,
    wt: typeof search.wt === "string" ? search.wt : undefined,
  }),
  component: DiffRoute,
});

function DiffRoute() {
  const { projectId } = Route.useParams();
  const { view, wt } = Route.useSearch();
  const navigate = useNavigate();
  const { graph, loading, project } = useTopologyView();

  const worktree = wt ? (graph?.worktrees.find((w) => w.path === wt) ?? null) : null;

  if (!worktree) {
    // On a deep-link/reload the graph may still be loading; wait rather than bounce so a
    // valid worktree isn't discarded. Gate on `loading` only (not `!graph`): once the fetch
    // settles — resolved without the worktree, or rejected outright — fall back to the panes,
    // which surface any load error. Waiting on `!graph` would strand a failed load here forever.
    if (wt && loading) {
      return (
        <div className="h-full overflow-y-auto p-6">
          <DiffLoading />
        </div>
      );
    }
    return <Navigate params={{ projectId }} replace to="/projects/$projectId" />;
  }

  return (
    <ReviewChangesScreen
      // Back keeps ?sel/?tab (carried into this URL by the panes) so the selection is restored.
      onBack={() =>
        navigate({
          to: "/projects/$projectId",
          params: { projectId },
          replace: true,
          search: (prev) => ({ sel: prev.sel, tab: prev.tab }),
        })
      }
      onViewChange={(next) =>
        navigate({
          to: "/projects/$projectId/diff",
          params: { projectId },
          replace: true,
          search: (prev) => ({ ...prev, view: next === "data" ? next : undefined, wt }),
        })
      }
      projectId={project.id}
      view={view ?? "schema"}
      worktree={worktree}
    />
  );
}
