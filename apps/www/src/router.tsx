import { createRouter } from "@tanstack/react-router";

import { routeTree } from "./routeTree.gen";

// TanStack Start discovers this factory (via `src/router.tsx`) to build a router per
// request on the server and once on the client.
export function getRouter() {
  return createRouter({
    routeTree,
    // Every link is a plain one, so the browser itself can keep the place of the reader (startAll turns that on). The router would go
    // back to the last part that they picked in the contents of an article when they reload the page.
    scrollRestoration: () => false,
    defaultPreload: "intent",
  });
}
