import { createFileRoute } from "@tanstack/react-router";

import * as text from "../../../../docs/merge.md";
import { docHead } from "../docs/head";
import { DocsPage } from "../docs/page";
import { PAGES } from "../docs/pages";

export const Route = createFileRoute("/docs_/merge")({
  head: () => docHead(PAGES.merge),
  component: () => <DocsPage page={PAGES.merge} text={text} />,
});
