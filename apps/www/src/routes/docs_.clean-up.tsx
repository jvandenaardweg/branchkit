import { createFileRoute } from "@tanstack/react-router";

import * as text from "../../../../docs/clean-up.md";
import { docHead } from "../docs/head";
import { DocsPage } from "../docs/page";
import { PAGES } from "../docs/pages";

export const Route = createFileRoute("/docs_/clean-up")({
  head: () => docHead(PAGES.cleanUp),
  component: () => <DocsPage page={PAGES.cleanUp} text={text} />,
});
