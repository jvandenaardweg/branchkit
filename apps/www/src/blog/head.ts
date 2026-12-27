import { pageHead, PERSON, PUBLISHER, WEBSITE } from "../head";
import { SITE } from "../home/commands";
import { articlePath, AUTHOR, BLOG, markdownPath, SHAPES } from "./articles";
import type { Article } from "./articles";

/** Made by scripts/article-images.mjs. */
const imageOf = (name: string) => `${SITE}/og/${name}.png`;
const BLOG_ID = { "@id": `${SITE}/blog#blog` };

export const blogHead = () =>
  pageHead({
    path: "/blog",
    title: "Blog: git branches, migrations and local Postgres | Branchkit",
    description: BLOG.description,
    type: "website",
    image: { url: imageOf("blog"), alt: `Branchkit blog: ${BLOG.description}` },
    markdown: markdownPath("/blog"),
    about: [
      {
        "@type": "Blog",
        ...BLOG_ID,
        name: "Branchkit blog",
        description: BLOG.description,
        url: `${SITE}/blog`,
        isPartOf: WEBSITE,
      },
    ],
  });

export function articleHead({ slug, title, description, published, updated }: Article) {
  const path = articlePath(slug);
  return pageHead({
    path,
    title,
    description,
    type: "article",
    image: { url: imageOf(slug), alt: `${title}, by ${AUTHOR.name}` },
    markdown: markdownPath(path),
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
        image: Object.keys(SHAPES).map((shape) => imageOf(`${slug}-${shape}`)),
        datePublished: published,
        dateModified: updated,
        mainEntityOfPage: `${SITE}${path}`,
        isPartOf: BLOG_ID,
        author: PERSON,
        publisher: PUBLISHER,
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
