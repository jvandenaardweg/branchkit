import { createFileRoute } from "@tanstack/react-router";

import * as text from "../../../../docs/README.md";
import { docHead } from "../docs/head";
import { DocsPage } from "../docs/page";
import { PAGES } from "../docs/pages";

export const Route = createFileRoute("/docs")({
  head: () => docHead(PAGES.start),
  component: () => <DocsPage page={PAGES.start} text={text} />,
});
