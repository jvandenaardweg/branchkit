import { createHashHistory, createRouter, RouterProvider } from "@tanstack/react-router";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { ErrorBoundary } from "./components/error-boundary";
import { ToastProvider } from "./components/ui/toast";
import { TooltipProvider } from "./components/ui/tooltip";
import { routeTree } from "./routeTree.gen";
import "./styles/globals.css";

// Hash history: prod loads the renderer over file:// (win.loadFile), and hash-only
// navigation never trips the main-process will-navigate lock (it compares pathname only).
// No router pending component: cold-start loading is already covered by ProjectsProvider's
// gate, and a pending fallback (esp. at defaultPendingMs:0) would flash the full window on
// every return to "/" — whose beforeLoad does a couple of quick IPC round-trips.
const router = createRouter({
  routeTree,
  history: createHashHistory(),
});

declare module "@tanstack/react-router" {
  interface Register {
    router: typeof router;
  }
}

const container = document.getElementById("root");
if (!container) {
  throw new Error("root container missing");
}

createRoot(container).render(
  <StrictMode>
    <ErrorBoundary>
      <TooltipProvider>
        <ToastProvider>
          <RouterProvider router={router} />
        </ToastProvider>
      </TooltipProvider>
    </ErrorBoundary>
  </StrictMode>
);
