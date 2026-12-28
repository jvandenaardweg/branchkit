import { createFileRoute } from "@tanstack/react-router";

import { HOME_IMAGE, pageHead, PERSON, PUBLISHER, WEBSITE } from "../head";
import { REPO, SITE } from "../home/commands";
import { HomePage } from "../home/page";

const TITLE = "Branchkit: database branching for your local Postgres";

const DESCRIPTION =
  "Free, open source database branching for your local Postgres. Any git worktree or branch can have its own copy of the database, data included.";

/** The site's name, and which of the projects called Branchkit this one is. */
const ABOUT = [
  { "@type": "WebSite", ...WEBSITE, name: "Branchkit", alternateName: "branchkit.dev", url: `${SITE}/`, publisher: PUBLISHER },
  {
    "@type": "SoftwareApplication",
    "@id": `${SITE}/#software`,
    name: "Branchkit",
    description: DESCRIPTION,
    url: `${SITE}/`,
    image: HOME_IMAGE.url,
    applicationCategory: "DeveloperApplication",
    operatingSystem: "macOS, Linux",
    license: `${REPO}/blob/main/LICENSE`,
    sameAs: REPO,
    author: PERSON,
    offers: { "@type": "Offer", price: 0, priceCurrency: "USD" },
  },
];

export const Route = createFileRoute("/")({
  // Here and not in the root route, so the "not found" page doesn't present itself as the homepage.
  head: () =>
    pageHead({
      path: "/",
      title: TITLE,
      description: DESCRIPTION,
      type: "website",
      image: HOME_IMAGE,
      markdown: "/index.md",
      about: ABOUT,
    }),
  component: HomePage,
});
