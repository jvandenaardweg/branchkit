import { createFileRoute } from "@tanstack/react-router";

import * as text from "../../../../docs/settings.md";
import { docHead } from "../docs/head";
import { DocsPage } from "../docs/page";
import { PAGES } from "../docs/pages";

export const Route = createFileRoute("/docs_/settings")({
  head: () => docHead(PAGES.settings),
  component: () => <DocsPage page={PAGES.settings} text={text} />,
});
