import { EmptyState } from "@pg-worktrees/ui/components/empty-state";
import { createFileRoute, Navigate, useNavigate } from "@tanstack/react-router";
import { MigrationDiffScreen } from "../../../../components/migration-diff-screen";
import { useTopologyView } from "../../../../components/topology-view-context";

// Exported so the generated route tree can name this route's search type (TS4023 otherwise).
export interface DiffSearch {
  /** Absolute worktree path — the unique key (branch slugs collide, and detach nulls the branch). */
  wt?: string;
}

export const Route = createFileRoute("/_shell/projects/$projectId/_topology/diff")({
  validateSearch: (search: Record<string, unknown>): DiffSearch => ({
    wt: typeof search.wt === "string" ? search.wt : undefined,
  }),
  component: DiffRoute,
});

function DiffRoute() {
  const { projectId } = Route.useParams();
  const { wt } = Route.useSearch();
  const navigate = useNavigate();
  const { graph, loading, project } = useTopologyView();

  const worktree = wt ? (graph?.worktrees.find((w) => w.path === wt) ?? null) : null;

  if (!worktree) {
    // On a deep-link/reload the graph may still be loading; wait rather than bounce so a
    // valid worktree isn't discarded. Gate on `loading` only (not `!graph`): once the fetch
    // settles — resolved without the worktree, or rejected outright — fall back to the panes,
    // which surface any load error. Waiting on `!graph` would strand a failed load here forever.
    if (wt && loading) {
      return <EmptyState className="h-full" title="Loading schema changes…" />;
    }
    return <Navigate params={{ projectId }} replace to="/projects/$projectId" />;
  }

  return (
    <MigrationDiffScreen
      onBack={() => navigate({ to: "/projects/$projectId", params: { projectId }, replace: true })}
      projectId={project.id}
      worktree={worktree}
    />
  );
}
