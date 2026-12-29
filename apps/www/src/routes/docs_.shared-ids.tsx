import { createFileRoute } from "@tanstack/react-router";

import * as text from "../../../../docs/shared-ids.md";
import { docHead } from "../docs/head";
import { DocsPage } from "../docs/page";
import { PAGES } from "../docs/pages";

export const Route = createFileRoute("/docs_/shared-ids")({
  head: () => docHead(PAGES.sharedIds),
  component: () => <DocsPage page={PAGES.sharedIds} text={text} />,
});
