import { createFileRoute } from "@tanstack/react-router";

import * as text from "../../../../docs/how-it-works.md";
import { docHead } from "../docs/head";
import { DocsPage } from "../docs/page";
import { PAGES } from "../docs/pages";

export const Route = createFileRoute("/docs_/how-it-works")({
  head: () => docHead(PAGES.how),
  component: () => <DocsPage page={PAGES.how} text={text} />,
});
