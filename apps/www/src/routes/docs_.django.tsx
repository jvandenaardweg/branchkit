import { createFileRoute } from "@tanstack/react-router";

import * as text from "../../../../docs/django.md";
import { docHead } from "../docs/head";
import { DocsPage } from "../docs/page";
import { PAGES } from "../docs/pages";

export const Route = createFileRoute("/docs_/django")({
  head: () => docHead(PAGES.django),
  component: () => <DocsPage page={PAGES.django} text={text} />,
});
