import { createFileRoute, useNavigate } from "@tanstack/react-router";

import { TopologyPanes } from "../../../../components/topology-view";

export const Route = createFileRoute("/_shell/projects/$projectId/_topology/")({
  component: TopologyIndex,
});

function TopologyIndex() {
  const { projectId } = Route.useParams();
  const navigate = useNavigate();
  return (
    <TopologyPanes
      onOpenIntegrations={() => navigate({ to: "/projects/$projectId/edit", params: { projectId }, search: { section: "integrations" } })}
      onViewChanges={(wt, view) =>
        // Spread keeps ?sel/?tab in the diff URL so Back restores the selection.
        navigate({
          to: "/projects/$projectId/diff",
          params: { projectId },
          search: (prev) => ({ ...prev, view: view === "data" ? view : undefined, wt }),
        })
      }
    />
  );
}
