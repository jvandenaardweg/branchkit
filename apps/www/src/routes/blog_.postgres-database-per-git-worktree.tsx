import { createFileRoute } from "@tanstack/react-router";

import { ARTICLES } from "../blog/articles";
import { articleHead } from "../blog/head";
import { ArticlePage } from "../blog/page";
import * as text from "../blog/postgres-database-per-git-worktree.mdx";

export const Route = createFileRoute("/blog_/postgres-database-per-git-worktree")({
  head: () => articleHead(ARTICLES.worktrees),
  component: () => <ArticlePage article={ARTICLES.worktrees} text={text} />,
});
