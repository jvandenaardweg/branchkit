import { createFileRoute } from "@tanstack/react-router";

import { ABOUT } from "../about/about";
import { AboutPage } from "../about/page";
import { markdownPath } from "../blog/articles";
import { imageOf, pageHead, PERSON, PUBLISHER, WEBSITE } from "../head";
import { SITE } from "../home/commands";

const TITLE = "About Branchkit: why it was built, and who makes it";

const DESCRIPTION =
  "AI agents shared one dev database, and one agent’s migration could break the others’ work. Read why Branchkit was built, what it does and who makes it.";

export const Route = createFileRoute("/about")({
  head: () =>
    pageHead({
      path: ABOUT.path,
      title: TITLE,
      description: DESCRIPTION,
      type: "website",
      image: { url: imageOf("about"), alt: `${ABOUT.title} ${ABOUT.what}` },
      markdown: markdownPath(ABOUT.path),
      about: [
        {
          "@type": "AboutPage",
          name: TITLE,
          description: DESCRIPTION,
          url: `${SITE}${ABOUT.path}`,
          isPartOf: WEBSITE,
          mainEntity: { ...PUBLISHER, description: ABOUT.what, founder: PERSON },
        },
      ],
    }),
  component: AboutPage,
});
