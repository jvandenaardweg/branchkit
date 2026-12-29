import { createFileRoute } from "@tanstack/react-router";

import { docsMarkdown } from "../docs/markdown";

export const Route = createFileRoute("/docs.md")({
  server: { handlers: { GET: () => docsMarkdown("/docs") } },
});
