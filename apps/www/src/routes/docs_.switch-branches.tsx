import { createFileRoute } from "@tanstack/react-router";

import * as text from "../../../../docs/switch-branches.md";
import { docHead } from "../docs/head";
import { DocsPage } from "../docs/page";
import { PAGES } from "../docs/pages";

export const Route = createFileRoute("/docs_/switch-branches")({
  head: () => docHead(PAGES.switch),
  component: () => <DocsPage page={PAGES.switch} text={text} />,
});
