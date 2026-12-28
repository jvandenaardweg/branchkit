import { createFileRoute, redirect } from "@tanstack/react-router";

/**
 * The entry redirect. It is the single place that decides which project is "active" on a
 * cold start, a deleted-persisted-id, or any bare `/` navigation (settings/edit/etc. all
 * close to `/`): no projects → first-run setup; otherwise the persisted active project if
 * it still exists, else the first one.
 */
export const Route = createFileRoute("/")({
  beforeLoad: async () => {
    const projects = await window.api.projects.list();

    if (projects.length === 0) {
      throw redirect({ to: "/setup", replace: true });
    }

    const persisted = await window.api.projects.getLastActive();
    const id = persisted && projects.some((p) => p.id === persisted) ? persisted : projects[0].id;

    throw redirect({ to: "/projects/$projectId", params: { projectId: id }, replace: true });
  },
});
