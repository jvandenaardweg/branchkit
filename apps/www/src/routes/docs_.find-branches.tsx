import { createFileRoute } from "@tanstack/react-router";

import * as text from "../../../../docs/find-branches.md";
import { docHead } from "../docs/head";
import { DocsPage } from "../docs/page";
import { PAGES } from "../docs/pages";

export const Route = createFileRoute("/docs_/find-branches")({
  head: () => docHead(PAGES.find),
  component: () => <DocsPage page={PAGES.find} text={text} />,
});
