import { createFileRoute } from "@tanstack/react-router";

import { ABOUT } from "../about/about";
import { ALL, articlePath, AUTHOR_PATH } from "../blog/articles";
import { ALL_PAGES } from "../docs/pages";
import { SITE } from "../home/commands";

/** The pages that list all articles change when there is a new one, and not when only the text of an article does. */
const listed = ALL[0].published;

/** The homepage and the one about Branchkit have no date: it would be kept by hand, and search engines ignore a date that is wrong. */
const PAGES: { path: string; updated?: string }[] = [
  { path: "/" },
  { path: ABOUT.path },
  { path: "/blog", updated: listed },
  { path: AUTHOR_PATH, updated: listed },
  ...ALL_PAGES.map(({ path, updated }) => ({ path, updated })),
  ...ALL.map(({ slug, updated }) => ({ path: articlePath(slug), updated })),
];

const sitemap = () => `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${PAGES.map(({ path, updated }) => `  <url><loc>${SITE}${path}</loc>${updated ? `<lastmod>${updated}</lastmod>` : ""}</url>`).join("\n")}
</urlset>
`;

export const Route = createFileRoute("/sitemap.xml")({
  server: { handlers: { GET: () => new Response(sitemap(), { headers: { "content-type": "application/xml" } }) } },
});
