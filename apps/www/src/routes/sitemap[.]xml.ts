import { createFileRoute } from "@tanstack/react-router";

import { ALL, articlePath, AUTHOR_PATH, lastChange } from "../blog/articles";
import { SITE } from "../home/commands";

/**
 * An article has the date it last changed, and a page that lists all articles has the newest of those. The homepage would need a date
 * that is kept by hand, and search engines ignore a date that is wrong.
 */
const PAGES: { path: string; updated?: string }[] = [
  { path: "/" },
  { path: "/blog", updated: lastChange(ALL) },
  { path: AUTHOR_PATH, updated: lastChange(ALL) },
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
