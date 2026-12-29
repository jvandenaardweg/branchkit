import { breadcrumbs, imageOf, pageHead, PERSON, PUBLISHER, WEBSITE } from "../head";
import { SITE } from "../home/commands";
import { ALL, articlePath, AUTHOR, AUTHOR_PATH, BLOG, BLOG_NAME, markdownPath } from "./articles";
import type { Article } from "./articles";
import photo from "./author-large.jpg";

const BLOG_ID = { "@id": `${SITE}/blog#blog` };

const underBlog = (name: string) => breadcrumbs(BLOG.title, "/blog", name);

export const blogHead = () =>
  pageHead({
    path: "/blog",
    title: "Blog: git branches, migrations and local Postgres | Branchkit",
    description: BLOG.description,
    type: "website",
    image: { url: imageOf("blog"), alt: `${BLOG_NAME}: ${BLOG.description}` },
    markdown: markdownPath("/blog"),
    about: [
      {
        "@type": "Blog",
        ...BLOG_ID,
        name: BLOG_NAME,
        description: BLOG.description,
        url: `${SITE}/blog`,
        isPartOf: WEBSITE,
      },
    ],
  });

export const authorHead = () =>
  pageHead({
    path: AUTHOR_PATH,
    title: `${AUTHOR.name}, creator of Branchkit`,
    description: AUTHOR.description,
    type: "profile",
    image: { url: imageOf("author"), alt: `${AUTHOR.name}, creator of Branchkit` },
    markdown: markdownPath(AUTHOR_PATH),
    about: [
      {
        "@type": "ProfilePage",
        url: `${SITE}${AUTHOR_PATH}`,
        isPartOf: WEBSITE,
        mainEntity: { ...PERSON, alternateName: AUTHOR.handle, description: AUTHOR.role, image: `${SITE}${photo}` },
        hasPart: ALL.map(({ slug, title, published }) => ({
          "@type": "BlogPosting",
          headline: title,
          url: `${SITE}${articlePath(slug)}`,
          datePublished: published,
          author: { "@id": PERSON["@id"] },
        })),
      },
      underBlog(AUTHOR.name),
    ],
  });

export function articleHead({ slug, title, description, published, updated }: Article) {
  const path = articlePath(slug);
  const image = imageOf(slug);

  return pageHead({
    path,
    title,
    description,
    type: "article",
    image: { url: image, alt: `${title}, by ${AUTHOR.name}` },
    markdown: markdownPath(path),
    more: [
      { property: "article:published_time", content: published },
      { property: "article:modified_time", content: updated },
      { property: "article:author", content: `${SITE}${AUTHOR_PATH}` },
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
        isPartOf: BLOG_ID,
        author: PERSON,
        publisher: PUBLISHER,
      },
      underBlog(title),
    ],
  });
}
