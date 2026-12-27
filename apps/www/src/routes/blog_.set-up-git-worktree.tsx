import { createFileRoute } from "@tanstack/react-router";

import { ARTICLES } from "../blog/articles";
import { articleHead } from "../blog/head";
import { ArticlePage } from "../blog/page";
import * as text from "../blog/set-up-git-worktree.mdx";

export const Route = createFileRoute("/blog_/set-up-git-worktree")({
  head: () => articleHead(ARTICLES.setUpWorktree),
  component: () => <ArticlePage article={ARTICLES.setUpWorktree} text={text} />,
});
