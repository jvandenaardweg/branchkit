import { Toaster } from "@branchkit/ui/components/sonner";
import { TooltipProvider } from "@branchkit/ui/components/tooltip";
import { createHashHistory, createRouter, RouterProvider } from "@tanstack/react-router";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";

import { ErrorBoundary } from "./components/error-boundary";
import { reportUnhandled } from "./lib/report-failure";
import { routeTree } from "./routeTree.gen";

// Hash history: prod loads the renderer over file:// (win.loadFile), and hash-only
// navigation never trips the main-process will-navigate lock (it compares pathname only).
// No router pending component: cold-start loading is already covered by ProjectsProvider's
// gate, and a pending fallback (esp. at defaultPendingMs:0) would flash the full window on
// every return to "/" — whose beforeLoad does a couple of quick IPC round-trips.
const createAppRouter = () => createRouter({ routeTree, history: createHashHistory() });

declare module "@tanstack/react-router" {
  interface Register {
    router: ReturnType<typeof createAppRouter>;
  }
}

/** The whole app in `container`. Returns what takes it out again. */
export function renderApp(container: Element): () => void {
  const root = createRoot(container);
  const stopReporting = reportUnhandled();

  root.render(
    <StrictMode>
      <ErrorBoundary>
        <TooltipProvider>
          <RouterProvider router={createAppRouter()} />
          <Toaster />
        </TooltipProvider>
      </ErrorBoundary>
    </StrictMode>
  );

  return () => {
    root.unmount();
    stopReporting();
  };
}
