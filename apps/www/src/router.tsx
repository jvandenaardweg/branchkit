import { createRouter } from "@tanstack/react-router";

import { routeTree } from "./routeTree.gen";

// TanStack Start discovers this factory (via `src/router.tsx`) to build a router per
// request on the server and once on the client.
export function getRouter() {
  return createRouter({
    routeTree,
    scrollRestoration: true,
    defaultPreload: "intent",
  });
}
