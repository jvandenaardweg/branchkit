import { createFileRoute } from "@tanstack/react-router";

import { PERSON } from "../blog/head";
import { REPO, SITE } from "../home/commands";
import { HomePage } from "../home/page";

const TITLE = "Branchkit: database branching for your local Postgres";
const DESCRIPTION =
  "A free, open source command-line tool for your local Postgres. Any git worktree or branch can have its own copy of the database, data included.";

/** Tells search engines the site's name, and which of the projects called Branchkit this one is. */
const STRUCTURED_DATA = {
  "@context": "https://schema.org",
  "@graph": [
    { "@type": "WebSite", "@id": `${SITE}/#website`, name: "Branchkit", alternateName: "branchkit.dev", url: `${SITE}/` },
    {
      "@type": "SoftwareApplication",
      "@id": `${SITE}/#software`,
      name: "Branchkit",
      description: DESCRIPTION,
      url: `${SITE}/`,
      image: `${SITE}/og.png`,
      applicationCategory: "DeveloperApplication",
      operatingSystem: "macOS, Linux",
      license: `${REPO}/blob/main/LICENSE`,
      sameAs: REPO,
      author: PERSON,
      offers: { "@type": "Offer", price: 0, priceCurrency: "USD" },
    },
  ],
};

export const Route = createFileRoute("/")({
  // Here and not in the root route, so the "not found" page doesn't present itself as the homepage.
  head: () => ({
    meta: [
      { title: TITLE },
      { name: "description", content: DESCRIPTION },
      { name: "robots", content: "max-image-preview:large" },
      { property: "og:type", content: "website" },
      { property: "og:site_name", content: "Branchkit" },
      { property: "og:url", content: `${SITE}/` },
      { property: "og:title", content: TITLE },
      { property: "og:description", content: DESCRIPTION },
      { property: "og:image", content: `${SITE}/og.png` },
      { property: "og:image:width", content: "1200" },
      { property: "og:image:height", content: "630" },
      { property: "og:image:alt", content: TITLE },
      { name: "twitter:card", content: "summary_large_image" },
    ],
    links: [
      { rel: "canonical", href: `${SITE}/` },
      { rel: "alternate", type: "text/markdown", href: "/index.md" },
    ],
    scripts: [{ type: "application/ld+json", children: JSON.stringify(STRUCTURED_DATA) }],
  }),
  component: HomePage,
});
