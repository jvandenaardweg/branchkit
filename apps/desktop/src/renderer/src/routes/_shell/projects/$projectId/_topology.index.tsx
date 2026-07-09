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
      onViewSchemaChanges={(wt) => navigate({ to: "/projects/$projectId/diff", params: { projectId }, search: { wt } })}
    />
  );
}
