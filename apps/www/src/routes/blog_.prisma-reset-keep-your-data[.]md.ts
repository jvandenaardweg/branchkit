import { createFileRoute } from "@tanstack/react-router";

import { ARTICLES } from "../blog/articles";
import { articleMarkdown, asMarkdown } from "../blog/markdown";
import * as text from "../blog/prisma-reset-keep-your-data.mdx";

export const Route = createFileRoute("/blog_/prisma-reset-keep-your-data.md")({
  server: { handlers: { GET: () => asMarkdown(articleMarkdown(ARTICLES.prismaReset, text)) } },
});
