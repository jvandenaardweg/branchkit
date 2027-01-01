import { createFileRoute } from "@tanstack/react-router";

import * as text from "../../../../docs/alembic.md";
import { docHead } from "../docs/head";
import { DocsPage } from "../docs/page";
import { PAGES } from "../docs/pages";

export const Route = createFileRoute("/docs_/alembic")({
  head: () => docHead(PAGES.alembic),
  component: () => <DocsPage page={PAGES.alembic} text={text} />,
});
