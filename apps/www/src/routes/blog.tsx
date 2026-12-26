import { createFileRoute } from "@tanstack/react-router";

import { blogHead } from "../blog/head";
import { BlogPage } from "../blog/page";

export const Route = createFileRoute("/blog")({
  head: blogHead,
  component: () => <BlogPage />,
});
