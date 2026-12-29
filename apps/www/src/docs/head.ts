import { markdownPath } from "../blog/articles";
import { breadcrumbs, imageOf, pageHead, PUBLISHER, WEBSITE } from "../head";
import { SITE } from "../home/commands";
import { imageName, PAGES } from "./pages";
import type { DocPage } from "./pages";

export function docHead(page: DocPage) {
  const { path, name, title, description, updated } = page;
  const image = imageOf(imageName(page));

  return pageHead({
    path,
    title,
    description,
    type: "article",
    image: { url: image, alt: `Branchkit docs: ${name}` },
    markdown: markdownPath(path),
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
      ...(page === PAGES.start ? [] : [breadcrumbs("Docs", PAGES.start.path, name)]),
    ],
  });
}
