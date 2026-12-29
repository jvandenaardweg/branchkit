import { createFileRoute } from "@tanstack/react-router";

import { docsMarkdown } from "../docs/markdown";

/** Every page under /docs in Markdown, at the address of the page with .md behind it. */
export const Route = createFileRoute("/docs_/{$page}.md")({
  server: { handlers: { GET: ({ params }) => docsMarkdown(`/docs/${params.page}`) } },
});
