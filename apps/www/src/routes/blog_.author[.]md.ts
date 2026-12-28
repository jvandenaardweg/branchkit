import { createFileRoute } from "@tanstack/react-router";

import { asMarkdown, authorMarkdown } from "../blog/markdown";

export const Route = createFileRoute("/blog_/author.md")({
  server: { handlers: { GET: () => asMarkdown(authorMarkdown()) } },
});
