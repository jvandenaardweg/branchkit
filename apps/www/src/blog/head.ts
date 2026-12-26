import { SITE } from "../home/commands";
import { articlePath, AUTHOR, BLOG, markdownPath } from "./articles";
import type { Article } from "./articles";

/** Who made Branchkit and writes the articles. The homepage has it too, so search engines know that this is one person. */
export const PERSON = {
  "@type": "Person",
  "@id": `${SITE}/#author`,
  name: AUTHOR.name,
  url: AUTHOR.url,
  sameAs: [AUTHOR.linkedin],
  jobTitle: AUTHOR.job,
  worksFor: { "@type": "Organization", ...AUTHOR.company },
};
const BLOG_ID = `${SITE}/blog#blog`;

interface PageHead extends Record<"path" | "title" | "description" | "type", string> {
  image: { url: string; alt: string };
  about: object[];
  /** More properties for link previews. */
  more?: { property: string; content: string }[];
}
/** What a page under /blog tells search engines and link previews about itself. */
function pageHead({ path, title, description, type, image, about, more = [] }: PageHead) {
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
      { rel: "alternate", type: "text/markdown", href: markdownPath(path) },
    ],
    scripts: [{ type: "application/ld+json", children: JSON.stringify({ "@context": "https://schema.org", "@graph": about }) }],
  };
}

export const blogHead = () =>
  pageHead({
    path: "/blog",
    title: "Blog: git branches, migrations and local Postgres | Branchkit",
    description: BLOG.description,
    type: "website",
    image: { url: `${SITE}/og.png`, alt: "Branchkit: database branching for your local Postgres" },
    about: [
      {
        "@type": "Blog",
        "@id": BLOG_ID,
        name: "Branchkit blog",
        description: BLOG.description,
        url: `${SITE}/blog`,
        isPartOf: { "@id": `${SITE}/#website` },
      },
    ],
  });

export function articleHead({ slug, title, description, published, updated }: Article) {
  const path = articlePath(slug);
  // Made by scripts/article-images.mjs.
  const image = `${SITE}/og/${slug}.png`;
  return pageHead({
    path,
    title,
    description,
    type: "article",
    image: { url: image, alt: `${title}, by ${AUTHOR.name}` },
    more: [
      { property: "article:published_time", content: published },
      { property: "article:modified_time", content: updated },
      { property: "article:author", content: AUTHOR.url },
    ],
    about: [
      {
        "@type": "BlogPosting",
        headline: title,
        description,
        image,
        datePublished: published,
        dateModified: updated,
        mainEntityOfPage: `${SITE}${path}`,
        isPartOf: { "@id": BLOG_ID },
        author: PERSON,
      },
      {
        "@type": "BreadcrumbList",
        itemListElement: [
          { "@type": "ListItem", position: 1, name: BLOG.title, item: `${SITE}/blog` },
          { "@type": "ListItem", position: 2, name: title },
        ],
      },
    ],
  });
}
