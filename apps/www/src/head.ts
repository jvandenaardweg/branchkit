import { AUTHOR, AUTHOR_PATH } from "./blog/articles";
import { REPO, SITE } from "./home/commands";

/** What the website and Branchkit itself are called in the data for search engines. */
export const WEBSITE = { "@id": `${SITE}/#website` };
export const HOME_IMAGE = { url: `${SITE}/og.png`, alt: "Branchkit: database branching for your local Postgres" };

/** Who made Branchkit and writes the articles. */
export const PERSON = {
  "@type": "Person",
  "@id": `${SITE}/#author`,
  name: AUTHOR.name,
  url: `${SITE}${AUTHOR_PATH}`,
  sameAs: [AUTHOR.url, AUTHOR.linkedin],
  jobTitle: AUTHOR.job,
  worksFor: { "@type": "Organization", ...AUTHOR.company },
};
/** Who is behind the website. Google shows the logo, and wants it to be at least 112 pixels wide. */
export const PUBLISHER = {
  "@type": "Organization",
  "@id": `${SITE}/#organization`,
  name: "Branchkit",
  url: `${SITE}/`,
  logo: `${SITE}/apple-touch-icon.png`,
  sameAs: [REPO],
};

/** Made by scripts/article-images.mjs. */
export const imageOf = (name: string) => `${SITE}/og/${name}.png`;

/** The path that Google shows above the title of a page. */
export const breadcrumbs = (parent: string, path: string, name: string) => ({
  "@type": "BreadcrumbList",
  itemListElement: [
    { "@type": "ListItem", position: 1, name: parent, item: SITE + path },
    { "@type": "ListItem", position: 2, name },
  ],
});

interface PageHead extends Record<"path" | "title" | "description" | "type", string> {
  image: { url: string; alt: string };
  markdown: string;
  about: object[];
  /** More properties for link previews. */
  more?: { property: string; content: string }[];
}

/** What a page tells search engines and link previews about itself. `markdown` is its address in plain markdown. */
export function pageHead({ path, title, description, type, image, about, markdown, more = [] }: PageHead) {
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
      { property: "og:image", content: image.url },
      { property: "og:image:width", content: "1200" },
      { property: "og:image:height", content: "630" },
      { property: "og:image:alt", content: image.alt },
      { name: "twitter:card", content: "summary_large_image" },
      ...more,
    ],
    links: [
      { rel: "canonical", href: url },
      { rel: "alternate", type: "text/markdown", href: markdown },
    ],
    scripts: [{ type: "application/ld+json", children: JSON.stringify({ "@context": "https://schema.org", "@graph": about }) }],
  };
}
