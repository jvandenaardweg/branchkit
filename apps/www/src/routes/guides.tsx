import { createFileRoute } from "@tanstack/react-router";

import { guidesHead } from "../guides/head";
import { GuidesPage } from "../guides/page";

export const Route = createFileRoute("/guides")({
  head: guidesHead,
  component: () => <GuidesPage />,
});
