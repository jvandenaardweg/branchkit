import { createFileRoute, lazyRouteComponent, notFound } from "@tanstack/react-router";

/** The pictures to build the website with, only on the dev server. In a build this is a page that doesn't exist, without any of its code. */
export const Route = createFileRoute("/library")({
  beforeLoad: () => {
    if (!import.meta.env.DEV) {
      throw notFound();
    }
  },
  head: () => ({ meta: [{ title: "Library: Branchkit" }] }),
  component: import.meta.env.DEV ? lazyRouteComponent(() => import("../home/library"), "LibraryPage") : undefined,
});
