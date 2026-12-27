import { createFileRoute } from "@tanstack/react-router";

import { ARTICLES } from "../blog/articles";
import { articleMarkdown, asMarkdown } from "../blog/markdown";
import * as text from "../blog/postgres-database-per-git-worktree.mdx";

export const Route = createFileRoute("/blog_/postgres-database-per-git-worktree.md")({
  server: { handlers: { GET: () => asMarkdown(articleMarkdown(ARTICLES.worktrees, text)) } },
});
