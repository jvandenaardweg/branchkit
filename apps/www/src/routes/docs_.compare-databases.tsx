import { createFileRoute } from "@tanstack/react-router";

import * as text from "../../../../docs/compare-databases.md";
import { docHead } from "../docs/head";
import { DocsPage } from "../docs/page";
import { PAGES } from "../docs/pages";

export const Route = createFileRoute("/docs_/compare-databases")({
  head: () => docHead(PAGES.compare),
  component: () => <DocsPage page={PAGES.compare} text={text} />,
});
