import { createFileRoute } from "@tanstack/react-router";

import * as text from "../../../../docs/commands.md";
import { docHead } from "../docs/head";
import { DocsPage } from "../docs/page";
import { PAGES } from "../docs/pages";

export const Route = createFileRoute("/docs_/commands")({
  head: () => docHead(PAGES.commands),
  component: () => <DocsPage page={PAGES.commands} text={text} />,
});
