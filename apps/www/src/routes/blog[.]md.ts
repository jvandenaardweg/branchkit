import { createFileRoute } from "@tanstack/react-router";

import { asMarkdown, blogMarkdown } from "../blog/markdown";

export const Route = createFileRoute("/blog.md")({
  server: { handlers: { GET: () => asMarkdown(blogMarkdown()) } },
});
