import { SITE } from "../home/commands";
import { AUTHOR } from "./guides";
import type { Guide } from "./guides";

/** What a page under /guides tells search engines and link previews about itself. */
function pageHead({
  path,
  title,
  description,
  type,
  about,
}: Record<"path" | "title" | "description" | "type", string> & { about: object[] }) {
  const url = `${SITE}${path}`;
  return {
    meta: [
      { title },
      { name: "description", content: description },
      { name: "robots", content: "max-image-preview:large" },
      { property: "og:type", content: type },
      { property: "og:site_name", content: "Branchkit" },
      { property: "og:url", content: url },
      { property: "og:title", content: title },
      { property: "og:description", content: description },
      { property: "og:image", content: `${SITE}/og.png` },
      { property: "og:image:width", content: "1200" },
      { property: "og:image:height", content: "630" },
      { property: "og:image:alt", content: "Branchkit: database branching for your local Postgres" },
      { name: "twitter:card", content: "summary_large_image" },
    ],
    links: [{ rel: "canonical", href: url }],
    scripts: [{ type: "application/ld+json", children: JSON.stringify({ "@context": "https://schema.org", "@graph": about }) }],
  };
}

const GUIDES_NAME = "Guides";

export const guidesHead = () =>
  pageHead({
    path: "/guides",
    title: "Guides: several branches, one local Postgres | Branchkit",
    description:
      "How to work on more than one branch at a time with one local Postgres, with commands you can copy. Each one was run first.",
    type: "website",
    about: [{ "@type": "CollectionPage", name: GUIDES_NAME, url: `${SITE}/guides`, isPartOf: { "@id": `${SITE}/#website` } }],
  });

export function guideHead({ slug, title, description, published, updated }: Guide) {
  const path = `/guides/${slug}`;
  return pageHead({
    path,
    title,
    description,
    type: "article",
    about: [
      {
        "@type": "Article",
        headline: title,
        description,
        image: `${SITE}/og.png`,
        datePublished: published,
        dateModified: updated,
        mainEntityOfPage: `${SITE}${path}`,
        isPartOf: { "@id": `${SITE}/#website` },
        author: {
          "@type": "Person",
          name: AUTHOR.name,
          url: AUTHOR.url,
          sameAs: [AUTHOR.linkedin],
          jobTitle: AUTHOR.job,
          worksFor: { "@type": "Organization", ...AUTHOR.company },
        },
      },
      {
        "@type": "BreadcrumbList",
        itemListElement: [
          { "@type": "ListItem", position: 1, name: GUIDES_NAME, item: `${SITE}/guides` },
          { "@type": "ListItem", position: 2, name: title },
        ],
      },
    ],
  });
}
