import { createFileRoute } from "@tanstack/react-router";

import * as text from "../../../../docs/install.md";
import { docHead } from "../docs/head";
import { DocsPage } from "../docs/page";
import { PAGES } from "../docs/pages";

export const Route = createFileRoute("/docs_/install")({
  head: () => docHead(PAGES.install),
  component: () => <DocsPage page={PAGES.install} text={text} />,
});
