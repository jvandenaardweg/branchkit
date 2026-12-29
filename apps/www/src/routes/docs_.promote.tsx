import { createFileRoute } from "@tanstack/react-router";

import * as text from "../../../../docs/promote.md";
import { docHead } from "../docs/head";
import { DocsPage } from "../docs/page";
import { PAGES } from "../docs/pages";

export const Route = createFileRoute("/docs_/promote")({
  head: () => docHead(PAGES.promote),
  component: () => <DocsPage page={PAGES.promote} text={text} />,
});
