import { createFileRoute } from "@tanstack/react-router";

import * as text from "../../../../docs/json-output.md";
import { docHead } from "../docs/head";
import { DocsPage } from "../docs/page";
import { PAGES } from "../docs/pages";

export const Route = createFileRoute("/docs_/json-output")({
  head: () => docHead(PAGES.json),
  component: () => <DocsPage page={PAGES.json} text={text} />,
});
