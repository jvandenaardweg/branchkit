import { createFileRoute } from "@tanstack/react-router";

import * as text from "../../../../docs/ai-agents.md";
import { docHead } from "../docs/head";
import { DocsPage } from "../docs/page";
import { PAGES } from "../docs/pages";

export const Route = createFileRoute("/docs_/ai-agents")({
  head: () => docHead(PAGES.agents),
  component: () => <DocsPage page={PAGES.agents} text={text} />,
});
