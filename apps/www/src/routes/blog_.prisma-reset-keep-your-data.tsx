import { createFileRoute } from "@tanstack/react-router";

import { ARTICLES } from "../blog/articles";
import { articleHead } from "../blog/head";
import { ArticlePage } from "../blog/page";
import * as text from "../blog/prisma-reset-keep-your-data.mdx";

export const Route = createFileRoute("/blog_/prisma-reset-keep-your-data")({
  head: () => articleHead(ARTICLES.prismaReset),
  component: () => <ArticlePage article={ARTICLES.prismaReset} text={text} />,
});
