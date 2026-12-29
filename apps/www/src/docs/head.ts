import { pageHead, PUBLISHER, WEBSITE } from "../head";
import { SITE } from "../home/commands";
import { imageName, PAGES } from "./pages";
import type { DocPage } from "./pages";

/** The path that Google shows above the title of a page. */
const under = (name: string) => ({
  "@type": "BreadcrumbList",
  itemListElement: [
    { "@type": "ListItem", position: 1, name: "Docs", item: SITE + PAGES.start.path },
    { "@type": "ListItem", position: 2, name },
  ],
});

export function docHead(page: DocPage) {
  const { path, name, title, description, updated } = page;
  /** Made by scripts/article-images.mjs. */
  const image = `${SITE}/og/${imageName(page)}.png`;

  return pageHead({
    path,
    title,
    description,
    type: "article",
    image: { url: image, alt: `Branchkit docs: ${name}` },
    markdown: `${path}.md`,
    about: [
      {
        "@type": "TechArticle",
        headline: title,
        description,
        image,
        dateModified: updated,
        mainEntityOfPage: SITE + path,
        isPartOf: WEBSITE,
        author: PUBLISHER,
        publisher: PUBLISHER,
      },
      ...(page === PAGES.start ? [] : [under(name)]),
    ],
  });
}
