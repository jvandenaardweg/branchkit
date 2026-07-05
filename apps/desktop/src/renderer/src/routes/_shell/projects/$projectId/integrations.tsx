import { createFileRoute, redirect } from "@tanstack/react-router";

/**
 * The Integrations screen is now a section of the project-settings route. This path is
 * kept only to redirect existing links (the tray, deep links) to `/edit?section=integrations`.
 */
export const Route = createFileRoute("/_shell/projects/$projectId/integrations")({
  beforeLoad: ({ params }) => {
    throw redirect({ to: "/projects/$projectId/edit", params, replace: true, search: { section: "integrations" } });
  },
  component: () => null,
});
