import { createFileRoute } from "@tanstack/react-router";

import { ARTICLES } from "../blog/articles";
import { articleMarkdown, asMarkdown } from "../blog/markdown";
import * as text from "../blog/set-up-git-worktree.mdx";

export const Route = createFileRoute("/blog_/set-up-git-worktree.md")({
  server: { handlers: { GET: () => asMarkdown(articleMarkdown(ARTICLES.setUpWorktree, text)) } },
});
