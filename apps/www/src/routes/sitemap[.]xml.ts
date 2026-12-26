import { createFileRoute } from "@tanstack/react-router";

import { ALL, articlePath } from "../blog/articles";
import { SITE } from "../home/commands";

/** Only an article has a date. The other pages would need one that is kept by hand, and search engines ignore a date that is wrong. */
const PAGES: { path: string; updated?: string }[] = [
  { path: "/" },
  { path: "/blog" },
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
