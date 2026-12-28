import { createFileRoute } from "@tanstack/react-router";

import { authorHead } from "../blog/head";
import { AuthorPage } from "../blog/page";

export const Route = createFileRoute("/blog_/author")({
  head: authorHead,
  component: () => <AuthorPage />,
});
