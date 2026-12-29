import { createFileRoute } from "@tanstack/react-router";

import * as text from "../../../../docs/checkpoints.md";
import { docHead } from "../docs/head";
import { DocsPage } from "../docs/page";
import { PAGES } from "../docs/pages";

export const Route = createFileRoute("/docs_/checkpoints")({
  head: () => docHead(PAGES.checkpoints),
  component: () => <DocsPage page={PAGES.checkpoints} text={text} />,
});
