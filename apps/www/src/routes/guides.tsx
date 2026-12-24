import { createFileRoute } from "@tanstack/react-router";

import { WorktreeCover } from "../guides/cover";
import { GUIDES } from "../guides/guides";
import { guidesHead } from "../guides/head";
import { GuidesPage } from "../guides/page";

export const Route = createFileRoute("/guides")({
  head: guidesHead,
  component: () => <GuidesPage covers={{ [GUIDES.worktrees.slug]: <WorktreeCover /> }} />,
});
