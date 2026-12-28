import { Button } from "@branchkit/ui/components/button";
import { Card } from "@branchkit/ui/components/card";
import { Notice } from "@branchkit/ui/components/notice";
import { createRootRoute, type ErrorComponentProps, Navigate, Outlet, useRouter } from "@tanstack/react-router";
import { useEffect } from "react";

import { UpdateBanner } from "../components/update-banner";
import { ProjectsProvider } from "../hooks/projects-context";

export const Route = createRootRoute({
  component: RootLayout,
  errorComponent: RootRouteError,
  notFoundComponent: () => <Navigate replace to="/" />,
});

/**
 * Route-level error UI: a throw in a beforeLoad/loader (e.g. the entry redirect's
 * projects.list()) previously fell through to TanStack Router's unstyled default.
 */
function RootRouteError({ error }: ErrorComponentProps) {
  const router = useRouter();

  return (
    <div className="flex h-screen items-center justify-center bg-background p-6 text-foreground" role="alert">
      <Card className="w-full max-w-lg">
        <h1 className="font-semibold text-base text-foreground">Something went wrong</h1>
        <Notice tone="red">{error instanceof Error ? error.message : String(error)}</Notice>
        <div className="flex gap-2">
          <Button onClick={() => void router.invalidate()}>Try again</Button>
          <Button onClick={() => window.location.reload()} variant="outline">
            Reload app
          </Button>
        </div>
      </Card>
    </div>
  );
}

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
