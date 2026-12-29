import { createFileRoute } from "@tanstack/react-router";

import * as text from "../../../../docs/env-files.md";
import { docHead } from "../docs/head";
import { DocsPage } from "../docs/page";
import { PAGES } from "../docs/pages";

export const Route = createFileRoute("/docs_/env-files")({
  head: () => docHead(PAGES.envFiles),
  component: () => <DocsPage page={PAGES.envFiles} text={text} />,
});
