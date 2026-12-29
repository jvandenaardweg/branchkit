import { createFileRoute } from "@tanstack/react-router";

import { aboutMarkdown } from "../about/markdown";
import { asMarkdown } from "../blog/markdown";

export const Route = createFileRoute("/about.md")({
  server: { handlers: { GET: () => asMarkdown(aboutMarkdown()) } },
});
