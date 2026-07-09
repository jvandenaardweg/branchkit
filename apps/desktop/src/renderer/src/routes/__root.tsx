import { createRootRoute, Navigate, Outlet, useRouter } from "@tanstack/react-router";
import { useEffect } from "react";

import { UpdateBanner } from "../components/update-banner";
import { ProjectsProvider } from "../hooks/projects-context";

export const Route = createRootRoute({
  component: RootLayout,
  notFoundComponent: () => <Navigate replace to="/" />,
});

function RootLayout() {
  const router = useRouter();

  // Follow active-project changes pushed by main (e.g. the tray's project switcher) so the
  // window and the tray never point at different projects. The topology route's setActive
  // echo back to main is a same-id no-op there, so no ref gymnastics are needed here.
  useEffect(
    () =>
      window.api.projects.onActiveChanged((id) => {
        if (id) {
          void router.navigate({ to: "/projects/$projectId", params: { projectId: id } });
        }
      }),
    [router]
  );

  return (
    <ProjectsProvider>
      <div className="flex h-screen min-h-0 flex-col">
        <UpdateBanner />
        <div className="min-h-0 flex-1">
          <Outlet />
        </div>
      </div>
    </ProjectsProvider>
  );
}
