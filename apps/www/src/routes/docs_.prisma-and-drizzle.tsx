import { createFileRoute } from "@tanstack/react-router";

import * as text from "../../../../docs/prisma-and-drizzle.md";
import { docHead } from "../docs/head";
import { DocsPage } from "../docs/page";
import { PAGES } from "../docs/pages";

export const Route = createFileRoute("/docs_/prisma-and-drizzle")({
  head: () => docHead(PAGES.orms),
  component: () => <DocsPage page={PAGES.orms} text={text} />,
});
